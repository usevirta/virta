export function slugBase(name: string, fallback = "page"): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 100)
    .replace(/^-|-$/g, "");
  if (!slug) return fallback;
  return /^(con|prn|aux|nul|com\d|lpt\d)$/.test(slug) ? `${fallback}-${slug}` : slug;
}

// Call once per export, then allocate paths in ascending page id order.
export function createPagePathAllocator() {
  const used = new Set<string>();
  const next = new Map<string, number>();
  return (page: { name: string; kind: string }) => {
    const folder = page.kind === "email" ? "emails" : "pages";
    const base = slugBase(page.name);
    let slug = base;
    let suffix = next.get(base) ?? 2;
    while (used.has(slug)) slug = `${base}-${suffix++}`;
    next.set(base, suffix);
    used.add(slug);
    return { slug, path: `${folder}/${slug}.html` };
  };
}
