import path from "node:path";

/** Only these binaries may ever be started by a plugin. */
export const ALLOWED_COMMANDS = ["vips", "ffmpeg", "pandoc", "soffice", "7zz", "pdftotext", "tesseract"] as const;

export type Option =
  | { type: "integer"; min: number; max: number; default: number }
  | { type: "enum"; values: string[]; default: string };

export interface Manifest {
  id: string;
  command: (typeof ALLOWED_COMMANDS)[number];
  inputs: string[];
  outputs: string[];
  args: string[];
  /** Appended to the output path per format, e.g. "[Q={quality}]". */
  suffix: Record<string, string>;
  options: Record<string, Option>;
  /** Extra arguments per output format, inserted where args has "{outputArgs}". */
  outputArgs?: Record<string, string[]>;
  /** Forced input demuxer per input format, available as "{demuxer}". */
  demuxers?: Record<string, string>;
  timeoutSeconds: number;
}

const ID = /^[a-z0-9-]{1,40}$/;
const EXT = /^[a-z0-9]{1,10}$/;
const VALUE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,39}$/; // cannot start with "-"
const PLACEHOLDER = /\{([^}]*)\}/g;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(`invalid manifest: ${message}`);
}

export function parseManifest(raw: unknown): Manifest {
  check(raw && typeof raw === "object", "not an object");
  const m = raw as Manifest;
  const known = ["id", "command", "inputs", "outputs", "args", "suffix", "options", "outputArgs", "demuxers", "timeoutSeconds"];
  check(Object.keys(m).every((k) => known.includes(k)), "unknown field");
  check(typeof m.id === "string" && ID.test(m.id), "id");
  check(ALLOWED_COMMANDS.includes(m.command), "command not allowed");
  for (const list of [m.inputs, m.outputs])
    check(Array.isArray(list) && list.length > 0 && list.every((e) => typeof e === "string" && EXT.test(e)), "formats");
  check(Number.isInteger(m.timeoutSeconds) && m.timeoutSeconds > 0 && m.timeoutSeconds <= 3600, "timeoutSeconds");
  check(m.options && typeof m.options === "object", "options");
  for (const [name, o] of Object.entries(m.options)) {
    check(ID.test(name), "option name");
    if (o.type === "integer")
      check([o.min, o.max, o.default].every(Number.isInteger) && o.min >= 0 && o.min <= o.default && o.default <= o.max, name);
    else
      check(o.type === "enum" && Array.isArray(o.values) && o.values.every((v) => VALUE.test(v)) && o.values.includes(o.default), name);
  }
  check(Array.isArray(m.args) && m.args.every((a) => typeof a === "string"), "args");
  check(m.suffix && typeof m.suffix === "object", "suffix");
  for (const [ext, s] of Object.entries(m.suffix))
    check(m.outputs.includes(ext) && typeof s === "string" && /^\[[A-Za-z0-9_=,{}-]*\]$/.test(s), "suffix");
  for (const [ext, list] of Object.entries(m.outputArgs ?? {}))
    check(m.outputs.includes(ext) && Array.isArray(list) && list.every((a) => typeof a === "string" && /^[A-Za-z0-9_:+.,()*=\/?-]+$/.test(a) && a !== "-i" && a !== "-protocol_whitelist" && a !== "-f"), "outputArgs");
  for (const d of Object.values(m.demuxers ?? {})) check(/^[a-z0-9_,]+$/.test(d), "demuxers");
  const builtIn = ["input", "output", "outputArgs", "demuxer"];
  for (const arg of [...m.args, ...Object.values(m.suffix)])
    for (const [, key = ""] of arg.matchAll(PLACEHOLDER))
      check(builtIn.includes(key) || Object.hasOwn(m.options, key), `placeholder ${key}`);
  if (m.command === "ffmpeg") {
    // The input must be local files only, parsed as the type we detected.
    check(m.args.join(" ").includes("-protocol_whitelist file -f {demuxer} -i {input}"), "unsafe ffmpeg input");
    check(m.args.filter((a) => a === "-i").length === 1, "one input only");
    check(m.inputs.every((i) => m.demuxers?.[i]), "demuxer missing");
  }
  return m;
}

export function buildArgs(m: Manifest, input: string, output: string, chosen: Record<string, unknown> = {}): string[] {
  if (!path.isAbsolute(input) || !path.isAbsolute(output)) throw new Error("paths must be absolute");
  for (const key of Object.keys(chosen)) if (!Object.hasOwn(m.options, key)) throw new Error(`unknown option ${key}`);
  const values = new Map<string, string>([["input", input], ["output", output]]);
  for (const [name, o] of Object.entries(m.options)) {
    const v = chosen[name] ?? o.default;
    const ok = o.type === "integer"
      ? typeof v === "number" && Number.isInteger(v) && v >= o.min && v <= o.max
      : typeof v === "string" && o.values.includes(v);
    if (!ok) throw new Error(`bad value for ${name}`);
    values.set(name, String(v));
  }
  const fill = (s: string) => s.replace(PLACEHOLDER, (_, key: string) => values.get(key)!);
  const suffix = m.suffix[path.extname(output).slice(1)] ?? "";
  const to = path.extname(output).slice(1);
  const demuxer = m.demuxers?.[path.extname(input).slice(1)];
  if (demuxer) values.set("demuxer", demuxer);
  return m.args.flatMap((a) => (a === "{outputArgs}" ? m.outputArgs?.[to] ?? [] : [fill(a) + (a === "{output}" ? fill(suffix) : "")]));
}
