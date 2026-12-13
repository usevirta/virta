import { SIGNUP_URL } from "./config";
import { Icon, type IconName } from "./Icon";
import { AgentGuide, SelfHost, Snippet } from "./Setup";
import { Shortcuts } from "./Shortcuts";

function GettingStarted() {
  return (
    <>
      <p>
        Each screen in Virta is a web page. You can edit it visually or work directly with the HTML
        and CSS. In this guide you’ll put a page on a board and try it in the browser.
      </p>
      <h2 id="workspace">Open a workspace</h2>
      <p>
        <a href={SIGNUP_URL}>Open Virta Cloud</a> or{" "}
        <a href="/docs/self-host/">start a local instance</a>. Choose your organization’s sign-in
        button if it has <a href="/docs/self-host/#oidc">single sign-on</a> enabled. For email
        login, enter your email, choose <strong>Email me a sign-in link</strong> and follow the
        link. Create a workspace or open one you’ve joined.
      </p>
      <h2 id="frame">Draw your first frame</h2>
      <ol>
        <li>
          Select <strong>New project</strong>, give it a name and choose{" "}
          <strong>Create project</strong>. Open the project’s first board.
        </li>
        <li>
          Press <kbd>F</kbd> and drag on the board. Virta creates a page and a frame that displays
          it at the size you drew.
        </li>
        <li>
          With the frame selected, open <strong>Code</strong>. Put this markup in the HTML source.
        </li>
      </ol>
      <Snippet>{`<section class="hero">
  <h1>Dolomites</h1>
  <a href="#trails">Explore trails</a>
</section>
<h2 id="trails">Alpine trails</h2>`}</Snippet>
      <p>In the CSS source, add a flexible layout and a heading that scales with the viewport.</p>
      <Snippet>{`.hero {
  display: grid;
  place-content: center;
  min-height: 100vh;
  background: #193958;
  color: white;
  text-align: center;
}
.hero h1 { font-size: clamp(3rem, 11vw, 8rem); }
.hero a { color: inherit; }`}</Snippet>
      <h2 id="interact">Try the page</h2>
      <p>
        Return to the board and select the frame. Press <kbd>Enter</kbd> to interact with it and
        follow the link to the trails heading. Press <kbd>Esc</kbd> to return to the board. With the
        Move tool, resize the frame to see the heading change size.
      </p>
      <p>
        Press <kbd>C</kbd> to leave a comment for a teammate. Save a named version with{" "}
        <kbd>Ctrl+Shift+S</kbd> or <kbd>⌘⇧S</kbd> before trying a different layout.
      </p>
    </>
  );
}

function Concepts() {
  return (
    <>
      <h2 id="boards">Projects and boards</h2>
      <p>
        A workspace holds members, projects and shared libraries. A project owns pages, boards,
        tokens and assets. Each board is an infinite canvas where you arrange frames, notes,
        drawings and connectors.
      </p>
      <p>
        For a workshop, add sticky notes, set a timer and vote on ideas. A wireframe section gives
        an <a href="/docs/mcp/">agent</a> structured screens and blocks to turn into page proposals.
      </p>
      <h2 id="frames">Pages, frames and snapshots</h2>
      <p>
        A page holds HTML, CSS and JavaScript. A frame shows that page at a viewport size and in a
        particular state. Place the same page in two frames to compare a phone and a desktop.
        Editing the source updates both.
      </p>
      <p>
        A snapshot replays actions such as clicks, typing and scrolling from a fresh page load. You
        can show a menu open in one frame and closed in another without duplicating the page.
      </p>
      <h2 id="components">Components and libraries</h2>
      <p>
        A component is a reusable custom element. Its definition lives in a library. Instances can
        supply their own attributes and slot content. Share a library across projects to receive
        updates, or copy it to make an independent project library.
      </p>
      <h2 id="tokens">Tokens and assets</h2>
      <p>
        Design tokens are named variables that become CSS custom properties. A collection can supply
        different values for modes such as light and dark. Use <code>var(--brand)</code> in a style
        rule when your collection defines <code>--brand</code>.
      </p>
      <p>
        Images, icons and fonts live in the project’s assets. Pages use symbolic references like{" "}
        <code>{"asset://<id>"}</code>. Export resolves them into files or configured public URLs.
      </p>
      <h2 id="prototypes">Flows and prototypes</h2>
      <p>
        A flow connects an element in one frame to a destination frame. Choose a trigger, such as a
        click, and a starting frame for the prototype. Play the flow to test how a visitor moves
        between screens.
      </p>
      <h2 id="collaboration">Collaboration and versions</h2>
      <p>
        People and connected agents share live presence. A lock gives one editor temporary control
        over a page’s source. Teammates can still review the board, pin comments to elements and
        reply in threads.
      </p>
      <p>
        A named version gives the team a point to preview or restore. Project history stays in Virta
        when you <a href="/docs/export-and-git/">export to Git</a>.
      </p>
    </>
  );
}

function ExportGuide() {
  return (
    <>
      <h2 id="export">Choose a version and profile</h2>
      <p>
        Open <strong>Export</strong> with <kbd>Ctrl+Shift+E</kbd> or <kbd>⌘⇧E</kbd>. Pick the
        current draft or a saved version. The profile determines what goes into the ZIP.
      </p>
      <ul>
        <li>
          <strong>Static</strong> gives you a folder ready to serve. Choose a start page and
          optionally turn navigation flows into links between files.
        </li>
        <li>
          <strong>Vite</strong> gives you a multipage project with page sources, components, styles
          and assets. In the extracted project, run <code>npm install</code> and then{" "}
          <code>npm run dev</code>.
        </li>
        <li>
          <strong>Agent</strong> adds context for a coding agent to the Vite project, including flow
          and state descriptions. You can include open comment threads.
        </li>
      </ul>
      <h2 id="zip">Download a ZIP</h2>
      <p>
        Review the preview and choose how to handle template placeholders, editor IDs and assets.
        Keep assets local for a self-contained download. Public asset URLs require a configured CDN
        and can be accessed by anyone with the URL.
      </p>
      <p>
        Choose <strong>Export and download</strong>. The worker assembles the files and packages the
        ZIP. Check <code>virta.json</code> for export warnings. Email pages use inline styles and
        omit JavaScript.
      </p>
      <h2 id="connect">Connect GitHub</h2>
      <p>
        An admin or editor can open <strong>Connect Git</strong>. Your server must have the GitHub
        App configured. On self-hosted installations, see the project GitHub App section of{" "}
        <code>.env.example</code>. The stock Compose profile doesn’t forward those optional settings
        automatically.
      </p>
      <ol>
        <li>
          Choose <strong>Install GitHub App</strong>, complete authorization in the browser and
          select <strong>Load repositories</strong>.
        </li>
        <li>
          Choose a writable repository, branch, folder prefix and export profile. Use a dedicated
          folder to keep hand-written code separate.
        </li>
        <li>
          Save the settings. In <strong>Sync now</strong>, enter a commit message and choose a
          direct commit or a pull request on a new branch.
        </li>
      </ol>
      <h2 id="sync">Know what sync replaces</h2>
      <p>
        Sync replaces the contents of the configured folder. Choosing the repository root replaces
        all files, including when you merge a pull request. If the folder has outside changes, Virta
        blocks the direct push and offers a pull request for review.
      </p>
      <p>
        Manual changes in the destination don’t flow back to the board. To push each time you create
        a named version, enable <strong>Auto-sync on named versions</strong>. Check{" "}
        <strong>Sync history</strong> for results.
      </p>
    </>
  );
}
type Guide = {
  title: string;
  description: string;
  path: string;
  icon: IconName;
  Content: () => React.JSX.Element;
};
export const guides: Guide[] = [
  {
    title: "Getting started",
    path: "/docs/",
    description: "Create a Virta project, draw a frame and edit your first live HTML and CSS page.",
    icon: "book",
    Content: GettingStarted,
  },
  {
    title: "Core concepts",
    path: "/docs/core-concepts/",
    description:
      "Learn how boards, frames, components, design tokens and snapshots fit together in a Virta project.",
    icon: "shapes",
    Content: Concepts,
  },
  {
    title: "Self-host with Docker",
    path: "/docs/self-host/",
    description:
      "Run Virta on your own machine with Docker Compose, configure Garage and set up OpenID Connect sign-in.",
    icon: "server",
    Content: SelfHost,
  },
  {
    title: "Connect an agent",
    path: "/docs/mcp/",
    description:
      "Connect to Virta’s MCP server with an API token or OAuth 2.1. Check permissions, scopes and available tools.",
    icon: "agent",
    Content: AgentGuide,
  },
  {
    title: "Export and Git",
    path: "/docs/export-and-git/",
    description:
      "Download a static site, Vite project or agent bundle, then sync your design to GitHub with a commit or pull request.",
    icon: "git",
    Content: ExportGuide,
  },
  {
    title: "Keyboard shortcuts",
    path: "/docs/shortcuts/",
    description:
      "Look up Virta editor shortcuts for Mac, Windows and Linux, from drawing a frame to saving a version.",
    icon: "keys",
    Content: Shortcuts,
  },
];
export function Docs({ guide }: { guide: Guide }) {
  const index = guides.indexOf(guide);
  const previous = guides[index - 1],
    next = guides[index + 1];
  return (
    <div className="wrap docs">
      <aside>
        <button aria-controls="guides" aria-expanded="false">
          <Icon name="book" />
          Documentation
          <Icon name="down" />
        </button>
        <nav id="guides" aria-label="Documentation">
          <strong>Documentation</strong>
          {guides.map((item) => (
            <a key={item.path} href={item.path} aria-current={item === guide ? "page" : undefined}>
              <Icon name={item.icon} size={18} />
              {item.title}
            </a>
          ))}
        </nav>
      </aside>
      <main id="main">
        <article>
          <h1>{guide.title}</h1>
          <p className="lead">{guide.description}</p>
          <guide.Content />
        </article>
        <nav aria-label="Guide pagination">
          {previous && (
            <a href={previous.path} rel="prev">
              <Icon name="back" />
              {previous.title}
            </a>
          )}
          {next && (
            <a href={next.path} rel="next">
              {next.title}
              <Icon name="arrow" />
            </a>
          )}
        </nav>
      </main>
    </div>
  );
}
