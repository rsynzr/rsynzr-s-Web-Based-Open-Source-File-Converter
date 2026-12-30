import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import yazl from "yazl";
import { DEFAULT_LIMITS, zipNames, buildArgs, checkDimensions, detectImage, parseManifest, runSandboxed, safeExtractZip, safeGunzip } from "../dist/index.js";

async function makeZip(files) {
  const zip = new yazl.ZipFile();
  for (const [name, data, opts] of files) zip.addBuffer(Buffer.from(data), name, opts);
  zip.end();
  const chunks = [];
  for await (const c of zip.outputStream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function run(buffer, limits = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "omni-"));
  const file = path.join(dir, "in.zip");
  await writeFile(file, buffer);
  const dest = path.join(dir, "out");
  return { dir, dest, result: safeExtractZip(file, dest, { ...DEFAULT_LIMITS, ...limits }) };
}

async function rejects(buffer, code, limits) {
  const { dest, result } = await run(buffer, limits);
  await assert.rejects(result, (e) => e.code === code);
  assert.equal(existsSync(dest), false, "partial output must be removed");
}

test("normal zip extracts", async () => {
  const { dest, result } = await run(await makeZip([["a/b.txt", "halo"]]));
  assert.deepEqual(await result, ["a/b.txt"]);
  assert.equal(await readFile(path.join(dest, "a/b.txt"), "utf8"), "halo");
});

test("high ratio bomb", async () => {
  await rejects(await makeZip([["bomb", Buffer.alloc(8 * 1024 * 1024)]]), "RATIO_TOO_HIGH");
});

test("total size", async () => {
  await rejects(await makeZip([["a", "x".repeat(60)], ["b", "x".repeat(60)]]), "TOTAL_TOO_LARGE", { maxTotalBytes: 100 });
});

test("too many entries", async () => {
  await rejects(await makeZip([["a", "1"], ["b", "2"]]), "TOO_MANY_ENTRIES", { maxEntries: 1 });
});

test("path traversal", async () => {
  const good = await makeZip([["xx/evil", "1"]]);
  const bad = Buffer.from(good.toString("latin1").replaceAll("xx/evil", "../evil"), "latin1");
  await rejects(bad, "INVALID_ARCHIVE");
});

test("symlink", async () => {
  await rejects(await makeZip([["link", "/etc/passwd", { mode: 0o120777 }]]), "SPECIAL_FILE");
});

test("case-insensitive duplicate", async () => {
  await rejects(await makeZip([["A.txt", "1"], ["a.txt", "2"]]), "DUPLICATE_NAME");
});

test("overlapping entries", async () => {
  const zip = await makeZip([["a", "same", { compress: false }], ["b", "same", { compress: false }]]);
  const sig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  const second = zip.indexOf(sig, zip.indexOf(sig) + 4);
  zip.writeUInt32LE(0, second + 42); // point entry b at entry a's data
  await rejects(zip, "OVERLAPPING_ENTRIES");
});

test("gzip bomb", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "omni-"));
  await writeFile(path.join(dir, "b.gz"), gzipSync(Buffer.alloc(8 * 1024 * 1024)));
  await assert.rejects(safeGunzip(path.join(dir, "b.gz"), path.join(dir, "out")), (e) => e.code === "RATIO_TOO_HIGH");
  assert.equal(existsSync(path.join(dir, "out")), false);
});

test("manifest rejects shells and option injection", async () => {
  const good = JSON.parse(await readFile(new URL("../../../plugins/image-vips.json", import.meta.url)));
  const m = parseManifest(good);
  assert.throws(() => parseManifest({ ...good, command: "sh" }));
  assert.throws(() => buildArgs(m, "/in.png", "/out.webp", { quality: "80; rm -rf /" }));
  assert.throws(() => buildArgs(m, "-in.png", "/out.webp"));
  assert.deepEqual(buildArgs(m, "/in.png", "/out.webp"), ["autorot", "/in.png", "/out.webp[Q=82,strip]"]);
});

test("engine timeout kills the process", async () => {
  await assert.rejects(runSandboxed("sleep", ["10"], tmpdir(), 200), /timeout/);
});

test("type comes from content, not the file name", () => {
  assert.equal(detectImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "png");
  assert.equal(detectImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpg");
  assert.equal(detectImage(Buffer.from("<svg xmlns='x'/>")), undefined);
  assert.equal(detectImage(Buffer.from("%!PS-Adobe-3.0")), undefined);
});

test("pixel limit", () => {
  assert.throws(() => checkDimensions(40000, 10));
  assert.throws(() => checkDimensions(10000, 10000));
  assert.throws(() => checkDimensions(NaN, 10));
  checkDimensions(4000, 3000);
});

test("zip entry names cannot escape or collide", () => {
  const names = zipNames(["../../etc/passwd", "a.png", "A.jpg", "..\\x.png", ".bashrc", "CON.png"].map((name) => ({ name, ext: "webp" })));
  assert.deepEqual(names, ["passwd.webp", "a.webp", "A (2).webp", "x.webp", "file.webp", "_CON.webp"]);
});
