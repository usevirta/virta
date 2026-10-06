import { html as htmlSpec, Parser, type DefaultTreeAdapterMap, type Token } from "parse5";

/**
 * - `unclosed`: an element that needs an end tag never gets one.
 * - `stray`: an end tag with no matching open element.
 * - `syntax`: a tokenizer error reported by the HTML5 parser (`code` is its standard error code).
 */
export type HtmlProblemKind = "unclosed" | "stray" | "syntax";

/** One parse problem, 1-based lines and columns as Monaco markers use them. */
export type HtmlProblem = {
  kind: HtmlProblemKind;
  /** Element name (unclosed, stray) or parser error code (syntax). */
  subject: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
};

/** Elements whose end tag may be omitted: never reported as unclosed. */
const OPTIONAL_END = new Set([
  "body",
  "caption",
  "colgroup",
  "dd",
  "dt",
  "head",
  "html",
  "li",
  "optgroup",
  "option",
  "p",
  "rb",
  "rp",
  "rt",
  "rtc",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
]);

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

type Location = Token.Location;
type Element = DefaultTreeAdapterMap["element"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];

/** The tree builder, recording every end tag token it sees (parse5 drops stray ones). */
class DiagnosticParser extends Parser<DefaultTreeAdapterMap> {
  readonly endTags: { tagName: string; location: Location }[] = [];

  override onEndTag(token: Token.TagToken): void {
    if (token.location) this.endTags.push({ tagName: token.tagName, location: token.location });
    super.onEndTag(token);
  }
}

const span = (location: Location) => ({
  startLine: location.startLine,
  startColumn: location.startCol,
  endLine: location.endLine,
  endColumn: location.endCol,
});

function isElement(node: DefaultTreeAdapterMap["childNode"]): node is Element {
  return "tagName" in node;
}

/**
 * Parse problems of a page's HTML (a body fragment) with the HTML5 parser, for markers that never
 * block editing (04 · Code editor). Never throws; results are in document order.
 */
export function htmlDiagnostics(html: string): HtmlProblem[] {
  const problems: HtmlProblem[] = [];
  let parser: DiagnosticParser;
  try {
    parser = DiagnosticParser.getFragmentParser(null, {
      sourceCodeLocationInfo: true,
      onParseError: (error) => {
        problems.push({ kind: "syntax", subject: error.code, ...span(error) });
      },
    }) as DiagnosticParser;
    parser.tokenizer.write(html, true);
  } catch {
    return problems;
  }
  const fragment = parser.getFragment();
  const closing = new Set<number>();

  const walk = (parent: ParentNode) => {
    for (const node of parent.childNodes) {
      if (!isElement(node)) continue;
      const location = node.sourceCodeLocation;
      if (location?.endTag) closing.add(location.endTag.startOffset);
      const start = location?.startTag;
      const selfClosed =
        start !== undefined && html.slice(start.endOffset - 2, start.endOffset) === "/>";
      const foreignSelfClosed = node.namespaceURI !== htmlSpec.NS.HTML && selfClosed;
      if (
        start &&
        !location?.endTag &&
        !VOID.has(node.tagName) &&
        !OPTIONAL_END.has(node.tagName) &&
        !foreignSelfClosed
      ) {
        problems.push({ kind: "unclosed", subject: node.tagName, ...span(start) });
      }
      walk(
        node.tagName === "template" ? (node as DefaultTreeAdapterMap["template"]).content : node,
      );
    }
  };
  walk(fragment);

  for (const { tagName, location } of parser.endTags) {
    if (!closing.has(location.startOffset)) {
      problems.push({ kind: "stray", subject: tagName, ...span(location) });
    }
  }
  return problems.sort((a, b) => a.startLine - b.startLine || a.startColumn - b.startColumn);
}
