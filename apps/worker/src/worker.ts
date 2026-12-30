import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildArgs, checkDimensions, checkListing, metaArgs, type Meta, parseManifest, runSandboxed } from "@omni/core";
import { Worker } from "bullmq";

const password = process.env.REDIS_PASSWORD;
if (!password) throw new Error("REDIS_PASSWORD is required");
const dir = process.env.PLUGIN_DIR ?? path.resolve("plugins");
const jobsDir = process.env.JOBS_DIR ?? "/data/jobs";
const sandbox = process.env.SANDBOX_BIN ?? "/usr/local/bin/omni-sandbox";
await stat(sandbox); // refuse to start without the per-job jail
const TTL_MS = 60 * 60 * 1000;

const plugins = await Promise.all(
  (await readdir(dir)).filter((f) => f.endsWith(".json"))
    .map(async (f) => parseManifest(JSON.parse(await readFile(path.join(dir, f), "utf8")))));

/** Every engine process is jailed to its job directory and has CPU and output size limits. */
const limited = (command: string, args: string[], cwd: string, seconds: number, maxOutput?: number) =>
  runSandboxed("prlimit", [`--cpu=${seconds * 2}`, "--fsize=524288000", "--core=0", "--", sandbox, cwd, command, ...args], cwd, seconds * 1000, maxOutput);

/** List, validate, extract, re-check, then repack. Nested archives stay packed. */
async function repack(input: string, output: string, to: string, work: string) {
  const listing = await limited("7zz", ["l", "-slt", "-p", input], work, 30, 2_000_000);
  if (listing.length >= 2_000_000) throw new Error("listing too long");
  checkListing(listing, (await stat(input)).size);
  const out = path.join(work, "x");
  await mkdir(out);
  await limited("7zz", ["x", "-y", "-p", `-o${out}`, input], work, 120);
  let total = 0;
  for (const name of await readdir(out, { recursive: true })) {
    const info = await lstat(path.join(out, name));
    if (!info.isFile() && !info.isDirectory()) throw new Error("special file");
    if (info.isFile()) total += info.size;
  }
  if (total > 300 * 1024 * 1024) throw new Error("expands too much");
  await limited("7zz", ["a", `-t${to}`, output, `${out}/*`], work, 120);
}

const IMAGES = ["jpg", "png", "webp", "avif", "gif", "tiff"];
const MAX_SECONDS = 2 * 60 * 60;

/** Rejects oversized media before any decoding work starts. */
async function checkInputSize(plugin: string, from: string, demuxer: string | undefined, input: string, work: string) {
  if (IMAGES.includes(from)) {
    const size = async (field: string) => Number(await limited("vipsheader", ["-f", field, input], work, 10));
    return checkDimensions(await size("width"), await size("height"));
  }
  if (!demuxer) return; // subtitles, documents, archives
  const out = await limited("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-f", demuxer!,
    "-show_entries", "format=duration:stream=width,height", "-of", "json", "-i", input], work, 30);
  const info = JSON.parse(out) as { format?: { duration?: string }; streams?: Array<{ width?: number; height?: number }> };
  if (!(Number(info.format?.duration) <= MAX_SECONDS)) throw new Error("duration unknown or too long");
  if (info.streams?.some((s) => (s.width ?? 0) > 4096 || (s.height ?? 0) > 4096)) throw new Error("video too large");
}

interface Data { plugin: string; from: string; to: string; options: Record<string, unknown>; meta?: Meta }

const worker = new Worker<Data>("convert", async (job) => {
  const plugin = plugins.find((p) => p.id === job.data.plugin);
  if (!plugin && !job.data.meta) throw new Error("unknown plugin");
  const work = path.join(jobsDir, job.id!);
  const input = path.join(work, `input.${job.data.from}`);
  const output = path.join(work, `hasil.${job.data.to}`);
  try {
    await rename(path.join(work, "upload"), input);
    if (job.data.meta) {
      const out = await limited("exiftool", metaArgs(job.data.meta, input, output), work, 60, 1_000_000);
      if (job.data.meta.action === "read") {
        const [tags] = JSON.parse(out) as [Record<string, unknown>];
        delete tags.SourceFile; // server path
        await writeFile(output, JSON.stringify(tags, null, 2));
      }
      await stat(output);
      return;
    }
    if (!plugin) return;
    await checkInputSize(plugin.id, job.data.from, plugin.demuxers?.[job.data.from], input, work);
    const args = buildArgs(plugin, input, output, job.data.options);
    if (plugin.command === "soffice") {
      // Fresh profile: highest macro security, never update external links.
      const user = path.join(work, "profile", "user");
      await mkdir(user, { recursive: true });
      const set = (p: string, n: string, v: string) => `<item oor:path="/org.openoffice.Office.${p}"><prop oor:name="${n}" oor:op="fuse"><value>${v}</value></prop></item>`;
      await writeFile(path.join(user, "registrymodifications.xcu"), `<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry">${set("Common/Security/Scripting", "MacroSecurityLevel", "3")}${set("Common/Security/Scripting", "DisableMacrosExecution", "true")}${set("Writer/Content/Update", "Link", "0")}${set("Calc/Content/Update", "Link", "1")}</oor:items>`);
      args.unshift(`-env:UserInstallation=file://${work}/profile`, "--outdir", work);
    }
    if (plugin.command === "7zz") await repack(input, output, job.data.to, work);
    else await limited(plugin.command, args, work, plugin.timeoutSeconds);
    if (plugin.command === "soffice") await rename(path.join(work, "input.pdf"), output);
    if (plugin.command === "tesseract") await rename(`${output}.txt`, output);
    await stat(output);
  } catch (err) {
    await rm(output, { force: true });
    console.error(`job ${job.id} failed:`, (err as Error).message);
    throw new Error("conversion failed");
  } finally {
    await rm(input, { force: true });
    for (const temp of ["x", "profile"]) await rm(path.join(work, temp), { recursive: true, force: true });
  }
}, { connection: { host: process.env.REDIS_HOST ?? "redis", port: 6379, password }, concurrency: 2 });

async function sweep() {
  for (const name of await readdir(jobsDir)) {
    const target = path.join(jobsDir, name);
    const info = await stat(target).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs > TTL_MS) await rm(target, { recursive: true, force: true });
  }
}
const timer = setInterval(() => void sweep().catch((e) => console.error(e.message)), 5 * 60 * 1000);

worker.on("ready", () => console.log("worker ready"));
worker.on("error", (e) => console.error(e.message));
process.on("SIGTERM", () => { clearInterval(timer); void worker.close().then(() => process.exit(0)); });
