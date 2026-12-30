import { detectImage } from "./image.js";

/** Identifies a file by content and returns the canonical extension. */
export function detectType(head: Buffer): string | undefined {
  const image = detectImage(head);
  if (image) return image;
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (head.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return "7z";
  if (head.toString("latin1", 257, 262) === "ustar") return "tar";
  if (head.toString("latin1", 0, 3) === "FLV") return "flv";
  if (head.subarray(0, 4).equals(Buffer.from([0x30, 0x26, 0xb2, 0x75]))) return "wmv";
  if (head.toString("latin1", 0, 4) === "FORM" && head.toString("latin1", 8, 11) === "AIF") return "aiff";
  const start = head.toString("latin1", 0, 6);
  if (start === "GIF87a" || start === "GIF89a") return "gif";
  if (start.startsWith("II*\0") || start.startsWith("MM\0*")) return "tiff";
  if (start.startsWith("{\\rtf")) return "rtf";
  const ascii = (from: number, to: number) => head.subarray(from, to).toString("latin1");
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand === "M4A ") return "m4a";
    if (brand === "qt  ") return "mov";
    return ["isom", "iso2", "mp41", "mp42", "avc1", "M4V "].includes(brand) ? "mp4" : undefined;
  }
  if (head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])))
    return head.subarray(0, 64).includes("webm") ? "webm" : "mkv";
  if (ascii(0, 4) === "RIFF") return ascii(8, 12) === "WAVE" ? "wav" : ascii(8, 12) === "AVI " ? "avi" : undefined;
  if (ascii(0, 4) === "OggS") return "ogg";
  if (ascii(0, 4) === "fLaC") return "flac";
  if (head[0] === 0xff && ((head[1] ?? 0) & 0xf6) === 0xf0) return "aac";
  if (ascii(0, 3) === "ID3" || (head[0] === 0xff && [0xfb, 0xf3, 0xf2].includes(head[1] ?? 0))) return "mp3";

  const text = head.toString("utf8").replace(/^\uFEFF/, "");
  if (/^WEBVTT(\s|$)/.test(text)) return "vtt";
  if (text.startsWith("[Script Info]")) return "ass";
  if (/^\s*\d+\r?\n\d\d:\d\d:\d\d,\d{3} --> /.test(text)) return "srt";
  return undefined;
}

/** Tells ZIP-based documents apart and rejects ones that declare a huge expansion. */
export function detectDocument(data: Buffer): string | undefined {
  if (data.length >= 8 && data.readUInt32LE(0) === 0xe011cfd0) { // legacy Office (OLE)
    const has = (name: string) => data.includes(Buffer.from(name, "utf16le"));
    return has("WordDocument") ? "doc" : has("Workbook") ? "xls" : has("PowerPoint Document") ? "ppt" : undefined;
  }
  if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) return undefined;
  let total = 0;
  const names = new Set<string>();
  const mark = Buffer.from([0x50, 0x4b, 1, 2]);
  for (let at = data.indexOf(mark); at >= 0 && at + 46 <= data.length; at = data.indexOf(mark, at + 46)) {
    total += data.readUInt32LE(at + 24);
    names.add(data.toString("utf8", at + 46, at + 46 + data.readUInt16LE(at + 28)));
  }
  if (total > 500 * 1024 * 1024 || names.size > 5000) return undefined;
  const mime = data.toString("latin1", 30, 90);
  if (mime.startsWith("mimetypeapplication/epub+zip")) return "epub";
  if (mime.startsWith("mimetypeapplication/vnd.oasis.opendocument.text")) return "odt";
  if (mime.startsWith("mimetypeapplication/vnd.oasis.opendocument.spreadsheet")) return "ods";
  if (mime.startsWith("mimetypeapplication/vnd.oasis.opendocument.presentation")) return "odp";
  if (names.has("word/document.xml")) return "docx";
  if (names.has("xl/workbook.xml")) return "xlsx";
  if (names.has("ppt/presentation.xml")) return "pptx";
  return undefined;
}
