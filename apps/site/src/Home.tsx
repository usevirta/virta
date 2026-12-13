import { REPO_URL, SIGNUP_URL } from "./config";
import { Demo } from "./Demo";
import { altoPalette } from "./Examples";
import { Features } from "./Features";
import { Icon } from "./Icon";
import { composeStart, Snippet } from "./Setup";
import { Proposals, Workflows } from "./Workflows";

function Agents() {
  return (
    <section className="agents" data-theme-scope="dark">
      <div className="wrap" data-reveal="">
        <div>
          <h2>
            Design with your <em>agent.</em>
          </h2>
          <p>
            Sketch “Pick a walk” and “Pick a date” in blocks. Your agent reads the wireframe over
            MCP and returns HTML. Compare the photo-led proposal with the compact itinerary, then
            adopt your pick.
          </p>
          <div className="workshop-thread">
            <div>
              <Icon name="comment" /> Trail planning workshop
            </div>
            <p>
              <b>Maya</b> @Theo Should the trail card show the walking time before the distance?
            </p>
            <p>
              <b>
                Theo <Icon name="agent" size={16} /> Agent
              </b>{" "}
              Walking time won the vote. Both options now show six hours before the date picker.
            </p>
          </div>
          <a href="/docs/mcp/">
            Connect an agent <Icon name="arrow" />
          </a>
        </div>
        <Proposals />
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
    <main id="main" style={altoPalette}>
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
