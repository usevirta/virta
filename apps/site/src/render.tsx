import { renderToStaticMarkup } from "react-dom/server";
import { Brand } from "../../web/src/ui/components/Brand";
import { AUTHOR_URL, REPO_URL, SIGNUP_URL, SITE_URL, SITEMAP_NAMESPACE } from "./config";
import { Docs, guides } from "./Docs";
import { Home } from "./Home";
import { Icon } from "./Icon";

export const pages = [
  {
    path: "/",
    title: "Virta — Design in real HTML & CSS",
    description:
      "Design live web pages with your team and AI agents on a shared canvas. Virta is free and open source. Use the cloud or self-host with Docker.",
  },
  ...guides,
];
type Page = (typeof pages)[number];

function Logo() {
  return (
    <a className="logo" href="/" aria-label="Virta home">
      <Brand name="Virta" variant="lockup" size={34} decorative />
    </a>
  );
}
function Header({ path }: { path: string }) {
  return (
    <header className="site-header">
      <div className="wrap">
        <Logo />
        <button
          className="icon-btn menu"
          aria-controls="navigation"
          aria-expanded="false"
          aria-label="Navigation"
        >
          <Icon name="menu" />
          <Icon name="close" />
        </button>
        <nav id="navigation" aria-label="Main">
          {[
            { url: "/#features", label: "Features" },
            { url: "/docs/", label: "Docs" },
            { url: "/docs/self-host/", label: "Self-host" },
            { url: "/docs/mcp/", label: "MCP" },
          ].map(({ url, label }) => (
            <a key={url} href={url} aria-current={path === url ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <div className="utilities">
          <a href={REPO_URL} className="icon-btn repo" aria-label="Virta on GitHub">
            <Icon name="github" />
          </a>
          <button type="button" className="icon-btn theme" aria-label="Change theme">
            <Icon name="moon" />
            <Icon name="sun" />
          </button>
          <a className="button open" href={SIGNUP_URL}>
            Open Virta <Icon name="external" size={16} />
          </a>
        </div>
      </div>
    </header>
  );
}
function Footer() {
  return (
    <footer>
      <div className="wrap">
        <Logo />
        <nav aria-label="Footer">
          <a href="/docs/">Documentation</a>
          <a href="/docs/shortcuts/">Shortcuts</a>
          <a href={REPO_URL}>
            GitHub <Icon name="external" size={14} />
          </a>
          <a href={AUTHOR_URL}>
            Made by Gabriele Partiti <Icon name="external" size={14} />
          </a>
        </nav>
      </div>
    </footer>
  );
}
export function renderPage(page: Page, template: string) {
  const title = page.path === "/" ? page.title : `${page.title} · Virta Docs`;
  const canonical = SITE_URL + page.path;
  const metadata = renderToStaticMarkup(
    <>
      <title>{title}</title>
      <meta name="description" content={page.description} />
      <link rel="canonical" href={canonical} />
      <meta property="og:url" content={canonical} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={page.description} />
      <meta property="og:type" content={page.path === "/" ? "website" : "article"} />
      <meta property="og:site_name" content="Virta" />
      <meta property="og:image" content={SITE_URL + "/icon-512.png"} />
      <meta property="og:image:alt" content="Virta logo" />
      {page.path === "/" && (
        <link rel="preload" as="image" href="/dolomites.webp" fetchPriority="high" />
      )}
    </>,
  );
  const body = renderToStaticMarkup(
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Header path={page.path} />
      {"Content" in page ? <Docs guide={page} /> : <Home />}
      <Footer />
    </>,
  );
  return template.replace("<!--metadata-->", () => metadata).replace("<!--content-->", () => body);
}

export const robots = `User-agent: *
Allow: /
Sitemap: ${SITE_URL}/sitemap.xml
`;

export function sitemap() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="${SITEMAP_NAMESPACE}">
${pages.map((page) => `  <url><loc>${SITE_URL}${page.path}</loc></url>`).join("\n")}
</urlset>
`;
}
