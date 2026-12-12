/** Frame documents have opaque origins. Project links are relative URL references. */
export function isInternalLink(href: string): boolean {
  const value = href.trim().replace(/[\t\r\n]/g, "");
  return !/^(?:#|[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(value);
}
