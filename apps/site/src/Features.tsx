import { Example, TrailPhoto } from "./Examples";
import { Icon } from "./Icon";

function Instances() {
  return (
    <div className="instances">
      <div className="master panel">
        <div className="line">
          <Icon name="component" />
          <code>&lt;alto-button&gt;</code>
        </div>
        <div>
          <b>Variant axes</b>
          <span>variant</span> Solid · Outline
        </div>
        <div>
          <span>size</span> sm · md · lg
        </div>
        <div>
          <b>Slots</b>
          <code>label</code>
          <code>icon</code>
        </div>
      </div>
      <svg viewBox="0 0 320 40" fill="none" stroke="var(--accent)" strokeDasharray="3 2">
        <path d="M160 0V6Q160 13 153 13H112Q102 13 102 23V40M160 6Q160 13 167 13H256Q266 13 266 23V40" />
      </svg>
      <div className="copies">
        {["Trails", "Guide"].map((name, i) => (
          <div key={name}>
            <span className="caption">
              <Icon name="frame" />
              {name}
            </span>
            <strong>{i ? "Seceda" : "Dolomites"}</strong>
            <span className="instance-button">
              {i ? "Save trail" : "View trail"}
              <Icon name={i ? "plus" : "arrow"} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const tokens = [
  ["Surface", "#F7F9F1", "#0C2B2A"],
  ["Text", "#16453A", "#F7F9F1"],
  ["Ridge", "#D2EF92", "#327365"],
] as const;

function Modes() {
  return (
    <div className="modes">
      <div className="collection panel">
        <div>
          <b>Trail colors</b>
          <b>Light</b>
          <b>Dark</b>
        </div>
        {tokens.map(([name, light, dark]) => (
          <div key={name}>
            <span>{name}</span>
            {[light, dark].map((value) => (
              <code key={value}>
                <i style={{ background: value }} />
                {value}
              </code>
            ))}
          </div>
        ))}
      </div>
      <div className="altitude">
        <strong>Seceda</strong>
        <Icon name="sun" />
        <Icon name="moon" />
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
    </div>
  );
}

function Snapshot() {
  return (
    <div className="history">
      <div className="timeline panel">
        <b>Version history</b>
        <div>Current version</div>
        <div>
          Trail guide<small>Maya</small>
        </div>
        <div>
          Mobile menu<small>Mira</small>
        </div>
        <div>
          First sketch<small>Noa</small>
        </div>
      </div>
      <div className="snapshot">
        <span className="caption">
          <Icon name="frame" />
          Home
        </span>
        <div>
          <TrailPhoto />
          <b>
            Alto <Icon name="menu" />
            <Icon name="close" />
          </b>
          <strong>Dolomites</strong>
          <span>
            Destinations
            <br /> Journal
            <br />
            About
          </span>
        </div>
      </div>
    </div>
  );
}

function Git() {
  return (
    <div className="handoff panel">
      <b>Export</b>
      <div className="profiles">
        <div>
          <Icon name="globe" />
          Static
        </div>
        <div>
          <Icon name="code" />
          Vite
        </div>
        <div>
          <Icon name="spark" />
          Agent
        </div>
      </div>
      <div className="line">
        <Icon name="github" />
        alto / trails <code>main</code>
      </div>
      <div className="sync">
        <b>Sync history</b>
        <div className="line">
          <Icon name="git" />
          Trail guide
          <span className="success">
            <Icon name="check" />
            Pushed
          </span>
          <span className="pr">
            PR #12 <Icon name="external" />
          </span>
        </div>
      </div>
    </div>
  );
}

const features = [
  {
    title: "Components",
    body: "Define a button in the project library. Switch its variant on both frames and see how each instance overrides the label and icon slots.",
    description:
      "The alto-button component has variant and size axes. Trails uses View trail with an arrow. Guide uses Save trail with a plus.",
    choices: ["Solid", "Outline"],
    Art: Instances,
  },
  {
    title: "Tokens and modes",
    body: "Set a light and dark value for each color in a collection. Switch the frame’s mode to see its CSS variables update.",
    description:
      "The Trail colors table gives Surface, Text and Ridge a value for each mode. The landscape below uses all three.",
    choices: ["Light", "Dark"],
    Art: Modes,
  },
  {
    title: "Versions and visual snapshots",
    body: "Save named versions to revisit a project. Record a snapshot to show the same page in a different state, like a menu left open.",
    description:
      "The timeline lists Trail guide, Mobile menu and First sketch. The Home snapshot opens the navigation over the photo.",
    choices: ["Default", "Menu open"],
    Art: Snapshot,
  },
  {
    title: "Export and Git sync",
    body: "Download a static site, a Vite project or a bundle for a coding agent. Sync a named version to GitHub with a commit or a pull request.",
    description:
      "Vite is selected alongside Static and Agent. Sync history shows the Trail guide version pushed to main or opened as PR #12.",
    choices: ["Commit", "Pull request"],
    Art: Git,
  },
] as const;

export function Features() {
  return (
    <section className="wrap features" aria-labelledby="overview-title">
      <h2 id="overview-title">
        A closer look at <em>the tools.</em>
      </h2>
      <div className="examples">
        {features.map(({ title, body, choices, description, Art }) => (
          <article key={title} data-reveal="">
            <Example name={title} description={description} choices={choices}>
              <Art />
            </Example>
            <h3>{title}</h3>
            <p>{body}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
