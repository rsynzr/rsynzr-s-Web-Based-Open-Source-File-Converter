import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
import { decrypt, encrypt } from "./crypt";

const IMAGE_TARGETS = ["webp", "avif", "jpg", "png"];
const AUDIO_TARGETS = ["mp3", "wav", "flac", "ogg", "m4a", "opus"];

const IMAGE_AND_OCR = [...IMAGE_TARGETS, "txt"];

/** Only picks the menu; the server decides the real type from the content. */
function targetsFor(name: string): string[] {
  const ext = name.split(".").pop()!.toLowerCase();
  if (["flv", "wmv", "mp4", "mov", "mkv", "webm", "avi"].includes(ext)) return ["mp4", "webm", "mkv", "mov", ...AUDIO_TARGETS];
  if (AUDIO_TARGETS.includes(ext) || ["aac", "aiff", "aif"].includes(ext)) return AUDIO_TARGETS;
  if (["srt", "vtt", "ass"].includes(ext)) return ["vtt", "srt", "ass"];
  if (["zip", "7z", "tar"].includes(ext)) return ["zip", "7z", "tar"];
  if (ext === "pdf") return ["txt"];
  if (["xlsx", "pptx"].includes(ext)) return ["pdf"];
  if (["ods", "odp", "rtf", "doc", "xls", "ppt"].includes(ext)) return ["pdf"];
  if (["docx", "odt"].includes(ext)) return ["pdf", "txt", "html", "epub", ...(ext === "odt" ? ["docx"] : [])];
  if (ext === "epub") return ["txt", "html", "docx"];
  if (["jpg", "jpeg", "png", "webp"].includes(ext)) return IMAGE_AND_OCR;
  return IMAGE_TARGETS;
}
const isImage = (name: string) => [IMAGE_TARGETS, IMAGE_AND_OCR].includes(targetsFor(name));
const PRESETS = [
  { label: "Untuk web (WebP 80)", to: "webp", quality: 80 },
  { label: "Sekecil mungkin (AVIF 55)", to: "avif", quality: 55 },
  { label: "Paling kompatibel (JPG 90)", to: "jpg", quality: 90 },
  { label: "Tanpa rugi (PNG)", to: "png", quality: 100 },
];
const MAX_FILES = 500;
const limitFor = (name: string) => (isImage(name) || /\.(docx|xlsx|pptx|doc|xls|ppt|odt|ods|odp|rtf|epub)$/i.test(name) ? 50 : 200) * 1024 * 1024;

type State = "siap" | "mengunggah" | "diproses" | "selesai" | "gagal";
type Row = { key: number; file: File; to: string; quality: number; state: State; id?: string; note?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries while the server says it is busy. */
async function api(url: string, init?: RequestInit) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init);
    if ((res.status === 429 || res.status === 503) && attempt < 40) { await sleep(Math.min(1000 * (attempt + 1), 5000)); continue; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Gagal (${res.status}).`);
    return data;
  }
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function Vault() {
  const [file, setFile] = useState<File>();
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");
  async function run(lock: boolean) {
    if (!file) return setNote("Pilih file dulu.");
    if (file.size > 200 * 1024 * 1024) return setNote("Maksimal 200 MB.");
    if (lock && password.length < 10) return setNote("Kata sandi minimal 10 karakter.");
    setNote("Memproses...");
    try {
      const out = await (lock ? encrypt : decrypt)(await file.arrayBuffer(), password);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([out]));
      a.download = lock ? `${file.name}.omni` : file.name.replace(/\.omni$/, "");
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      setNote("Selesai.");
    } catch (e) { setNote((e as Error).message); }
  }
  return (
    <section>
      <h2>Kunci file dengan kata sandi</h2>
      <p>AES-256, diproses di browser. File dan kata sandi tidak dikirim ke server. Kata sandi yang lupa tidak bisa dipulihkan.</p>
      <label>File<input type="file" onChange={(e) => setFile(e.target.files?.[0])} /></label>
      <label>Kata sandi file<input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <p className="actions"><button onClick={() => run(true)}>Enkripsi</button><button onClick={() => run(false)}>Buka .omni</button></p>
      <p role="status">{note}</p>
    </section>
  );
}

type Me = { user: string | null; trialLeft: number; github: string; support?: string; contact?: string };

function Metadata({ refresh }: { refresh: () => void }) {
  const [file, setFile] = useState<File>();
  const [fields, setFields] = useState({ title: "", author: "", comment: "" });
  const [note, setNote] = useState("");
  const [tags, setTags] = useState("");
  const [result, setResult] = useState("");
  async function run(action: "read" | "clean" | "write") {
    if (!file) return setNote("Pilih file dulu.");
    setNote("Memproses..."); setTags(""); setResult("");
    try {
      const body = new FormData();
      body.append("file", file);
      const { id } = await api(`/api/jobs?meta=${action}`, { method: "POST", body, headers: { "x-meta": encodeURIComponent(JSON.stringify(fields)) } });
      refresh();
      for (let i = 0; i < 180; i++) {
        await sleep(1000);
        const { state } = await api(`/api/jobs/${id}`);
        if (state === "failed") break;
        if (state !== "completed") continue;
        if (action === "read") setTags(JSON.stringify(await api(`/api/jobs/${id}/result`), null, 2));
        else setResult(`/api/jobs/${id}/result`);
        return setNote("Selesai.");
      }
      setNote("Metadata gagal diproses.");
    } catch (e) { setNote((e as Error).message); }
  }
  return (
    <section>
      <h2>Metadata</h2>
      <p>Lihat isinya untuk semua format. Hapus dan tulis untuk JPG, PNG, WebP, TIFF, GIF, MP4, MOV, M4A.</p>
      <label>File<input type="file" onChange={(e) => { setFile(e.target.files?.[0]); setTags(""); setResult(""); setNote(""); }} /></label>
      {([["title", "Judul"], ["author", "Pembuat"], ["comment", "Komentar"]] as const).map(([k, label]) => (
        <label key={k}>{label} (untuk tulis)<input maxLength={500} value={fields[k]} onChange={(e) => setFields({ ...fields, [k]: e.target.value })} /></label>
      ))}
      <p className="actions"><button onClick={() => run("read")}>Lihat</button><button onClick={() => run("clean")}>Hapus</button><button onClick={() => run("write")}>Tulis</button></p>
      <p role="status">{note} {result && <a href={result} download>Unduh file</a>}</p>
      {tags && <pre style={{ overflow: "auto", maxHeight: "20rem" }}>{tags}</pre>}
    </section>
  );
}

function Support({ me }: { me: Me }) {
  const [qris, setQris] = useState(true);
  const repo = me.github.replace(/\/$/, "");
  const issue = (title: string) => `${repo}/issues/new?title=${encodeURIComponent(title)}`;
  return (
    <footer>
      <h2>Dukung dan kirim masukan</h2>
      {qris && <figure><img src="/qris.png" alt="Kode QRIS untuk donasi" width={260} style={{ maxWidth: "100%" }} onError={() => setQris(false)} /><figcaption>Dukung lewat QRIS. Cek nama penerima sebelum membayar.</figcaption></figure>}
      <ul>
        {me.support && <li><a href={me.support} rel="noreferrer">Traktir kopi</a></li>}
        {repo && <>
          <li><a href={`${repo}/fork`} rel="noreferrer">Ikut berkontribusi di GitHub</a></li>
          <li><a href={issue("[Bug] ")} rel="noreferrer">Laporkan bug</a></li>
          <li><a href={issue("[Saran] ")} rel="noreferrer">Kirim saran</a></li>
          <li><a href={issue("[Ucapan] ")} rel="noreferrer">Kirim ucapan</a></li>
          <li><a href={`${repo}/security/advisories/new`} rel="noreferrer">Laporkan celah keamanan secara privat</a></li>
        </>}
        {me.contact && <li><a href={me.contact} rel="noreferrer">Hubungi langsung</a></li>}
      </ul>
      {repo && <p>Laporan di GitHub bisa dibaca publik, jadi jangan sertakan file atau data pribadi.</p>}
    </footer>
  );
}

function Account({ me, refresh }: { me: Me; refresh: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const keep = (data: { recovery?: string }) => { if (data.recovery) setRecovery(data.recovery); };
  const reset = async () => {
    try { keep(await api("/api/reset", json({ username, code: code.trim(), password }))); setError(""); setCode(""); setPassword(""); refresh(); }
    catch (e) { setError((e as Error).message); }
  };
  const send = async (url: string) => {
    try { keep(await api(url, url === "/api/logout" ? { method: "POST" } : json({ username, password }))); if (url === "/api/logout") setRecovery(""); setError(""); setPassword(""); refresh(); }
    catch (e) { setError((e as Error).message); }
  };
  const change = async () => {
    try { keep(await api("/api/password", json({ oldPassword: username, password }))); setUsername(""); setPassword(""); setError("Kata sandi diganti."); }
    catch (e) { setError((e as Error).message); }
  };
  if (me.user) return (
    <section id="akun">
      <p>Masuk sebagai <b>{me.user}</b> <button onClick={() => { setUsername(""); void send("/api/logout"); }}>Keluar</button></p>
      <label>Kata sandi lama<input type="password" autoComplete="current-password" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
      <label>Kata sandi baru (minimal 10 karakter)<input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {recovery && <p>Kode pemulihan (simpan sekarang, hanya ditampilkan sekali): <code>{recovery}</code></p>}
      <p className="actions"><button onClick={change}>Ganti kata sandi</button></p>
      <p role="alert">{error}</p>
    </section>
  );
  return (
    <section id="akun">
      <h2>Lanjut tanpa batas 3 file</h2>
      <form onSubmit={(e) => { e.preventDefault(); void send("/api/login"); }}>
        <label>Nama pengguna (huruf kecil, angka)<input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label>Kata sandi (minimal 10 karakter)<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <p className="actions"><button>Masuk</button><button type="button" onClick={() => send("/api/register")}>Buat akun</button></p>
      </form>
      <details>
        <summary>Lupa kata sandi?</summary>
        <p>Isi nama pengguna dan kata sandi baru di atas, lalu kode pemulihan di sini.</p>
        <label>Kode pemulihan<input autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></label>
        <button onClick={reset}>Atur ulang kata sandi</button>
      </details>
      <p role="alert">{error}</p>
    </section>
  );
}

function App() {
  const [me, setMe] = useState<Me>({ user: null, trialLeft: 3, github: "" });
  const refresh = () => void api("/api/me").then(setMe).catch(() => {});
  useEffect(refresh, []);
  const [rows, setRows] = useState<Row[]>([]);
  const [preset, setPreset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const next = useRef(0);

  const patch = (key: number, change: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...change } : r)));

  function add(files: FileList | null) {
    if (!files || busy) return;
    const { to, quality } = PRESETS[preset]!;
    const fresh = Array.from(files).map((file): Row => ({
      key: next.current++, file, quality, to: isImage(file.name) ? to : targetsFor(file.name)[0]!,
      ...(file.size > limitFor(file.name) ? { state: "gagal", note: "File terlalu besar" } : { state: "siap" }),
    }));
    setMessage(rows.length + fresh.length > MAX_FILES ? `Maksimal ${MAX_FILES} file. Sisanya tidak ditambahkan.` : "");
    setRows([...rows, ...fresh].slice(0, MAX_FILES));
  }

  function applyPreset(index: number) {
    setPreset(index);
    const { to, quality } = PRESETS[index]!;
    setRows((all) => all.map((r) => (r.state === "siap" && isImage(r.file.name) ? { ...r, to, quality } : r)));
  }

  async function convertAll() {
    setBusy(true); setMessage("");
    const todo = rows.filter((r) => r.state === "siap");
    const pending = new Map<string, number>(); // job id -> row key
    let uploading = true;
    let cursor = 0;

    async function upload() {
      while (cursor < todo.length) {
        const row = todo[cursor++]!;
        patch(row.key, { state: "mengunggah" });
        try {
          const form = new FormData();
          form.append("file", row.file);
          const { id } = await api(`/api/jobs?to=${row.to}&quality=${row.quality}`, { method: "POST", body: form });
          pending.set(id, row.key);
          patch(row.key, { state: "diproses", id });
        } catch (err) {
          patch(row.key, { state: "gagal", note: (err as Error).message });
        }
      }
    }

    async function watch() {
      while (uploading || pending.size > 0) {
        await sleep(1000);
        const ids = [...pending.keys()].slice(0, 100);
        if (!ids.length) continue;
        const list: Array<{ id: string; state: string }> = await api("/api/status", json({ ids }));
        for (const { id, state } of list) {
          if (!["completed", "failed", "expired"].includes(state)) continue;
          patch(pending.get(id)!, state === "completed" ? { state: "selesai" } : { state: "gagal", note: "Konversi gagal" });
          pending.delete(id);
        }
      }
    }

    try {
      await Promise.all([
        Promise.all([upload(), upload(), upload()]).finally(() => { uploading = false; }),
        watch(),
      ]);
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      uploading = false;
      setBusy(false);
      refresh();
    }
  }

  async function downloadZip() {
    try {
      const items = rows.filter((r) => r.state === "selesai").map((r) => ({ id: r.id!, name: r.file.name }));
      const { id } = await api("/api/bundles", json({ items }));
      location.assign(`/api/bundles/${id}`);
    } catch (err) {
      setMessage((err as Error).message);
    }
  }

  const finished = rows.filter((r) => r.state === "selesai" || r.state === "gagal").length;
  const done = rows.filter((r) => r.state === "selesai").length;

  return (
    <main>
      <header>
        <h1>File kamu, server kamu.</h1>
        <p>OmniConvert mengubah gambar, video, audio, subtitle, dokumen Office, PDF, EPUB, dan teks dalam foto (OCR) di mesin yang kamu kendalikan sendiri.</p>
        <p><a className="cta" href="#konversi">Coba 3 file gratis</a> {me.github && <a href={me.github} rel="noreferrer">Periksa kodenya di GitHub</a>}</p>
      </header>
      <section>
        <h2>Aman, dan bisa kamu periksa sendiri</h2>
        <dl>
          <dt>Setiap konversi dikurung</dt><dd>Sandbox Landlock dan seccomp membatasi file dan jaringan yang bisa disentuh.</dd>
          <dt>File tidak disimpan lama</dt><dd>Dihapus sekitar 1 jam setelah dibuat. Metadata gambar seperti GPS dibuang.</dd>
          <dt>Kata sandi tidak disimpan mentah</dt><dd>Disimpan sebagai hash scrypt, sesi memakai cookie HttpOnly.</dd>
          <dt>Open source (AGPL-3.0)</dt><dd>Kodenya terbuka. Celah dan batasannya ditulis di SECURITY.md.</dd>
        </dl>
      </section>
      <h2 id="konversi">Konversi</h2>
      {!me.user && <p>Sisa trial: {me.trialLeft} dari 3 file.</p>}
      <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}>
        Seret file ke sini atau pilih (gambar maksimal 50 MB; video, audio, subtitle maksimal 200 MB)
        <input type="file" multiple accept=".jpg,.jpeg,.png,.webp,.avif,.mp4,.mov,.mkv,.webm,.avi,.mp3,.wav,.flac,.ogg,.m4a,.aac,.pdf,.docx,.xlsx,.pptx,.odt,.doc,.xls,.ppt,.flv,.wmv,.aif,.aiff,.ods,.odp,.rtf,.gif,.tif,.tiff,.epub,.zip,.7z,.tar,.srt,.vtt,.ass" disabled={busy}
          onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
      </label>
      <label>Preset gambar yang belum diproses
        <select value={preset} disabled={busy} onChange={(e) => applyPreset(Number(e.target.value))}>
          {PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
        </select>
      </label>
      <p className="actions">
        <button onClick={convertAll} disabled={busy || !rows.some((r) => r.state === "siap")}>Konversi semua</button>
        <button onClick={downloadZip} disabled={busy || done === 0}>Unduh ZIP ({done})</button>
        <button onClick={() => setRows([])} disabled={busy || rows.length === 0}>Kosongkan</button>
      </p>
      {rows.length > 0 && <label>{finished} dari {rows.length} selesai diproses<progress value={finished} max={rows.length} /></label>}
      <p role="status">{message}</p>
      {rows.length > 0 && (
        <table>
          <thead><tr><th>File</th><th>Menjadi</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td>{r.file.name}</td>
                <td>
                  <select aria-label={`Format untuk ${r.file.name}`} value={r.to} disabled={busy || r.state !== "siap"}
                    onChange={(e) => patch(r.key, { to: e.target.value })}>
                    {targetsFor(r.file.name).map((t) => <option key={t} value={t}>{t.toUpperCase()}</option>)}
                  </select>
                </td>
                <td>{r.state === "selesai" ? <a href={`/api/jobs/${r.id}/result`} download>Unduh</a> : (r.note ?? r.state)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Metadata refresh={refresh} />
      <Vault />
      <Account me={me} refresh={refresh} />
      <Support me={me} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
