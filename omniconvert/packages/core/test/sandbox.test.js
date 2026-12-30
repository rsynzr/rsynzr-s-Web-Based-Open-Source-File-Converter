import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { detectType, parseManifest, runSandboxed } from "../dist/index.js";

const bin = process.env.SANDBOX_BIN;
const skip = bin ? false : "set SANDBOX_BIN to test the sandbox";
const jobs = async () => Promise.all([0, 1].map(() => mkdtemp(path.join(tmpdir(), "job-"))));

test("sandbox: own directory works, other jobs and network do not", { skip }, async () => {
  const [mine, other] = await jobs();
  await writeFile(path.join(mine, "a"), "mine");
  await writeFile(path.join(other, "secret"), "other");
  const run = (...cmd) => runSandboxed(bin, [mine, ...cmd], mine, 5000);
  assert.equal(await run("cat", path.join(mine, "a")), "mine");
  await assert.rejects(run("cat", path.join(other, "secret")), /Permission denied/);
  await assert.rejects(run("cp", path.join(mine, "a"), path.join(other, "b")), /Permission denied/);
  await assert.rejects(run("cat", "/proc/self/environ"), /Permission denied/);
  await assert.rejects(run("bash", "-c", "exec 3<>/dev/tcp/1.1.1.1/80"), /not permitted/i);
  await assert.rejects(run("bash", "-c", `kill -9 ${process.pid}`), /not permitted/i);
});

test("ffmpeg manifests must pin protocol and demuxer", async () => {
  for (const name of ["video", "audio", "subtitle"]) {
    const good = JSON.parse(await readFile(new URL(`../../../plugins/${name}.json`, import.meta.url)));
    parseManifest(good);
    assert.throws(() => parseManifest({ ...good, args: good.args.filter((a) => a !== "-protocol_whitelist" && a !== "file") }));
  }
});

test("playlists are not accepted as media", () => {
  assert.equal(detectType(Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n")), undefined);
  assert.equal(detectType(Buffer.from("ffconcat version 1.0\n")), undefined);
  assert.equal(detectType(Buffer.from("1\n00:00:01,000 --> 00:00:02,000\nhalo\n")), "srt");
});
