import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import yauzl from "yauzl";

export interface Limits {
  maxInputBytes: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxRatio: number;
  ratioGraceBytes: number; // small files may compress extremely well
  maxDepth: number;
  timeoutMs: number;
}

const MiB = 1024 * 1024;
export const DEFAULT_LIMITS: Limits = {
  maxInputBytes: 512 * MiB,
  maxEntries: 2000,
  maxEntryBytes: 512 * MiB,
  maxTotalBytes: 1024 * MiB,
  maxRatio: 100,
  ratioGraceBytes: 1 * MiB,
  maxDepth: 10,
  timeoutMs: 120_000,
};

export class ArchiveRejected extends Error {
  constructor(public readonly code: string, detail = "") {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ArchiveRejected";
  }
}

export function safeRelativePath(name: string, maxDepth: number): string {
  if (!name || /[\x00-\x1f\\:]/.test(name)) throw new ArchiveRejected("BAD_NAME");
  if (name.startsWith("/")) throw new ArchiveRejected("PATH_TRAVERSAL", "absolute path");
  const parts = name.replace(/\/$/, "").split("/");
  if (parts.some((p) => p === ".." || p === "." || p === "")) throw new ArchiveRejected("PATH_TRAVERSAL");
  if (parts.length > maxDepth) throw new ArchiveRejected("TOO_DEEP");
  if (parts.some((p) => Buffer.byteLength(p) > 255)) throw new ArchiveRejected("BAD_NAME", "name too long");
  return parts.join("/");
}

/** Counts real output bytes; never trusts sizes declared in the archive. */
function meter(onChunk: (n: number) => void): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      try {
        onChunk(chunk.length);
        done(null, chunk);
      } catch (err) {
        done(err as Error);
      }
    },
  });
}

async function checkInput(file: string, limits: Limits) {
  const info = await stat(file);
  if (!info.isFile()) throw new ArchiveRejected("NOT_A_FILE");
  if (info.size > limits.maxInputBytes) throw new ArchiveRejected("INPUT_TOO_LARGE");
  return info.size;
}

const openZip = (file: string) =>
  new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true },
      (err, zip) => (err ? reject(err) : resolve(zip))));

const nextEntry = (zip: yauzl.ZipFile) =>
  new Promise<yauzl.Entry | null>((resolve, reject) => {
    const cleanup = () => { zip.off("entry", onEntry); zip.off("end", onEnd); zip.off("error", onError); };
    const onEntry = (e: yauzl.Entry) => { cleanup(); resolve(e); };
    const onEnd = () => { cleanup(); resolve(null); };
    const onError = (e: Error) => { cleanup(); reject(e); };
    zip.on("entry", onEntry).on("end", onEnd).on("error", onError);
    zip.readEntry();
  });

const dataStart = (zip: yauzl.ZipFile, entry: yauzl.Entry) =>
  new Promise<number>((resolve, reject) =>
    zip.readLocalFileHeader(entry, { minimal: true }, (err, header: any) =>
      err ? reject(err) : resolve(header.fileDataStart)));

const openEntry = (zip: yauzl.ZipFile, entry: yauzl.Entry) =>
  new Promise<Readable>((resolve, reject) =>
    zip.openReadStream(entry, (err, stream) => (err ? reject(err) : resolve(stream))));

/**
 * Extracts a ZIP into a directory that must not exist yet. On any violation the
 * whole directory is removed. Nested archives are written as plain files and are
 * never expanded automatically.
 */
export async function safeExtractZip(file: string, dest: string, limits: Limits = DEFAULT_LIMITS): Promise<string[]> {
  await checkInput(file, limits);
  await mkdir(dest, { mode: 0o700 }); // fails if dest exists
  const signal = AbortSignal.timeout(limits.timeoutMs);
  let zip: yauzl.ZipFile | undefined;
  try {
    zip = await openZip(file);
    if (zip.entryCount > limits.maxEntries) throw new ArchiveRejected("TOO_MANY_ENTRIES");

    const written: string[] = [];
    const seen = new Set<string>();
    const ranges: Array<[number, number]> = [];
    let count = 0;
    let total = 0;

    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      signal.throwIfAborted();
      if (++count > limits.maxEntries) throw new ArchiveRejected("TOO_MANY_ENTRIES");
      const name = safeRelativePath(entry.fileName, limits.maxDepth);
      const key = name.normalize("NFC").toLowerCase();
      if (seen.has(key)) throw new ArchiveRejected("DUPLICATE_NAME");
      seen.add(key);

      const type = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (type !== 0 && type !== 0o100000 && type !== 0o040000) throw new ArchiveRejected("SPECIAL_FILE", "symlink or device");
      if (entry.generalPurposeBitFlag & 1) throw new ArchiveRejected("ENCRYPTED");

      // Overlapping entries are the trick behind non-recursive zip bombs.
      const start = entry.relativeOffsetOfLocalHeader;
      const end = (await dataStart(zip, entry)) + entry.compressedSize;
      if (ranges.some(([s, e]) => start < e && s < end)) throw new ArchiveRejected("OVERLAPPING_ENTRIES");
      ranges.push([start, end]);

      const target = path.join(dest, name);
      if (entry.fileName.endsWith("/")) {
        await mkdir(target, { recursive: true, mode: 0o700 });
        continue;
      }
      if (entry.uncompressedSize > limits.maxEntryBytes) throw new ArchiveRejected("ENTRY_TOO_LARGE");
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });

      let size = 0;
      const compressed = Math.max(entry.compressedSize, 1);
      const guard = meter((n) => {
        size += n;
        total += n;
        if (size > limits.maxEntryBytes) throw new ArchiveRejected("ENTRY_TOO_LARGE");
        if (total > limits.maxTotalBytes) throw new ArchiveRejected("TOTAL_TOO_LARGE");
        if (size > limits.ratioGraceBytes && size / compressed > limits.maxRatio) throw new ArchiveRejected("RATIO_TOO_HIGH");
      });
      await pipeline(await openEntry(zip, entry), guard, createWriteStream(target, { flags: "wx", mode: 0o600 }), { signal });
      written.push(name);
    }
    return written;
  } catch (err) {
    await rm(dest, { recursive: true, force: true });
    if (err instanceof ArchiveRejected) throw err;
    if (signal.aborted) throw new ArchiveRejected("TIMEOUT");
    throw new ArchiveRejected("INVALID_ARCHIVE", (err as Error).message);
  } finally {
    zip?.close();
  }
}

/** Single-layer gunzip with the same output and ratio limits. */
export async function safeGunzip(file: string, dest: string, limits: Limits = DEFAULT_LIMITS): Promise<void> {
  const inputSize = Math.max(await checkInput(file, limits), 1);
  const signal = AbortSignal.timeout(limits.timeoutMs);
  let size = 0;
  const guard = meter((n) => {
    size += n;
    if (size > limits.maxTotalBytes) throw new ArchiveRejected("TOTAL_TOO_LARGE");
    if (size > limits.ratioGraceBytes && size / inputSize > limits.maxRatio) throw new ArchiveRejected("RATIO_TOO_HIGH");
  });
  const out = createWriteStream(dest, { flags: "wx", mode: 0o600 });
  let created = false;
  out.on("open", () => (created = true));
  try {
    await pipeline(createReadStream(file), createGunzip(), guard, out, { signal });
  } catch (err) {
    if (created) await rm(dest, { force: true });
    if (err instanceof ArchiveRejected) throw err;
    throw new ArchiveRejected(signal.aborted ? "TIMEOUT" : "INVALID_ARCHIVE", (err as Error).message);
  }
}
