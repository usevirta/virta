import { Icon } from "./Icon";

export function Cursor({ agent = false, name = "Theo" }: { agent?: boolean; name?: string }) {
  return (
    <span className={agent ? "cursor machine" : "cursor designer"}>
      <svg viewBox="0 0 24 26" width="24" height="26" aria-hidden="true">
        <path
          d="M2 2 22 15 12 16 7 24Z"
          stroke="white"
          fill="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
      </svg>
      <span>
        {agent ? (
          <>
            <Icon name="agent" size={16} />
            Agent · MCP
          </>
        ) : (
          name
        )}
      </span>
    </span>
  );
}

function MountainMark() {
  return (
    <svg viewBox="0 0 42 28" width="42" height="28">
      <path d="M1 26 15 2l3 5L7 26Zm10 0L25 2l15 24H22l3-5h6l-6-10-9 15Z" fill="currentColor" />
    </svg>
  );
}

function Frame({ mobile = false }: { mobile?: boolean }) {
  return (
    <div className={mobile ? "frame phone" : "frame desktop"}>
      <span className="frame-label">
        <Icon name="frame" />
        {!mobile && "Alto · Website / "}Home / {mobile ? "Mobile" : "Desktop"}
      </span>
      <div className="landscape">
        <div className="travel-nav">
          <b>
            <MountainMark />
            Alto
          </b>
          {!mobile && <span>Destinations Journal About</span>}
          <Icon name="menu" />
        </div>
        <div className="travel-hero">
          <div className="travel-title">
            Dolomites
            {!mobile && (
              <span className="selection">
                <i />
                <i />
                <i />
                <i />
              </span>
            )}
          </div>
          <span className="travel-action">
            Explore trails <Icon name="arrow" />
          </span>
        </div>
        <div className="travel-footer">
          <span>Italy</span>
          <span>46°25′ N 11°51′ E</span>
        </div>
      </div>
    </div>
  );
}

function CodeWindow() {
  return (
    <div className="code-window">
      <div className="file">
        <Icon name="code" /> home.html<span>···</span>
      </div>
      <div className="source">
        <div>
          <b>&lt;section&gt;</b>
        </div>
        <div>
          {"  "}
          <b>&lt;h1&gt;</b>Dolomites<b>&lt;/h1&gt;</b>
        </div>
        <div>
          {"  "}
          <b>&lt;alto-button</b> <em>kind</em>=<i>&quot;light&quot;</i>
        </div>
        <div>
          {"    "}
          <em>href</em>=<i>&quot;destinations.html&quot;</i>
          <b>&gt;</b>
        </div>
        <div>
          {"    "}
          <span className="html-typing">Explore trails</span>
        </div>
        <div>
          {"  "}
          <b>&lt;/alto-button&gt;</b>
        </div>
        <div>
          <b>&lt;/section&gt;</b>
        </div>
        <div>
          <b>.home h1</b>
          {" {"}
        </div>
        <div>
          {"  "}
          <em>margin</em>: <i>0 0 36px</i>;
        </div>
        <div>
          <span className="typing">
            {"  "}
            <em>letter-spacing</em>: <i>-.05em</i>;
          </span>
        </div>
        <div>{"}"}</div>
      </div>
    </div>
  );
}

function Destinations() {
  return (
    <div className="frame trails">
      <span className="frame-label">
        <Icon name="frame" />
        Destinations / Desktop
      </span>
      <div className="trails-photo" />
      <div>
        <small>South Tyrol / 01</small>
        <strong>Destinations</strong>
        <div>
          From the larch woods of San Cassiano to the open pastures of Fanes. Join a local guide for
          a day above the valley.
        </div>
        <div className="trail-card">
          <b>Fanes plateau</b>
          <div>6 hours · 14 km · Lunch at the hut</div>
          <span>
            View trail <Icon name="arrow" />
          </span>
        </div>
      </div>
    </div>
  );
}

function FrameSource() {
  return (
    <div className="inspect">
      <div aria-hidden="true" className="still">
        <Destinations />
      </div>
      <div className="trail-source">
        <div className="file">
          <Icon name="code" /> destinations.html
        </div>
        <div className="source">
          <div>
            <b>&lt;h1&gt;</b>Destinations<b>&lt;/h1&gt;</b>
          </div>
          <div>
            <b>&lt;alto-card&gt;</b>
          </div>
          <div>
            {"  "}
            <b>&lt;h2</b> <em>slot</em>=<i>&quot;heading&quot;</i>
            <b>&gt;</b>
          </div>
          <div>{"    "}Fanes plateau</div>
          <div>
            {"  "}
            <b>&lt;/h2&gt;</b>
          </div>
          <div>
            {"  "}
            <b>&lt;p&gt;</b>6 hours · 14 km · Lunch at the hut<b>&lt;/p&gt;</b>
          </div>
          <div>
            {"  "}
            <b>&lt;div</b> <em>slot</em>=<i>&quot;action&quot;</i>
            <b>&gt;</b>
          </div>
          <div>
            {"    "}
            <b>&lt;alto-button</b> <em>kind</em>=<i>&quot;solid&quot;</i> <em>size</em>=
            <i>&quot;small&quot;</i>
          </div>
          <div>
            {"      "}
            <em>href</em>=<i>&quot;trail-detail.html&quot;</i>
            <b>&gt;</b>
          </div>
          <div>{"      "}View trail</div>
          <div>
            {"    "}
            <b>&lt;/alto-button&gt;</b>
          </div>
          <div>
            {"  "}
            <b>&lt;/div&gt;</b>
          </div>
          <div>
            <b>&lt;/alto-card&gt;</b>
          </div>
        </div>
      </div>
      <p>
        The design is the <em>code.</em>
      </p>
    </div>
  );
}

export function Demo() {
  return (
    <section
      className="stage"
      aria-label="Alto · Complete showcase — editing HTML on Alto · Website"
    >
      <div className="board" data-demo="">
        <div className="play-area">
          <div
            className="scene"
            role="img"
            aria-label="Theo selects the Dolomites heading. An agent edits the CSS via MCP. Both the desktop and mobile frames update on the board."
          >
            <div className="world">
              <div className="home-frames">
                <Frame />
                <Frame mobile />
              </div>
              <Destinations />
              <svg className="flow-line desktop-flow" viewBox="0 0 495 155">
                <path
                  d="M6 8H52Q70 8 70 26V116Q70 134 88 134H444Q462 134 462 116V42Q462 24 478 24H490m-10-9 10 9-10 9"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <circle cx="6" cy="8" r="6" fill="currentColor" />
              </svg>
              <svg className="flow-line mobile-flow" viewBox="0 0 140 140">
                <path
                  d="M5 8H100Q116 8 116 24V112Q116 126 100 126H82m10-9-10 9 10 9"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                />
                <circle cx="5" cy="8" r="4" fill="currentColor" />
              </svg>
              <div className="guide" />
              <Cursor />
            </div>
            <div className="edit-tools">
              <CodeWindow />
              <Cursor agent />
              <div className="toolbar">
                {(
                  ["move", "frame", "box", "pen", "text", "shapes", "comment", "code"] as const
                ).map((name) => (
                  <span key={name}>
                    <Icon name={name} />
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="demo-controls">
            <button type="button" className="playback" aria-label="Pause animation">
              <Icon name="pause" size={16} />
              <Icon name="play" size={16} />
            </button>
            <button type="button" className="zoom" aria-label="Zoom out to board">
              <Icon name="minus" size={16} />
              <Icon name="plus" size={16} />
              <span>Board</span>
            </button>
          </div>
        </div>
        <FrameSource />
      </div>
      <div className="scroll-cue" aria-hidden="true" />
    </section>
  );
}
