export type Meta = { action: "read" | "clean" | "write"; title?: string; author?: string; comment?: string };

// PDF is read-only on purpose: ExifTool's PDF edits can be undone, so "removed" data would still be there.
export const META_WRITABLE = ["jpg", "png", "webp", "tiff", "gif", "mp4", "mov", "m4a"];
const FIELDS = { title: "Title", author: "Artist", comment: "Comment" } as const;

export function parseMeta(action: string, raw: Record<string, unknown>): Meta {
  if (action !== "read" && action !== "clean" && action !== "write") throw new Error("bad action");
  const meta: Meta = { action };
  if (action !== "write") return meta;
  for (const key of Object.keys(FIELDS) as Array<keyof typeof FIELDS>) {
    const value = raw[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || value.length > 500 || /[\x00-\x1f]/.test(value)) throw new Error("bad value");
    meta[key] = value;
  }
  if (Object.keys(meta).length === 1) throw new Error("nothing to write");
  return meta;
}

/** ExifTool arguments. Each value stays inside its own "-Tag=value" argument. */
export function metaArgs(meta: Meta, input: string, output: string): string[] {
  const start = ["-config", ""];
  if (meta.action === "read") return [...start, "-json", "-G1", "--System:all", input];
  if (meta.action === "clean") return [...start, "-all=", "-tagsFromFile", "@", "-Orientation", "-ICC_Profile", "-o", output, input];
  const tags = (Object.keys(FIELDS) as Array<keyof typeof FIELDS>).flatMap((k) => (meta[k] ? [`-${FIELDS[k]}=${meta[k]}`] : []));
  return [...start, ...tags, "-o", output, input];
}
