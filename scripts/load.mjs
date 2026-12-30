// Sends 500 images, waits for all of them, then downloads them as one ZIP.
import { readFile, writeFile } from "node:fs/promises";

const [base = "http://127.0.0.1:8080", sample, out = "load.zip", total = "500"] = process.argv.slice(2);
if (!sample) throw new Error("usage: node scripts/load.mjs <url> <image> [zip] [count]");
const image = new Blob([await readFile(sample)]);
const started = Date.now();
const ids = [];

async function api(path, init) {
  for (;;) {
    const res = await fetch(base + path, init);
    if (res.status === 429 || res.status === 503) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res;
  }
}
const json = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

let sent = 0;
await Promise.all([1, 2, 3].map(async () => {
  while (sent < Number(total)) {
    sent++;
    const form = new FormData();
    form.append("file", image, "x.png");
    ids.push((await (await api("/api/jobs?to=webp", { method: "POST", body: form })).json()).id);
  }
}));

let pending = [...ids];
while (pending.length) {
  if (Date.now() - started > 600_000) throw new Error(`stuck with ${pending.length} jobs`);
  await new Promise((r) => setTimeout(r, 1000));
  const states = await (await api("/api/status", json({ ids: pending.slice(0, 100) }))).json();
  if (states.some((s) => s.state === "failed" || s.state === "expired")) throw new Error("a job failed");
  const done = new Set(states.filter((s) => s.state === "completed").map((s) => s.id));
  pending = pending.filter((id) => !done.has(id));
}
const bundle = await (await api("/api/bundles", json({ items: ids.map((id) => ({ id, name: "../x.png" })) }))).json();
await writeFile(out, Buffer.from(await (await api(`/api/bundles/${bundle.id}`)).arrayBuffer()));
console.log(`${ids.length} files in ${((Date.now() - started) / 1000).toFixed(1)} s`);
