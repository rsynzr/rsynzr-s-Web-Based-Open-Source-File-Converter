import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { stored } from "./store.js";

const dir = process.env.USERS_DIR ?? "/data/users";
const AGE = 8 * 60 * 60;
const { map: sessions, save } = stored<{ user: string; until: number }>("sessions");
const digest = (value: string) => createHash("sha256").update(value).digest("hex"); // tokens are never stored raw
const hash = (password: string, salt: Buffer) => new Promise<Buffer>((ok, fail) =>
  scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? fail(e) : ok(k))));
const file = (user: string) => path.join(dir, createHash("sha256").update(user).digest("hex"));
const token = (req: FastifyRequest) => /(?:^|; )sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? "")?.[1] ?? "";
const cookie = (value: string, age: number) =>
  `sid=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`;

const newCode = () => randomBytes(16).toString("hex");
const failures = new Map<string, { n: number; until: number }>();
const locked = (user: string) => { const f = failures.get(user); return !!f && f.n >= 10 && f.until > Date.now(); };
const fail = (user: string) => {
  if (failures.size > 10_000) failures.clear();
  const f = failures.get(user);
  failures.set(user, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 15 * 60 * 1000 });
};
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
/** Record: salt:scrypt(password):sha256(recovery code) */
async function makeRecord(password: string) {
  const salt = randomBytes(16);
  const code = newCode();
  return { code, record: `${salt.toString("hex")}:${(await hash(password, salt)).toString("hex")}:${digest(code)}` };
}

export function userOf(req: FastifyRequest): string | undefined {
  const s = sessions.get(digest(token(req)));
  return s && s.until > Date.now() ? s.user : undefined;
}

export function authRoutes(app: FastifyInstance) {
  const options = {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: { body: { type: "object", required: ["username", "password"], additionalProperties: false, properties: {
      username: { type: "string", pattern: "^[a-z0-9_.-]{3,32}$" },
      password: { type: "string", minLength: 10, maxLength: 128 } } } },
  };
  type Route = { Body: { username: string; password: string } };
  const start = (user: string) => {
    for (const [k, s] of sessions) if (s.until < Date.now()) sessions.delete(k);
    const id = randomBytes(32).toString("hex");
    sessions.set(digest(id), { user, until: Date.now() + AGE * 1000 });
    save();
    return cookie(id, AGE);
  };

  app.post<Route>("/api/register", options, async (req, reply) => {
    const { username, password } = req.body;
    const { code, record } = await makeRecord(password);
    try {
      await writeFile(file(username), record, { flag: "wx", mode: 0o600 });
    } catch {
      return reply.code(409).send({ error: "Nama pengguna tidak bisa dipakai." });
    }
    return reply.header("set-cookie", start(username)).send({ user: username, recovery: code });
  });

  app.post<Route>("/api/login", options, async (req, reply) => {
    const { username, password } = req.body;
    if (locked(username)) return reply.code(429).send({ error: "Terlalu banyak percobaan. Coba lagi dalam 15 menit." });
    const [salt = "00", key = ""] = (await readFile(file(username), "utf8").catch(() => "")).split(":");
    const actual = await hash(password, Buffer.from(salt, "hex")); // same work for unknown users
    const expected = Buffer.from(key, "hex");
    if (!same(actual, expected) && (fail(username), true))
      return reply.code(401).send({ error: "Nama pengguna atau kata sandi salah." });
    return reply.header("set-cookie", start(username)).send({ user: username });
  });

  app.post("/api/logout", async (req, reply) => {
    sessions.delete(digest(token(req)));
    save();
    return reply.header("set-cookie", cookie("", 0)).send({ ok: true });
  });

  app.post<{ Body: { oldPassword: string; password: string } }>("/api/password", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    schema: { body: { type: "object", required: ["oldPassword", "password"], additionalProperties: false, properties: {
      oldPassword: { type: "string", maxLength: 128 }, password: { type: "string", minLength: 10, maxLength: 128 } } } },
  }, async (req, reply) => {
    const user = userOf(req);
    if (!user) return reply.code(401).send({ error: "Masuk dulu." });
    const [salt = "00", key = ""] = (await readFile(file(user), "utf8")).split(":");
    const actual = await hash(req.body.oldPassword, Buffer.from(salt, "hex"));
    const expected = Buffer.from(key, "hex");
    if (expected.length !== actual.length || !timingSafeEqual(actual, expected))
      return reply.code(403).send({ error: "Kata sandi lama salah." });
    const { code, record } = await makeRecord(req.body.password);
    await writeFile(file(user), record, { mode: 0o600 });
    for (const [k, s] of sessions) if (s.user === user) sessions.delete(k); // log out everywhere
    return reply.header("set-cookie", start(user)).send({ recovery: code });
  });

  app.post<{ Body: { username: string; code: string; password: string } }>("/api/reset", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    schema: { body: { type: "object", required: ["username", "code", "password"], additionalProperties: false, properties: {
      username: { type: "string", pattern: "^[a-z0-9_.-]{3,32}$" }, code: { type: "string", pattern: "^[a-f0-9]{32}$" },
      password: { type: "string", minLength: 10, maxLength: 128 } } } },
  }, async (req, reply) => {
    const { username } = req.body;
    const [, , stored = ""] = (await readFile(file(username), "utf8").catch(() => "")).split(":");
    if (!same(Buffer.from(digest(req.body.code)), Buffer.from(stored)))
      return reply.code(401).send({ error: "Nama pengguna atau kode pemulihan salah." });
    const { code, record } = await makeRecord(req.body.password);
    await writeFile(file(username), record, { mode: 0o600 });
    failures.delete(username);
    for (const [k, s] of sessions) if (s.user === username) sessions.delete(k);
    return reply.header("set-cookie", start(username)).send({ recovery: code });
  });
}
