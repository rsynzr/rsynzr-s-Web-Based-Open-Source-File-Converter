import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { buildArgs, detectDocument, detectType, META_WRITABLE, parseManifest, parseMeta, zipNames } from "@omni/core";
import { Queue } from "bullmq";
import Fastify, { type FastifyRequest } from "fastify";
import yazl from "yazl";
import { authRoutes, userOf } from "./auth.js";
import { stored } from "./store.js";

const dir = process.env.PLUGIN_DIR ?? path.resolve("plugins");
const jobsDir = process.env.JOBS_DIR ?? "/data/jobs";
const password = process.env.REDIS_PASSWORD;
if (!password) throw new Error("REDIS_PASSWORD is required");

const plugins = await Promise.all(
  (await readdir(dir)).filter((f) => f.endsWith(".json"))
    .map(async (f) => parseManifest(JSON.parse(await readFile(path.join(dir, f), "utf8")))));
const queue = new Queue("convert", { connection: { host: process.env.REDIS_HOST ?? "redis", port: 6379, password } });

const MAX_UPLOAD = 200 * 1024 * 1024;
const MAX_IMAGE = 50 * 1024 * 1024;
const MAX_WAITING = 100;
const MAX_BATCH = 500;
const MIN_FREE = 400 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// The API is only reachable through nginx, which overwrites X-Forwarded-For.
const app = Fastify({ trustProxy: true, logger: true, bodyLimit: 1024 * 1024, requestTimeout: 300_000 });
await app.register(helmet);
await app.register(rateLimit, { max: 2000, timeWindow: "1 minute" });
await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1, fields: 0, parts: 1 } });

// Stops other websites from posting to a local instance.
app.addHook("onRequest", async (req, reply) => {
  if (req.method === "POST" && req.headers["sec-fetch-site"] === "cross-site")
    return reply.code(403).send({ error: "Permintaan lintas situs ditolak." });
});

authRoutes(app);
const TRIAL = 3;
const { map: trials, save: saveTrials } = stored<{ used: number; day: string }>("trials");
const today = () => new Date().toISOString().slice(0, 10);
const usedBy = (ip: string) => (trials.get(ip)?.day === today() ? trials.get(ip)!.used : 0);
const count = (ip: string, change: number) => {
  for (const [k, t] of trials) if (t.day !== today()) trials.delete(k);
  trials.set(ip, { used: Math.max(0, usedBy(ip) + change), day: today() });
  saveTrials();
};
const link = (value = "") => (/^(https:\/\/|mailto:)[^\s"<>]+$/.test(value) ? value : "");
const support = link(process.env.SUPPORT_URL);
const contact = link(process.env.CONTACT_URL);
const github = process.env.GITHUB_URL?.startsWith("https://github.com/") ? process.env.GITHUB_URL : "";
app.get("/api/me", async (req) => ({ user: userOf(req) ?? null, trialLeft: Math.max(0, TRIAL - usedBy(req.ip)), github, support, contact }));

app.get("/health", async () => ({ ok: true }));
app.get("/api/formats", async () => plugins.map(({ id, inputs, outputs }) => ({ id, inputs, outputs })));

app.post<{ Querystring: { to?: string; quality?: string; meta?: string } }>(
  "/api/jobs",
  { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } },
  async (req, reply) => {
    const disk = await statfs(jobsDir);
    if (disk.bavail * disk.bsize < MIN_FREE) return reply.code(507).send({ error: "Penyimpanan penuh. Unduh hasil, lalu coba lagi nanti." });
    if ((await queue.getWaitingCount()) >= MAX_WAITING) return reply.code(503).send({ error: "Antrean penuh. Coba lagi sebentar." });

    let { to = "" } = req.query;
    const { quality, meta: action } = req.query;
    const guest = !userOf(req);
    const used = usedBy(req.ip);
    if (guest && used >= TRIAL) return reply.code(401).send({ error: "Trial 3 file habis. Buat akun atau masuk untuk lanjut." });
    if (guest) count(req.ip, 1); // reserve before any await, so parallel uploads cannot pass
    const id = randomUUID();
    const work = path.join(jobsDir, id);
    await mkdir(work, { mode: 0o700 });
    let queued = false;
    try {
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: "Tidak ada file." });
      const upload = path.join(work, "upload");
      await pipeline(file.file, createWriteStream(upload, { flags: "wx", mode: 0o600 }));
      if (file.file.truncated) return reply.code(413).send({ error: "File lebih besar dari 200 MB." });

      const handle = await open(upload);
      const head = Buffer.alloc(512);
      await handle.read(head, 0, 512, 0).finally(() => handle.close());
      const from = detectType(head)
        ?? (head.readUInt32LE(0) === 0x04034b50
          ? ((await stat(upload)).size <= MAX_IMAGE ? detectDocument(await readFile(upload)) : undefined) ?? "zip"
          : head.readUInt32LE(0) === 0xe011cfd0 && (await stat(upload)).size <= MAX_IMAGE ? detectDocument(await readFile(upload)) : undefined);
      if (action) {
        let meta;
        try {
          // Values travel in a header so they do not end up in request logs.
          meta = parseMeta(action, JSON.parse(decodeURIComponent(String(req.headers["x-meta"] ?? "%7B%7D"))));
        } catch {
          return reply.code(400).send({ error: "Isian metadata tidak valid." });
        }
        if (!from || (meta.action !== "read" && !META_WRITABLE.includes(from)))
          return reply.code(415).send({ error: "Format ini tidak didukung untuk aksi tersebut." });
        to = meta.action === "read" ? "json" : from;
        await queue.add("convert", { plugin: "meta", from, to, options: {}, meta, owner: userOf(req) ?? `ip:${req.ip}` },
          { jobId: id, attempts: 1, removeOnComplete: { age: 3600 }, removeOnFail: { age: 3600 } });
        queued = true;
        return reply.code(202).send({ id });
      }
      const plugin = from && plugins.find((p) => p.inputs.includes(from) && p.outputs.includes(to));
      if (!plugin) return reply.code(415).send({ error: "Format tidak didukung." });

      if (["jpg", "png", "webp", "avif", "gif", "tiff"].includes(from) && (await stat(upload)).size > MAX_IMAGE)
        return reply.code(413).send({ error: "Gambar lebih besar dari 50 MB." });

      const options = quality === undefined || !("quality" in plugin.options) ? {} : { quality: Number(quality) };
      try {
        buildArgs(plugin, "/in", `/out.${to}`, options); // validate before queueing
      } catch {
        return reply.code(400).send({ error: "Opsi tidak valid." });
      }
      await queue.add("convert", { plugin: plugin.id, from, to, options, owner: userOf(req) ?? `ip:${req.ip}` },
        { jobId: id, attempts: 1, removeOnComplete: { age: 3600 }, removeOnFail: { age: 3600 } });
      queued = true;
      return reply.code(202).send({ id });
    } finally {
      if (!queued && guest) count(req.ip, -1);
      if (!queued) await rm(work, { recursive: true, force: true });
    }
  });

/** A job is visible only to its creator (same account, or same IP for guests). */
async function findJob(id: string, req: FastifyRequest) {
  const job = UUID.test(id) ? await queue.getJob(id) : undefined;
  const owner = job?.data.owner;
  return job && (owner === userOf(req) || owner === `ip:${req.ip}`) ? job : undefined;
}

app.get<{ Params: { id: string } }>("/api/jobs/:id", async (req, reply) => {
  const job = await findJob(req.params.id, req);
  if (!job) return reply.code(404).send({ error: "Tidak ditemukan." });
  const state = await job.getState();
  // Engine errors stay in the worker log; they can leak paths.
  return { state, to: job.data.to };
});

app.get<{ Params: { id: string } }>("/api/jobs/:id/result", async (req, reply) => {
  const job = await findJob(req.params.id, req);
  if (!job || (await job.getState()) !== "completed") return reply.code(404).send({ error: "Tidak ditemukan." });
  const name = `hasil.${job.data.to}`;
  const stream = createReadStream(path.join(jobsDir, job.id!, name));
  await new Promise((ok, fail) => stream.once("open", ok).once("error", fail));
  return reply.header("content-disposition", `attachment; filename="${name}"`).type("application/octet-stream").send(stream);
});

const uuid = { type: "string", pattern: UUID.source } as const;

app.post<{ Body: { ids: string[] } }>("/api/status", {
  schema: { body: { type: "object", required: ["ids"], additionalProperties: false,
    properties: { ids: { type: "array", maxItems: 100, items: uuid } } } },
}, async (req) => Promise.all(req.body.ids.map(async (id) => {
  const job = await findJob(id, req);
  return { id, state: job ? await job.getState() : "expired" };
})));

interface Item { id: string; name: string }

app.post<{ Body: { items: Item[] } }>("/api/bundles", {
  schema: { body: { type: "object", required: ["items"], additionalProperties: false,
    properties: { items: { type: "array", minItems: 1, maxItems: MAX_BATCH, items: {
      type: "object", required: ["id", "name"], additionalProperties: false,
      properties: { id: uuid, name: { type: "string", maxLength: 255 } } } } } } },
}, async (req, reply) => {
  const found: Array<{ file: string; name: string; ext: string }> = [];
  for (const { id, name } of req.body.items) {
    const job = await findJob(id, req);
    if (!job || (await job.getState()) !== "completed") return reply.code(409).send({ error: "Ada hasil yang belum siap atau sudah dihapus." });
    found.push({ file: path.join(id, `hasil.${job.data.to}`), name, ext: job.data.to });
  }
  const names = zipNames(found);
  const id = randomUUID();
  await mkdir(path.join(jobsDir, id), { mode: 0o700 });
  await writeFile(path.join(jobsDir, id, "bundle.json"), JSON.stringify({ owner: userOf(req) ?? `ip:${req.ip}`, entries: found.map((f, i) => [f.file, names[i]]) }), { mode: 0o600 });
  return reply.code(201).send({ id });
});

app.get<{ Params: { id: string } }>("/api/bundles/:id", async (req, reply) => {
  const { id } = req.params;
  const text = UUID.test(id) ? await readFile(path.join(jobsDir, id, "bundle.json"), "utf8").catch(() => undefined) : undefined;
  if (!text) return reply.code(404).send({ error: "Tidak ditemukan." });
  const { owner, entries } = JSON.parse(text) as { owner: string; entries: Array<[string, string]> };
  if (owner !== userOf(req) && owner !== `ip:${req.ip}`) return reply.code(404).send({ error: "Tidak ditemukan." });
  // Check everything first: a missing file cannot be reported once streaming starts.
  const ready = await Promise.all(entries.map(([f]) => stat(path.join(jobsDir, f)))).catch(() => undefined);
  if (!ready) return reply.code(410).send({ error: "Sebagian hasil sudah dihapus." });
  const zip = new yazl.ZipFile();
  // Images are already compressed, so entries are only stored.
  for (const [f, name] of entries) zip.addFile(path.join(jobsDir, f), name, { compress: false });
  zip.end();
  return reply.header("content-disposition", 'attachment; filename="hasil.zip"').type("application/zip").send(zip.outputStream);
});

await app.listen({ host: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 3000) });
