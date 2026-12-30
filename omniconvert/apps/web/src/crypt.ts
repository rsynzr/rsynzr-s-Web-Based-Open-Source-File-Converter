// File format: "OMNI1" | salt 16 | iv 12 | AES-256-GCM ciphertext and tag. Runs only in the browser.
const MAGIC = new TextEncoder().encode("OMNI1");

async function key(password: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encrypt(data: ArrayBuffer, password: string): Promise<Uint8Array<ArrayBuffer>> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: MAGIC }, await key(password, salt), data);
  const out = new Uint8Array(33 + body.byteLength);
  out.set(MAGIC); out.set(salt, 5); out.set(iv, 21); out.set(new Uint8Array(body), 33);
  return out;
}

export async function decrypt(data: ArrayBuffer, password: string): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(data);
  if (bytes.length < 49 || !MAGIC.every((b, i) => bytes[i] === b)) throw new Error("Bukan file .omni.");
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(21, 33), additionalData: MAGIC },
      await key(password, bytes.slice(5, 21)), bytes.slice(33)));
  } catch {
    throw new Error("Kata sandi salah atau file sudah diubah.");
  }
}
