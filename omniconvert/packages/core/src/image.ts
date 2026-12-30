export type ImageType = "jpg" | "png" | "webp" | "avif";

/** Identifies a file by its leading bytes. Unknown content is rejected. */
export function detectImage(head: Buffer): ImageType | undefined {
  const ascii = (from: number, to: number) => head.subarray(from, to).toString("latin1");
  if (head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpg";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12))) return "avif";
  return undefined;
}

export const MAX_SIDE = 30_000;
export const MAX_PIXELS = 50_000_000;

export function checkDimensions(width: number, height: number): void {
  const ok = [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= MAX_SIDE) && width * height <= MAX_PIXELS;
  if (!ok) throw new Error("image dimensions exceed the limit");
}
