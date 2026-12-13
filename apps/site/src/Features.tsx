import { Cursor } from "./Demo";
import { Icon } from "./Icon";

export function TrailPhoto() {
  return (
    <img
      className="trail-photo"
      alt=""
      src="/dolomites.webp"
      width={1774}
      height={887}
      loading="lazy"
      decoding="async"
    />
  );
}

function Instances() {
  return (
    <div className="instances">
      <code>&lt;alto-button&gt;</code>
      <svg viewBox="0 0 180 38" fill="none" stroke="currentColor">
        <path d="M90 0V12Q90 19 82 19H9Q1 19 1 27V38M90 12Q90 19 98 19H171Q179 19 179 27V38" />
      </svg>
      <div>
        <span>
          Save trail <Icon name="plus" />
        </span>
        <span>
          View map <Icon name="arrow" />
        </span>
      </div>
    </div>
  );
}

function Modes() {
  return (
    <div className="altitude">
      <div>
        <strong>Seceda</strong>
        <Icon name="sun" />
        <Icon name="moon" />
      </div>
      <svg viewBox="0 0 260 65" preserveAspectRatio="none">
        <path
          d="M0 56 13 48 20 49 37 31 45 38 55 27 68 39 85 22 91 23 114 4 120 14 128 11 151 40 158 34 174 51 203 18 215 27 221 24 239 46 246 43 260 54V65H0Z"
          fill="currentColor"
        />
        <path
          d="M0 44 31 54 44 47 71 59 107 30 128 41 143 37 160 54 184 38 218 55 240 52 260 39V65H0Z"
          fill="var(--pine)"
        />
      </svg>
    </div>
  );
}

function Flow() {
  return (
    <div className="flow-preview">
      <div>
        <TrailPhoto />
        <strong>Alto</strong>
        <span>
          Trails <Icon name="arrow" />
        </span>
      </div>
      <svg viewBox="0 0 80 50" fill="none" stroke="currentColor" strokeWidth="2.5">
        <path d="M4 45H32Q40 45 40 37V14Q40 6 48 6H78l-6-5m6 5-6 5" />
        <circle cx="4" cy="45" r="3" fill="currentColor" />
      </svg>
      <div>
        <strong>Trails</strong>
        <span>Tre Cime</span>
        <span>Seceda</span>
      </div>
    </div>
  );
}

function Presence() {
  return (
    <div className="presence">
      <div className="pin">
        <Icon name="comment" />
        <Icon name="check" />
      </div>
      <div className="thread">
        <strong>Mira</strong>
        Can we show the elevation here?
      </div>
      <Cursor />
    </div>
  );
}

function Snapshot() {
  return (
    <div className="snapshot">
      <TrailPhoto />
      <div>
        Alto <Icon name="menu" />
        <Icon name="close" />
      </div>
      <div>
        Destinations <br /> Journal <br /> About
      </div>
    </div>
  );
}

function Git() {
  return (
    <div className="branches">
      <svg viewBox="0 0 200 68" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M8 54H192" />
        <circle cx="8" cy="54" r="5" />
        <circle cx="76" cy="54" r="5" />
        <g>
          <path d="M76 54C110 54 92 14 122 14H192" />
          <circle cx="192" cy="14" r="6" />
        </g>
        <circle cx="192" cy="54" r="6" />
      </svg>
      <div>
        <code>trails</code>
        <code>main</code>
      </div>
    </div>
  );
}

const features = [
  {
    title: "Components",
    body: "Define variants in a library. Each instance can fill the same slots with its own label and icon.",
    choices: ["Solid", "Outline"],
    Art: Instances,
  },
  {
    title: "Tokens and modes",
    body: "Give a color token a value for each mode. Switch a frame from light to dark and its CSS variables update.",
    choices: ["Light", "Dark"],
    Art: Modes,
  },
  {
    title: "Prototypes and flows",
    body: "Connect a button to another frame. Choose a starting point and play through the flow to test the route.",
    choices: ["Start", "Destination"],
    Art: Flow,
  },
  {
    title: "Live collaboration",
    body: "See who’s on the board, follow a teammate’s view and pin comments to elements. A lock keeps two editors from overwriting the same source.",
    choices: ["Comment", "Resolved"],
    Art: Presence,
  },
  {
    title: "Versions and visual snapshots",
    body: "Save a named version to preview or restore later. Record actions in a snapshot to replay a page state, like an open menu.",
    choices: ["Default", "Menu open"],
    Art: Snapshot,
  },
  {
    title: "Export and Git sync",
    body: "Download a static site, Vite project or agent bundle. Sync a version to GitHub with a direct commit or a pull request.",
    choices: ["Commit", "Pull request"],
    Art: Git,
  },
];

export function Features() {
  return (
    <section className="wrap features" aria-labelledby="overview-title">
      <h2 id="overview-title">
        A closer look at <em>the tools.</em>
      </h2>
      <div className="examples">
        {features.map(({ title, body, choices, Art }, index) => (
          <article key={title} data-reveal="">
            <div className="vignette art">
              <div className="sample" aria-hidden="true">
                <Art />
              </div>
              <div className="choices" role="radiogroup" aria-label={title + " example"}>
                {choices.map((choice, i) => (
                  <label key={choice}>
                    <input
                      type="radio"
                      name={`example-${index}`}
                      value={choice}
                      defaultChecked={i === 0}
                    />
                    {choice}
                  </label>
                ))}
              </div>
            </div>
            <h3>{title}</h3>
            <p>{body}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
