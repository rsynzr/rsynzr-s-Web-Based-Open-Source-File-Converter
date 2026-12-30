import { safeRelativePath } from "./archive.js";

/** Validates `7zz l -slt` output before anything is extracted. */
export function checkListing(text: string, inputBytes: number): void {
  const body = text.split("\n----------\n")[1];
  if (body === undefined) throw new Error("unreadable archive");
  const entries = body.split(/\r?\n\r?\n/).filter((b) => b.startsWith("Path = "));
  if (entries.length === 0 || entries.length > 2000) throw new Error("bad entry count");
  const seen = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    const field = (name: string) => new RegExp(`^${name} = (.*)$`, "m").exec(entry)?.[1]?.trim() ?? "";
    const name = safeRelativePath(field("Path"), 10);
    if (seen.has(name)) throw new Error("duplicate name");
    seen.add(name);
    if (field("Encrypted") === "+") throw new Error("encrypted");
    if (field("Symbolic Link") || field("Hard Link") || /(^| )l[rwx-]{9}/.test(field("Attributes") + " " + field("Mode"))) throw new Error("link");
    total += Number(field("Size") || 0);
  }
  if (total > 300 * 1024 * 1024 || total > Math.max(inputBytes * 100, 20 * 1024 * 1024)) throw new Error("expands too much");
}
