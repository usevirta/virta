/** One or two capital letters for an avatar: first and last word of the name, or the email prefix. */
export function initialsOf(name: string, email: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const source = words.length > 0 ? words : [email.split("@")[0] ?? ""];
  const letters = source.length > 1 ? [source[0], source[source.length - 1]] : [source[0]];
  return letters
    .map((word) => Array.from(word ?? "")[0] ?? "")
    .join("")
    .toUpperCase();
}
