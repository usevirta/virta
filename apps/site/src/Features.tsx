import { colors, Example, TrailPhoto } from "./Examples";
import { Icon } from "./Icon";

const library = [
  ["alto-button", "default"],
  ["alto-card", "heading · default · action"],
  ["alto-nav", "brand · default · menu"],
  ["alto-tag", "default"],
  ["alto-input", "None"],
] as const;

function Instances() {
  return (
    <div className="instances">
      <div className="master panel">
        <div className="line">
          <Icon name="component" />
          Alto Outdoors
          <b>Slots</b>
        </div>
        {library.map(([tag, slots]) => (
          <div key={tag}>
            <code>&lt;{tag}&gt;</code>
            <span>{slots}</span>
          </div>
        ))}
        <div className="axes">
          <b>alto-button</b>
          <span>kind</span> solid · light
          <span>size</span> large · small
        </div>
      </div>
      <svg viewBox="0 0 320 40" fill="none" stroke="var(--accent)" strokeDasharray="3 2">
        <path d="M160 0V6Q160 13 153 13H112Q102 13 102 23V40M160 6Q160 13 167 13H256Q266 13 266 23V40" />
      </svg>
      <div className="copies">
        {[
          ["Destinations", "View trail"],
          ["Trail detail", "Choose dates"],
        ].map(([name, action]) => (
          <div key={name}>
            <span className="caption">
              <Icon name="frame" />
              {name}
            </span>
            <strong>Fanes plateau</strong>
            <span className="instance-button">
              {action}
              <Icon name="arrow" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Modes() {
  return (
    <div className="modes">
      <div className="collection panel">
        <div>
          <b>Alto</b>
          <b>Dark</b>
          <b>Light</b>
        </div>
        {colors.map(([name, light, dark]) => (
          <div key={name}>
            <span>{name}</span>
            {[dark, light].map((value) => (
              <code key={value}>
                <i style={{ background: value }} />
                {value}
              </code>
            ))}
          </div>
        ))}
      </div>
      <div className="journal">
        <div>
          <span>Field notes / 07</span>
          <strong>Before the valley wakes</strong>
        </div>
        <TrailPhoto />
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
          Approved for release<small>Maya</small>
        </div>
        <div>
          Photo-led booking adopted<small>Theo</small>
        </div>
        <div>
          Trail workshop<small>Theo</small>
        </div>
      </div>
      <div className="snapshot">
        <span className="caption">
          <Icon name="frame" />
          Home / Mobile
        </span>
        <div>
          <TrailPhoto />
          <b>
            Alto <Icon name="menu" />
          </b>
          <strong>Dolomites</strong>
          <span>
            Home
            <br />
            Destinations
            <br />
            Journal
            <br />
            About
          </span>
        </div>
      </div>
      <div className="snapshot itinerary">
        <span className="caption">
          <Icon name="frame" />
          Trail detail / Mobile
        </span>
        <div>
          <small>Day hike</small>
          <strong>Fanes plateau</strong>
          <b>6 hours · 14 km · ↑ 780 m</b>
          <b>
            <Icon name="down" /> Day itinerary
          </b>
          Meet at the trailhead at 08:00. Cross the plateau for a bowl of dumplings at noon, then
          follow the stream down to the valley.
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
      <div className="download">
        <div className="line">
          <Icon name="frame" />
          Trail detail <code>Summer</code>
        </div>
        <div className="line">
          <Icon name="connector" />
          Static links <Icon name="check" />
        </div>
        <div className="sync">
          <b>Export history</b>
          <div className="line">
            Approved for release{" "}
            <span className="success">
              <Icon name="check" />
              Ready
            </span>
          </div>
        </div>
      </div>
      <div className="commit">
        <div className="line">
          <Icon name="github" />
          org/site <code>main</code>
        </div>
        <div className="line">
          Path prefix <code>alto</code>
        </div>
        <div className="sync">
          <b>Sync history</b>
          <div className="line">
            <Icon name="git" />
            Approved for release{" "}
            <span className="success">
              <Icon name="check" />
              Pushed
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

const features = [
  {
    title: "Components",
    body: "Switch between the solid and light buttons in Alto Outdoors. Each page keeps its own text and arrow in the default slot.",
    description:
      "Alto Outdoors includes alto-button, alto-card, alto-nav, alto-tag and alto-input. Buttons have kind and size variants. Destinations uses View trail and Trail detail uses Choose dates.",
    choices: ["Solid", "Light"],
    Art: Instances,
  },
  {
    title: "Tokens and modes",
    body: "The Journal frame opens in Dark. Switch to Light to see how Alto’s colors change while the body text stays in Instrument Sans.",
    description:
      "The Alto collection gives ink, paper, surface, pine and shade a value for each mode. The Journal headline reads Before the valley wakes.",
    choices: ["Dark", "Light"],
    Art: Modes,
  },
  {
    title: "Versions and visual snapshots",
    body: "Revisit a named version or open a recorded state. See the menu on Home or read the expanded day itinerary on Trail detail.",
    description:
      "Maya saved Approved for release. Theo saved Photo-led booking adopted and Trail workshop. The mobile snapshots show Home with its menu open and Trail detail with its itinerary expanded.",
    choices: ["Menu open", "Itinerary expanded"],
    Art: Snapshot,
  },
  {
    title: "Export and Git sync",
    body: "Download “Approved for release” as a static site with the Summer dataset, or sync that version to the alto folder on main.",
    description:
      "The static export has links enabled and uses Summer for Trail detail. Git sync shows Approved for release pushed to org/site on main under alto.",
    choices: ["Download", "Commit"],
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
