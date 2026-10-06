export function workspacePath(slug: string, section?: "members"): string {
  const base = `/w/${encodeURIComponent(slug)}`;
  return section ? `${base}/${section}` : base;
}
