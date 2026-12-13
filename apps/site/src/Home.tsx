import { REPO_URL, SIGNUP_URL } from "./config";
import { Cursor, Demo } from "./Demo";
import { Features, TrailPhoto } from "./Features";
import { Icon } from "./Icon";
import { composeStart, Snippet } from "./Setup";

function Workshop() {
  return (
    <div className="workshop">
      <div className="timer">
        04:28 <Icon name="pause" />
      </div>
      <div className="sticky">
        Map the trail
        <div>
          <i />
          <i />
          <i />
        </div>
      </div>
      <div className="sticky">
        Save a hike
        <div>
          <i />
          <i />
        </div>
      </div>
      <div className="sketch">
        <span />
        <div />
        <b />
        <b />
      </div>
      <Cursor />
    </div>
  );
}
function System() {
  return (
    <div className="system">
      <div className="swatch-list">
        <strong>
          <Icon name="shapes" />
          Trail library
        </strong>
        <span>
          <i />
          Pine <code>#16453A</code>
        </span>
        <span>
          <i />
          Meadow <code>#D2EF92</code>
        </span>
        <span>
          <i />
          Snow <code>#F7F9F1</code>
        </span>
      </div>
      <div className="example">
        <strong>Seceda</strong>
        <span>
          Save trail <Icon name="plus" />
        </span>
      </div>
    </div>
  );
}
function Prototype() {
  return (
    <div className="prototype">
      <div className="preview-photo">
        <TrailPhoto />
        Seceda
        <span>
          Trail guide <Icon name="arrow" />
        </span>
      </div>
      <svg viewBox="0 0 64 54">
        <path
          d="M4 50H18Q30 50 30 38V16Q30 4 42 4H62L55 0M62 4L55 9"
          stroke="currentColor"
          fill="none"
          strokeWidth="2"
        />
        <circle cx="4" cy="50" r="4" fill="currentColor" />
      </svg>
      <div className="route-map">
        <span>Trail guide</span>
        <svg viewBox="0 0 130 150">
          <path
            d="M20 118C45 114 40 77 58 75S98 69 84 54 68 24 106 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeDasharray="5 3"
          />
          <circle cx="20" cy="118" r="5" />
          <circle cx="106" cy="18" r="5" />
        </svg>
      </div>
    </div>
  );
}
function Handoff() {
  return (
    <div className="handoff">
      <div>
        <Icon name="git" />
        Sync to GitHub
      </div>
      <code>design / trails</code>
      <div>Update the trail guide</div>
      <div>
        <Icon name="check" />
        Open a pull request
      </div>
    </div>
  );
}
const workflows = [
  {
    title: "Sketch together",
    body: "Run a workshop on the board. Draw a wireframe, collect ideas on sticky notes and start a timed vote to pick a direction.",
    Art: Workshop,
  },
  {
    title: "Design a system",
    body: "Turn a repeated element into a component. Share it through a library and use design tokens to change colors across pages.",
    Art: System,
  },
  {
    title: "Test a flow",
    body: "Connect a button to another frame. Record a snapshot of an open menu or a filled form, then try the prototype at different widths.",
    Art: Prototype,
  },
  {
    title: "Hand off the code",
    body: "Download a static site, a Vite project or a bundle for a coding agent. Send a named version to GitHub as a commit or a pull request.",
    Art: Handoff,
  },
];
function Workflows() {
  return (
    <section className="wrap workflows" id="features" data-reveal="">
      <h2>
        One canvas, from sketch to <em>source.</em>
      </h2>
      <div className="workflow-list">
        {workflows.map(({ title, body, Art }, index) => (
          <details key={title} name="workflow" open={index === 0}>
            <summary>
              {title}
              <Icon name="plus" />
            </summary>
            <p>{body}</p>
            <div className="art" aria-hidden="true">
              <Art />
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}

function Agents() {
  return (
    <section className="agents" data-theme-scope="dark">
      <div className="wrap" data-reveal="">
        <div>
          <h2>
            Design with your <em>agent.</em>
          </h2>
          <p>
            Ask an AI agent to turn a wireframe into HTML, then compare proposals on the board with
            your team.
          </p>
          <a href="/docs/mcp/">
            Connect an agent <Icon name="arrow" />
          </a>
        </div>
        <div className="agent-art art" aria-hidden="true">
          <div className="sketch">
            <span />
            <div />
            <b />
            <b />
          </div>
          <div className="preview-photo">
            <TrailPhoto />
            Seceda
            <span>
              Trail guide <Icon name="arrow" />
            </span>
          </div>
          <Cursor agent />
        </div>
      </div>
      <div className="agent-steps wrap">
        <h3>How agents work in Virta</h3>
        <ol>
          <li>
            <strong>Connect via MCP</strong>Use OAuth or an API token to choose what your agent can
            do.
          </li>
          <li>
            <strong>Keep control</strong>The same permissions, source locks and confirmation rules
            apply to people and agents.
          </li>
          <li>
            <strong>Watch edits live</strong>See your agent in the project alongside teammates as
            the frames update.
          </li>
        </ol>
      </div>
    </section>
  );
}

function OpenSource() {
  return (
    <section className="wrap hosting" data-reveal="">
      <div>
        <h2>
          Open source and <em>free.</em>
        </h2>
        <p>
          Self-host Virta with Docker Compose to keep your projects, assets and version history on
          your own infrastructure.
        </p>
        <div className="resources">
          <a href={REPO_URL}>
            <Icon name="github" />
            Repository
          </a>
          <a href="/docs/self-host/">
            Self-hosting guide <Icon name="arrow" />
          </a>
        </div>
      </div>
      <div className="quick-start">
        <h3>Run Virta locally</h3>
        <p>
          First, <a href="/docs/self-host/#environment">prepare your environment</a> and set the
          signing secret. Then run these commands from the repository root.
        </p>
        <Snippet>{composeStart}</Snippet>
      </div>
    </section>
  );
}

export function Home() {
  return (
    <main id="main">
      <div className="intro wrap">
        <h1>
          Design in real <em>HTML &amp; CSS</em>
        </h1>
        <p>
          Virta is a free, open source design tool. Create live web pages on one canvas with your
          team and AI agents.
        </p>
        <div className="actions">
          <a className="button primary" href={SIGNUP_URL}>
            Start designing <Icon name="arrow" size={19} />
          </a>
          <a className="button secondary" href={REPO_URL}>
            <Icon name="github" size={19} />
            View on GitHub
          </a>
        </div>
      </div>
      <Demo />
      <Workflows />
      <Features />
      <Agents />
      <OpenSource />
      <section className="start wrap" data-reveal="">
        <h2>
          Start with <em>Virta.</em>
        </h2>
        <div>
          <a href={SIGNUP_URL}>
            <Icon name="cloud" />
            Use Virta Cloud
            <Icon name="external" />
          </a>
          <a href="/docs/self-host/">
            <Icon name="server" />
            Self-host with Docker
            <Icon name="arrow" />
          </a>
          <a href="/docs/mcp/">
            <Icon name="agent" />
            Connect an agent
            <Icon name="arrow" />
          </a>
        </div>
      </section>
    </main>
  );
}
