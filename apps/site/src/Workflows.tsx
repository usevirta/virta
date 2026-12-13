import { Cursor } from "./Demo";
import { Example, TrailPhoto } from "./Examples";
import { Icon } from "./Icon";

const stages = [
  ["Discover", "Lead with the view from the pass.", "Show the nearest village.", "yellow", 1, 0],
  [
    "Compare",
    "Show walking time before distance.",
    "Add total ascent to every card.",
    "green",
    2,
    1,
  ],
  ["Choose", "Keep the day plan one tap away.", "Name the lunch stop.", "blue", 1, 0],
  ["Reserve", "Show remaining places by date.", "Ask for an email only.", "pink", 1, 0],
] as const;

const ideas = stages.flatMap(([, idea, detail, color, votes, extra], i) => [
  { title: idea, author: "Maya", color, votes },
  { title: detail, author: "Theo", color: i % 2 ? "violet" : "yellow", votes: extra },
]);
const total = ideas.reduce((sum, idea) => sum + idea.votes, 0);
const winner = ideas.reduce((best, idea) => (idea.votes > best.votes ? idea : best));

function Workshop() {
  return (
    <Example
      name="Workshop"
      description={`Trail planning workshop. 01 · The hiker’s journey. Discover to Compare to Choose to Reserve. ${ideas.map(({ author, title, votes }) => author + " — " + title + " (" + votes + ")").join(" ")} 02 · Photo direction and voting. Six votes from two participants. Timer paused at eight minutes.`}
    >
      <div className="workshop">
        <b className="section-title">
          <Icon name="section" />
          01 · The hiker’s journey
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
        <div className="journey">
          {stages.map(([title]) => (
            <span className="shape" key={title}>
              {title}
            </span>
          ))}
        </div>
        <svg
          className="connectors"
          viewBox="0 0 320 300"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.5"
        >
          <path d="M79 124h15m58.5 0h15m58.5 0h15" pathLength="1" />
          <path d="M91 121l3 3-3 3m73.5-6 3 3-3 3m73.5-6 3 3-3 3" />
          {[50, 123, 197, 270].map((x) => (
            <path
              key={x}
              transform={"translate(" + x + " 0)"}
              d="M0 104v10m-3-3 3 3 3-3M0 134v10m-3-3 3 3 3-3"
            />
          ))}
        </svg>
        <div className="photo-vote">
          <b className="section-title">
            <Icon name="section" />
            02 · Photo direction and voting
          </b>
          <TrailPhoto />
          <span>Which details help hikers decide?</span>
        </div>
        <div className="results panel">
          <div className="line">
            <strong>Results</strong>
            <span className="success">Ended</span>
          </div>
          <div className="totals">
            <span>Votes · {total}</span> Participants · 2
          </div>
          <div className="ranking">
            <i style={{ background: "var(--sticky-" + winner.color + ")" }} />
            {winner.title}
            <b>{winner.votes}</b>
          </div>
        </div>
        <b className="timer panel">
          <Icon name="timer" />
          08:00 <Icon name="pause" />
        </b>
        <Cursor />
      </div>
    </Example>
  );
}

function TrailScreen({ detail = false, present = false }: { detail?: boolean; present?: boolean }) {
  return (
    <div className={detail ? "trail-screen detail" : "trail-screen"}>
      <TrailPhoto />
      <strong aria-hidden={detail}>Dolomites</strong>
      <label aria-hidden={detail} className="guide-link" htmlFor="present-flow">
        Explore trails <Icon name="arrow" />
      </label>
      <div aria-hidden={!detail} className="trail-info">
        {!present && (
          <span>
            <Icon name="back" /> Back
          </span>
        )}
        <strong>Destinations</strong>
        <b>Fanes plateau</b>
        <small>6 hours · 14 km</small>
        {present ? (
          <button type="button" data-page="Trail detail" data-transition="slide-left">
            View trail <Icon name="arrow" />
          </button>
        ) : (
          <div>
            View trail <Icon name="arrow" />
          </div>
        )}
      </div>
    </div>
  );
}

const pages = [
  {
    name: "Trail detail",
    title: "Fanes plateau",
    tag: "Day hike",
    copy: "6 hours · 14 km · ↑ 780 m",
    extra: "€145 per person",
    next: "Booking",
    action: "Choose dates",
    transition: "slide-up",
  },
  {
    name: "Booking",
    title: "Plan your walk",
    tag: "Small groups",
    copy: "Pick a departure for the Fanes plateau. We’ll confirm the meeting point by email.",
    extra: "14 June · 3 spaces",
    next: "Trail detail",
    action: "Return to itinerary",
    transition: "slide-right",
  },
  {
    name: "Journal",
    title: "Before the valley wakes",
    tag: "Field notes / 07",
    copy: "The first sound at the hut is a spoon tapping the side of a coffee pot.",
    next: "About",
    action: "Meet the guides",
    transition: "dissolve",
  },
  {
    name: "About",
    title: "Our corner of the Alps",
    tag: "Based in Badia",
    copy: "We’re Lea and Nico. We started Alto with a single Sunday walk from our family’s kitchen in Badia.",
    next: "Destinations",
    action: "Walk with us",
    transition: "smart",
  },
];

function Prototype() {
  return (
    <Example
      name="Prototype"
      interactive
      choices={["Canvas", "Present"]}
      choiceIds={["flow-canvas", "present-flow"]}
      description="Discover the Dolomites starts on Home. Explore trails uses Smart animate to open Destinations. Book a day hike starts on Trail detail."
    >
      <div className="prototype">
        <div className="flow-map">
          <div className="flow-from">
            <span className="caption">
              <Icon name="frame" />
              Home
            </span>
            <TrailScreen />
            <label className="start-flag" htmlFor="present-flow">
              <Icon name="play" />
              Discover the Dolomites
            </label>
          </div>
          <div className="flow-to">
            <span className="caption">
              <Icon name="frame" />
              Destinations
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
          <b className="flow-tag">Smart animate · 420 ms</b>
        </div>
        <div className="viewer" data-theme-scope="dark">
          <div className="line">
            <button type="button" data-page="Destinations" aria-pressed="true">
              Discover the Dolomites
            </button>
            <button type="button" data-page="Trail detail" aria-pressed="false">
              Book a day hike
            </button>
            <label htmlFor="flow-canvas" aria-label="Return to canvas">
              <Icon name="close" />
            </label>
          </div>
          <div className="present-frame" aria-live="polite">
            <div data-screen="Destinations">
              <TrailScreen detail present />
            </div>
            {pages.map(({ name, title, tag, copy, extra, next, action, transition }) => (
              <div key={name} data-screen={name} hidden className="present-page">
                {name !== "Booking" && <TrailPhoto />}
                <small>{tag}</small>
                <strong>{title}</strong>
                <span>{copy}</span>
                {extra && <b>{extra}</b>}
                <button type="button" data-page={next} data-transition={transition}>
                  {action}
                  <Icon name="arrow" />
                </button>
              </div>
            ))}
          </div>
          <div className="present-nav">
            {["Destinations", "Journal", "About"].map((name) => (
              <button type="button" key={name} data-page={name} data-transition="dissolve">
                {name}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Example>
  );
}

function Presence() {
  return (
    <Example
      name="Collaboration"
      description="Following Maya on Home. Sam asks Theo, “Can we make this action easier to find on a phone?” Theo replies, “I’ll bring this to our next usability session.”"
    >
      <div className="presence">
        <div className="follow panel">
          <b>M</b>Following <strong>Maya</strong>
          <span>Stop</span>
        </div>
        <div className="shared-frame">
          <div className="caption">
            <Icon name="frame" /> Home{" "}
            <b>
              <Icon name="lock" />
              Editing · Maya
            </b>
          </div>
          <TrailPhoto />
          <strong>Dolomites</strong>
          <span>
            Explore trails <Icon name="arrow" />
          </span>
        </div>
        <Cursor name="Maya" />
        <Cursor />
        <Cursor agent />
        <div className="pin">
          <b>S</b>
        </div>
        <div className="thread panel">
          <div className="line">
            <b>Home</b> Element <Icon name="check" />
            <Icon name="close" />
          </div>
          <b>Sam</b>@Theo Can we make this action easier to find on a phone?
          <b>Theo</b>I’ll bring this to our next usability session.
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
            <Icon name="frame" /> Home
          </span>
          <TrailPhoto />
          <label>
            <input id="select-title" type="radio" name="element" defaultChecked />
            Dolomites
          </label>
          <label>
            <input id="select-action" type="radio" name="element" />
            Explore trails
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
            <span>&lt;section&gt;</span>
            <label htmlFor="select-title">
              {"  "}&lt;h1&gt;<b>Dolomites</b>&lt;/h1&gt;
            </label>
            <label htmlFor="select-action">
              {"  "}&lt;alto-button{"\n    "}kind=&quot;light&quot;{"\n    "}
              size=&quot;large&quot;&gt;{"\n    "}
              <b>Explore trails</b>
              {"\n  "}&lt;/alto-button&gt;
            </label>
            <span>&lt;/section&gt;</span>
          </code>
          <code className="css-lines">
            <span>
              .home h1 {"{"}
              {"\n  "}
              <b>margin:</b> 0 0 36px;{"\n"}
              {"}"}
            </span>
            <span>
              :host([kind=light]){"\n"}.action {"{"}
              {"\n  "}
              <b>color:</b> #152c38;{"\n  "}
              <b>background:</b> white;{"\n"}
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
    body: "Map the hiker’s journey on the Trail planning workshop board. Maya and Theo each have three votes. Walking time wins with two.",
    Art: Workshop,
  },
  {
    title: "Test a flow",
    body: "Choose Present to follow “Discover the Dolomites” from Home to Destinations. Open the trail or start “Book a day hike” to choose dates.",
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
            <Icon name="section" /> 03 · From trail to date
          </b>
          <div className="sketch">
            <b>Pick a walk</b>
            <span>{"{{trail}}"}</span>
            <span>Plateau view</span>
            <span>{"{{duration}} · {{price}}"}</span>
            <span>See dates</span>
          </div>
          <div className="sketch">
            <b>Pick a date</b>
            <span>Choose a date</span>
            <span>{"{{date}} · {{places}} left"}</span>
            <span>Contact email</span>
            <span>Change walk</span>
          </div>
          <div className="readout panel">
            <b>What the agent reads</b>
            <span>2 screens</span>
            <span>2 sketches</span>
            <span>8 blocks</span>
            <span>2 links</span>
            <span>5 placeholders</span>
          </div>
        </div>
        <div className="compare-title">
          <Icon name="agent" />
          Compare proposals
        </div>
        <div className="compare">
          {["A", "B"].map((letter) => {
            const adopted = letter === "A";
            const label = adopted ? "Adopted" : "Adopt";
            return (
              <div className="proposal panel" key={letter}>
                <div className="line">
                  Proposal {letter}
                  <button
                    type="button"
                    aria-pressed={adopted}
                    aria-label={label + " proposal " + letter}
                  >
                    <Icon name="check" />
                    <span>{label}</span>
                  </button>
                </div>
                <div className="proposal-frame">
                  <small>Alto / Option {letter}</small>
                  <strong>Fanes plateau</strong>
                  <TrailPhoto />
                  <b>6 hours · €145</b>
                  <span>See dates</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
