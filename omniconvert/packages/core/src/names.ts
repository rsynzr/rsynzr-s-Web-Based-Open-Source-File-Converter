/** Turns client-supplied names into flat, unique, safe ZIP entry names. */
export function zipNames(items: Array<{ name: string; ext: string }>): string[] {
  const used = new Set<string>();
  return items.map(({ name, ext }) => {
    const base = name.normalize("NFC").split(/[\\/]/).pop()!
      .replace(/\.[^.]*$/, "")
      .replace(/[\x00-\x1f\x7f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, "_")
      .replace(/^[.\s]+|[.\s]+$/g, "")
      .slice(0, 80) || "file";
    const safe = /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base) ? `_${base}` : base;
    let candidate = `${safe}.${ext}`;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${safe} (${n}).${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
