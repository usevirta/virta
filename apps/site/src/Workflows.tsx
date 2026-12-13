import { Cursor } from "./Demo";
import { Example, TrailPhoto } from "./Examples";
import { Icon } from "./Icon";

const ideas = [
  { title: "Trail guide", author: "Maya", color: "yellow", votes: 4 },
  { title: "Save a hike", author: "Noa", color: "pink", votes: 3 },
  { title: "Share a route", author: "Mira", color: "green", votes: 2 },
];

function Workshop() {
  return (
    <Example
      name="Workshop"
      description="Three signed sticky notes in the Trail ideas section. Trail guide wins the vote and leads to a two-step flow from Trails to Guide."
    >
      <div className="workshop">
        <b className="section-title">
          <Icon name="section" />
          Trail ideas
        </b>
        <div className="board-tools panel">
          <Icon name="box" />
          <Icon name="text" />
          <Icon name="sticky" />
          <Icon name="connector" />
          <Icon name="pen" />
          <Icon name="image" />
        </div>
        <div className="notes">
          {ideas.map(({ title, author, color, votes }) => (
            <div
              className="sticky"
              key={title}
              style={{ background: "var(--sticky-" + color + ")" }}
            >
              <strong>{title}</strong>
              <span>{author}</span>
              <div>
                {Array.from({ length: votes }, (_, i) => (
                  <i key={i} style={{ animationDelay: 1.15 + i * 0.12 + "s" }} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <svg
          className="connectors"
          viewBox="0 0 320 300"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.8"
        >
          <path d="M66 128C66 154 106 133 106 163" pathLength="1" />
          <path d="m101 157 5 6 5-6" />
          <path d="M106 198C106 222 33 193 33 223m-5-6 5 6 5-6" />
        </svg>
        <span className="shape trails-shape">Trails</span>
        <span className="shape guide-shape">Guide</span>
        <div className="results panel">
          <div className="line">
            <strong>Results</strong>
            <span className="success">Ended</span>
          </div>
          <div className="totals">
            <span>Votes · 9</span> Participants · 3
          </div>
          {ideas.map(({ title, color, votes }, i) => (
            <div className="ranking" key={title}>
              <b>{i + 1}</b>
              <i style={{ background: "var(--sticky-" + color + ")" }} />
              {title}
              <span>
                <i style={{ width: votes * 25 + "%" }} />
              </span>
              <b>{votes}</b>
            </div>
          ))}
        </div>
        <b className="timer panel">
          <Icon name="timer" />
          04:28
        </b>
        <Cursor />
      </div>
    </Example>
  );
}

function TrailScreen({ detail = false }: { detail?: boolean }) {
  return (
    <div className={detail ? "trail-screen detail" : "trail-screen"}>
      <TrailPhoto />
      <strong>Seceda</strong>
      <label className="guide-link" htmlFor="present-flow">
        Trail guide <Icon name="arrow" />
      </label>
      <div className="trail-info">
        <span>
          <Icon name="back" /> Trails
        </span>
        <b>Dolomites</b>
        <span>Italy</span>
        <div>
          Save trail <Icon name="plus" />
        </div>
      </div>
    </div>
  );
}

function Prototype() {
  return (
    <Example
      name="Prototype"
      choices={["Canvas", "Present"]}
      choiceIds={["flow-canvas", "present-flow"]}
      description="The Trail guide hotspot opens Guide. Present plays the flow, moving the Seceda photo and title into the guide."
    >
      <div className="prototype">
        <div className="flow-map">
          <div className="flow-from">
            <span className="caption">
              <Icon name="frame" />
              Trails
            </span>
            <TrailScreen />
            <label className="start-flag" htmlFor="present-flow">
              <Icon name="play" />
              Trail flow
            </label>
          </div>
          <div className="flow-to">
            <span className="caption">
              <Icon name="frame" />
              Guide
            </span>
            <TrailScreen detail />
          </div>
          <svg
            viewBox="0 0 320 240"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M113 178C166 178 140 129 192 129m-7-5 7 5-7 5M202 81C163 81 173 101 128 101m7-5-7 5 7 5" />
            <g fill="currentColor" stroke="var(--raised)" strokeWidth="1.5">
              <circle cx="113" cy="178" r="4" />
              <circle cx="202" cy="81" r="4" />
            </g>
          </svg>
          <b className="flow-tag">click · Smart animate</b>
        </div>
        <div className="viewer" data-theme-scope="dark">
          <div className="line">
            Alto <span>Trail flow</span>
            <label htmlFor="flow-canvas">
              <Icon name="close" />
            </label>
          </div>
          <TrailScreen detail />
        </div>
      </div>
    </Example>
  );
}

function Presence() {
  return (
    <Example
      name="Collaboration"
      description="Following Maya as she edits the locked Trails frame. Mira and an MCP agent are on the canvas. Thread #7 is pinned to the page."
    >
      <div className="presence">
        <div className="follow panel">
          <b>M</b>Following <strong>Maya</strong>
          <span>Stop</span>
        </div>
        <div className="shared-frame">
          <div className="caption">
            <Icon name="frame" /> Trails{" "}
            <b>
              <Icon name="lock" />
              Editing · Maya
            </b>
          </div>
          <TrailPhoto />
          <strong>Seceda</strong>
          <span>
            Trail guide <Icon name="arrow" />
          </span>
        </div>
        <Cursor name="Maya" />
        <Cursor />
        <Cursor agent />
        <div className="pin">
          <b>M</b>
        </div>
        <div className="thread panel">
          <div className="line">
            <b>#7</b> Element <Icon name="check" />
            <Icon name="close" />
          </div>
          <b>Mira</b>Can we show the region here?
          <b>Maya</b>I’ll put it under the title.
          <div>Reply… Use @ to mention</div>
        </div>
      </div>
    </Example>
  );
}

function Source() {
  return (
    <div className="art example inspect-source">
      <div className="study">
        <div className="source-frame" role="radiogroup" aria-label="Select an element">
          <span className="caption">
            <Icon name="frame" /> Trails
          </span>
          <TrailPhoto />
          <label>
            <input id="select-title" type="radio" name="element" defaultChecked />
            Seceda
          </label>
          <label>
            <input id="select-action" type="radio" name="element" />
            Trail guide
          </label>
        </div>
        <div className="editor panel">
          <div className="choices" role="radiogroup" aria-label="Page source">
            <label>
              <input type="radio" name="language" defaultChecked />
              HTML
            </label>
            <label>
              <input type="radio" name="language" />
              CSS
            </label>
          </div>
          <code className="html-lines">
            <span>&lt;main&gt;</span>
            <label htmlFor="select-title">
              {"  "}&lt;h1&gt;<b>Seceda</b>&lt;/h1&gt;
            </label>
            <label htmlFor="select-action">
              {"  "}&lt;button&gt;{"\n    "}
              <b>Trail guide</b>
              {"\n  "}&lt;/button&gt;
            </label>
            <span>&lt;/main&gt;</span>
          </code>
          <code className="css-lines">
            <span>
              h1 {"{"}
              {"\n  "}
              <b>color:</b> #fff;{"\n"}
              {"}"}
            </span>
            <span>
              button {"{"}
              {"\n  "}
              <b>color:</b> #16453a;{"\n  "}
              <b>background:</b> #f7f9f1;{"\n"}
              {"}"}
            </span>
          </code>
        </div>
      </div>
    </div>
  );
}

const workflows = [
  {
    title: "Sketch together",
    body: "Set a timer and vote on sticky notes. When the results are in, connect shapes to map out the winning idea.",
    Art: Workshop,
  },
  {
    title: "Test a flow",
    body: "Set a starting point and link a hotspot to another frame. Choose Present to see Smart animate carry the photo and title into the trail guide.",
    Art: Prototype,
  },
  {
    title: "Review on the canvas",
    body: "Follow a teammate’s view or pin a comment to an element. A lock shows who’s editing the page source.",
    Art: Presence,
  },
  {
    title: "Edit the source",
    body: "Select the heading or button to find its line in the HTML. Pick a tag to find it on the canvas. Switch to CSS to see the styles.",
    Art: Source,
  },
];

export function Workflows() {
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
            <Art />
          </details>
        ))}
      </div>
    </section>
  );
}

export function Proposals() {
  return (
    <div className="art proposals">
      <div className="study">
        <div className="wire-section">
          <b className="section-title">
            <Icon name="section" /> Trails · Wireframe
          </b>
          <div className="sketch">
            <svg viewBox="0 0 64 36" stroke="currentColor">
              <path d="M0 0 64 36M64 0 0 36" />
            </svg>
            <b>Seceda</b>
            <span>Trail guide</span>
          </div>
          <div className="readout panel">
            <b>What the agent reads</b>
            <span>1 screen</span>
            <span>1 sketch</span>
            <span>3 blocks</span>
            <span>0 links</span>
            <span>0 placeholders</span>
          </div>
        </div>
        <div className="compare-title">
          <Icon name="agent" />
          Compare proposals
        </div>
        <div className="compare">
          {["A", "B"].map((letter) => (
            <div className="proposal panel" key={letter}>
              <div className="line">
                Proposal {letter}
                <button type="button" aria-pressed="false" aria-label={"Adopt proposal " + letter}>
                  <Icon name="check" />
                  <span>Adopt</span>
                </button>
              </div>
              <div className="proposal-frame">
                <TrailPhoto />
                <strong>Seceda</strong>
                <span>
                  Trail guide <Icon name="arrow" />
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
