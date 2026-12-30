import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = process.env.USERS_DIR ?? "/data/users";

/** A Map that survives restarts. Call save() after changing it. */
export function stored<V>(name: string) {
  const file = path.join(dir, `${name}.json`);
  let entries: Array<[string, V]> = [];
  try { entries = JSON.parse(readFileSync(file, "utf8")) as Array<[string, V]>; }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
  const map = new Map<string, V>(entries);
  const save = () => {
    writeFileSync(`${file}.tmp`, JSON.stringify([...map]), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  return { map, save };
}
