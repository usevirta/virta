const paths = {
  timer: "M9 2h6m-3 0v3m6 2 2-2m0 9a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8 0 3-4",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
  component: "m12 2 4 4-4 4-4-4Zm6 6 4 4-4 4-4-4Zm-12 0 4 4-4 4-4-4Zm6 6 4 4-4 4-4-4Z",
  section: "M3 3h7M3 6h18v14H3z",
  sticky: "M4 4h16v10l-6 6H4zM14 20v-6h6",
  connector: "M7 17 19 5m-6 0h6v6M7.5 18.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  image: "M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M17 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c6 5 6 15 0 20C6 17 6 7 12 2Z",
  spark: "M10 3q1 9 9 10-8 1-9 9-1-8-9-9 8-1 9-10ZM19 2v6m-3-3h6",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  external: "M5 19 19 5M6 5h13v13",
  back: "M20 12H4m7-7-7 7 7 7",
  moon: "M20.8 13.2A9 9 0 0 1 10.8 3.1a9 9 0 1 0 10 10.1Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4.2 4.2l1.5 1.5m12.6 12.6 1.5 1.5M4.2 19.8l1.5-1.5M18.3 5.7l1.5-1.5",
  menu: "M3 8h18M3 16h18",
  close: "m6 6 12 12M6 18 18 6",
  copy: "M9 8h11v13H9zM15 5V3H4v13h2",
  check: "m4 12 5 5L20 6",
  down: "m6 9 6 6 6-6",
  play: "M6 4v16l13-8Z",
  pause: "M8 5v14M16 5v14",
  agent:
    "M12 7V3h-2M3 11H1m2 5H1m20-5h2m-2 5h2M9 12v3m6-3v3M7 7h10q4 0 4 4v5q0 4-4 4H7q-4 0-4-4v-5q0-4 4-4Z",
  frame: "M7 2v20M17 2v20M2 7h20M2 17h20",
  code: "m7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18",
  move: "M4 3l16 9-7 1-4 7Z",
  text: "M4 7V4h16v3m-8-3v16m-4 0h8",
  box: "M4 4h16v16H4z",
  pen: "m4 20 1-5L17 3l4 4L9 19Zm10-14 4 4",
  comment: "M20 12a8 8 0 0 1-8 8H4l1-4a8 8 0 1 1 15-4Z",
  shapes: "M3 3h7v7H3zM14 7l4-4 4 4-4 4Zm-4 10a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Zm4 3 4-7 4 7Z",
  cloud: "M6 18a5 5 0 1 1 1-10 6 6 0 0 1 11.6 2 4 4 0 1 1-.6 8Z",
  server: "M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1",
  plus: "M4 12h16m-8-8v16",
  minus: "M4 12h16",
  book: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  keys: "M2 5h20v14H2zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M9 15h6",
  git: "M8 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM8 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM21 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM5.5 8v8.5M18.5 9c0 8-9 2-12 8",
  github:
    "M12 .7a11.6 11.6 0 0 0-3.66 22.6c.58.1.8-.25.8-.56v-2.2c-3.25.71-3.93-1.38-3.93-1.38-.53-1.36-1.3-1.72-1.3-1.72-1.06-.72.08-.71.08-.71 1.17.08 1.79 1.2 1.79 1.2 1.04 1.78 2.73 1.26 3.4.96.11-.75.41-1.26.74-1.55-2.59-.3-5.31-1.29-5.31-5.74 0-1.27.45-2.31 1.2-3.12-.12-.29-.52-1.48.11-3.08 0 0 .99-.31 3.21 1.19a11 11 0 0 1 5.84 0c2.22-1.5 3.2-1.19 3.2-1.19.64 1.6.24 2.79.12 3.08.75.81 1.2 1.85 1.2 3.12 0 4.46-2.73 5.43-5.33 5.73.42.36.79 1.07.79 2.16v3.25c0 .31.2.67.8.56A11.6 11.6 0 0 0 12 .7Z",
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      className={`icon icon-${name}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={name === "github" ? "currentColor" : "none"}
      stroke={name === "github" ? "none" : "currentColor"}
      strokeWidth={name === "pause" ? 3 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
