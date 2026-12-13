/** Icon bodies for the 24x24 tonal stroke set. `f` paths take the tonal fill, `s` shapes are solid. */
export const ICON_PATHS = {
  select: '<path class="f" d="M5 3.5l13.5 6.8-5.8 1.9-2 5.9z"/>',
  hand: '<path d="M8 13V6.5a1.5 1.5 0 013 0V11m0-5.5a1.5 1.5 0 013 0V11m0-4a1.5 1.5 0 013 0v6.5c0 4-2.7 6.5-6 6.5-2.5 0-4-1.2-5.4-3.4L4.2 14a1.4 1.4 0 012.3-1.5L8 14.5"/>',
  frame: '<path d="M8 3v18M16 3v18M3 8h18M3 16h18"/>',
  section: '<rect class="f" x="3" y="6" width="18" height="14" rx="2.5"/><path d="M3 3.5h7"/>',
  sticky: '<path class="f" d="M4 4h16v10l-6 6H4z"/><path d="M14 20v-6h6"/>',
  text: '<path d="M5 7V4.5h14V7M12 4.5V20M9 20h6"/>',
  rect: '<rect class="f" x="4" y="5" width="16" height="14" rx="2"/>',
  ellipse: '<ellipse class="f" cx="12" cy="12" rx="8.5" ry="7"/>',
  diamond: '<path class="f" d="M12 3.5l8.5 8.5-8.5 8.5L3.5 12z"/>',
  triangle: '<path class="f" d="M12 4l9 15.5H3z"/>',
  capNone: '<path d="M3 12h17"/>',
  capArrow: '<path d="M3 12h17m-7-6 7 6-7 6"/>',
  capTriangle: '<path d="M3 12h9"/><path class="s" d="M11 5l11 7-11 7z"/>',
  capDot: '<path d="M3 12h12"/><circle class="s" cx="16" cy="12" r="5"/>',
  capBar: '<path d="M3 12h16m0-7v14"/>',
  connector: '<circle class="f" cx="5.5" cy="18.5" r="2"/><path d="M7 17L19 5M13 5h6v6"/>',
  pen: '<path class="f" d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19z"/><path d="M14 7l3.5 3.5"/>',
  scribble: '<path d="M3.5 15c2-4 4-7 5.5-6s-2 6 0 7 4.5-8 6.5-7.5-1 6.5 1 7 2.5-2 4-3.5"/>',
  image:
    '<rect class="f" x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 16l5-5 4 4 3-3 6 6"/><circle cx="15.5" cy="9" r="1.3"/>',
  comment: '<path class="f" d="M4 5h16v11h-9l-5 4v-4H4z"/>',
  flow: '<circle class="f" cx="6" cy="6" r="2.5"/><path d="M6 8.5v2.5a4.5 4.5 0 004.5 4.5H19M15.5 12l3.5 3.5-3.5 3.5"/>',
  code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>',
  design:
    '<circle class="f" cx="12" cy="12" r="8.5"/><circle cx="12" cy="7.5" r="1.4"/><circle cx="7.8" cy="11" r="1.4"/><circle cx="9.5" cy="16" r="1.4"/><circle cx="15.5" cy="15" r="1.4"/>',
  play: '<path class="f" d="M7 4.5l12 7.5-12 7.5z"/>',
  present:
    '<rect class="f" x="3" y="4" width="18" height="12" rx="2"/><path d="M10 8.5l4 1.5-4 1.5zM12 16v4M8.5 20h7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>',
  chevD: '<path d="M6 9l6 6 6-6"/>',
  chevU: '<path d="M6 15l6-6 6 6"/>',
  chevR: '<path d="M9 6l6 6-6 6"/>',
  chevL: '<path d="M15 6l-6 6 6 6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  checkCircle: '<circle class="f" cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16.2 9.5"/>',
  more: '<circle class="s" cx="6" cy="12" r="1.5"/><circle class="s" cx="12" cy="12" r="1.5"/><circle class="s" cx="18" cy="12" r="1.5"/>',
  moreV:
    '<circle class="s" cx="12" cy="6" r="1.5"/><circle class="s" cx="12" cy="12" r="1.5"/><circle class="s" cx="12" cy="18" r="1.5"/>',
  eye: '<path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle class="f" cx="12" cy="12" r="2.5"/>',
  eyeOff:
    '<path d="M4 4l16 16M10 6.2A9 9 0 0112 6c6 0 9.5 6 9.5 6a16 16 0 01-2.6 3.3M6.3 7.6A15 15 0 002.5 12S6 18 12 18a8.6 8.6 0 004-1"/>',
  lock: '<rect class="f" x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 018 0v2.5"/>',
  unlock:
    '<rect class="f" x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 017.6-1.7"/>',
  sun: '<circle class="f" cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path class="f" d="M19 14.5A7.5 7.5 0 019.5 5a7.5 7.5 0 109.5 9.5z"/>',
  layers: '<path class="f" d="M12 4l9 5-9 5-9-5z"/><path d="M3 14l9 5 9-5"/>',
  page: '<path class="f" d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  mail: '<rect class="f" x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3.5 7l8.5 6 8.5-6"/>',
  component:
    '<path class="f" d="M12 3l3.5 3.5L12 10 8.5 6.5zM6.5 8.5L10 12l-3.5 3.5L3 12zM17.5 8.5L21 12l-3.5 3.5L14 12zM12 14l3.5 3.5L12 21l-3.5-3.5z"/>',
  instance: '<path class="f" d="M12 3.5l8.5 8.5-8.5 8.5L3.5 12z"/>',
  asset:
    '<path class="f" d="M4 7a3 3 0 013-3h10a3 3 0 013 3v10a3 3 0 01-3 3H7a3 3 0 01-3-3z"/><path d="M4 15l4-4 3 3 3-3 6 6"/>',
  board:
    '<rect class="f" x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect class="f" x="13" y="13" width="8" height="8" rx="1.5"/>',
  token:
    '<path class="f" d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12v9M12 12l8-4.5M12 12L4 7.5"/>',
  variable: '<path class="f" d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/>',
  spark: '<path class="f" d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/>',
  bell: '<path class="f" d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 004 0"/>',
  share:
    '<circle class="f" cx="18" cy="5.5" r="2.5"/><circle class="f" cx="6" cy="12" r="2.5"/><circle class="f" cx="18" cy="18.5" r="2.5"/><path d="M8.2 10.8l7.6-4.1M8.2 13.2l7.6 4.1"/>',
  users:
    '<circle class="f" cx="9" cy="8.5" r="3.5"/><path d="M2.5 19.5c.8-3.3 3.3-5 6.5-5s5.7 1.7 6.5 5M16 5.2a3.4 3.4 0 010 6.6M18 14.6c1.8.6 3 2.3 3.5 4.9"/>',
  user: '<circle class="f" cx="12" cy="8.5" r="4"/><path d="M4.5 20c1-3.6 3.9-5.5 7.5-5.5s6.5 1.9 7.5 5.5"/>',
  settings:
    '<circle class="f" cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2L5.5 5.5"/>',
  sliders:
    '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle class="f" cx="16" cy="7" r="2"/><circle class="f" cx="10" cy="17" r="2"/>',
  record: '<circle class="f" cx="12" cy="12" r="8.5"/><circle class="s" cx="12" cy="12" r="4"/>',
  stop: '<rect class="f" x="6" y="6" width="12" height="12" rx="3"/>',
  pause:
    '<rect class="f" x="6" y="5" width="4" height="14" rx="1.5"/><rect class="f" x="14" y="5" width="4" height="14" rx="1.5"/>',
  replay: '<path d="M4 12a8 8 0 102.4-5.7M4 4v4.5h4.5"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 010 11H11"/>',
  trash: '<path class="f" d="M6 7h12l-1 13H7z"/><path d="M4 7h16M9.5 7V4.5h5V7"/>',
  copy: '<rect class="f" x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  duplicate:
    '<rect class="f" x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2M14 11v6M11 14h6"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4"/>',
  git: '<circle class="f" cx="6" cy="5.5" r="2.3"/><circle class="f" cx="6" cy="18.5" r="2.3"/><circle class="f" cx="18" cy="8" r="2.3"/><path d="M6 7.8v8.4M18 10.3c0 4-5 3.5-10.5 6.5"/>',
  history: '<path d="M4 12a8 8 0 108-8 8 8 0 00-6.5 3.3M4 4v4h4"/><path d="M12 8v4.5l3 2"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 19.5h14"/>',
  upload: '<path d="M12 16V5M7 10l5-5 5 5M5 19.5h14"/>',
  desktop: '<rect class="f" x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>',
  mobile: '<rect class="f" x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
  focus:
    '<path d="M4 9V5.5A1.5 1.5 0 015.5 4H9M15 4h3.5A1.5 1.5 0 0120 5.5V9M20 15v3.5a1.5 1.5 0 01-1.5 1.5H15M9 20H5.5A1.5 1.5 0 014 18.5V15"/><circle class="f" cx="12" cy="12" r="2.5"/>',
  classic:
    '<rect class="f" x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 8.5h18M8.5 8.5V20M15.5 8.5V20"/>',
  sidebarLeft:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path class="f" d="M3 6.5A2.5 2.5 0 015.5 4H9v16H5.5A2.5 2.5 0 013 17.5z"/>',
  sidebarRight:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path class="f" d="M15 4h3.5A2.5 2.5 0 0121 6.5v11a2.5 2.5 0 01-2.5 2.5H15z"/>',
  pin: '<path class="f" d="M9 3.5h6l-1 5 3.5 3.5v1.5h-11V12L10 8.5z"/><path d="M12 13.5V21"/>',
  zoomIn: '<circle class="f" cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M8.5 11h5M11 8.5v5"/>',
  zoomOut: '<circle class="f" cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M8.5 11h5"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><rect class="f" x="8" y="8" width="8" height="8" rx="1.5"/>',
  warning: '<path class="f" d="M12 3.5l9.5 16.5h-19z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  error: '<circle class="f" cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.3v.2"/>',
  info: '<circle class="f" cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.7v.2"/>',
  wand: '<path d="M4 20L15 9"/><path class="f" d="M15 9l2-2 2 2-2 2z"/><path d="M18 3v2M21 6h-2M10 4v2M8 5h4M19 13v2M18 14h2"/>',
  globe:
    '<circle class="f" cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  keyboard:
    '<rect class="f" x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7.5 14h9"/>',
  logout: '<path d="M14 4h4a2 2 0 012 2v12a2 2 0 01-2 2h-4M10 16l-4-4 4-4M6 12h10"/>',
  folder:
    '<path class="f" d="M3 7a2 2 0 012-2h4.5l2 2.5H19a2 2 0 012 2V17a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>',
  library:
    '<rect class="f" x="4" y="4" width="4.5" height="16" rx="1.2"/><rect x="10" y="4" width="4.5" height="16" rx="1.2"/><path d="M16.5 5.5l3.8 14"/>',
  vote: '<circle class="s" cx="8" cy="9" r="2.6"/><circle class="s" cx="16" cy="9" r="2.6"/><circle class="f" cx="12" cy="16" r="2.6"/>',
  timer: '<circle class="f" cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2M9.5 3h5"/>',
  spotlight:
    '<path class="f" d="M12 3a5 5 0 015 5c0 2.5-1.5 3.5-2 5h-6c-.5-1.5-2-2.5-2-5a5 5 0 015-5z"/><path d="M9.5 16h5M10 19h4"/>',
  grip: '<circle class="s" cx="9" cy="6" r="1.3"/><circle class="s" cx="15" cy="6" r="1.3"/><circle class="s" cx="9" cy="12" r="1.3"/><circle class="s" cx="15" cy="12" r="1.3"/><circle class="s" cx="9" cy="18" r="1.3"/><circle class="s" cx="15" cy="18" r="1.3"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  collapse: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/>',
  filter: '<path class="f" d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>',
  at: '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 005 0V12a8.5 8.5 0 10-3.4 6.8"/>',
  smile:
    '<circle class="f" cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 007 0M9 9.5h.01M15 9.5h.01"/>',
  send: '<path class="f" d="M4 12l16-8-6 16-2.5-6.5z"/><path d="M11.5 13.5L20 4"/>',
  cloud: '<path class="f" d="M7 18.5a4.5 4.5 0 01-.5-9A6 6 0 0118 9a4.75 4.75 0 01-.5 9.5z"/>',
  cloudOff:
    '<path class="f" d="M7 18.5a4.5 4.5 0 01-.5-9 6 6 0 012-2.9M11 5.1A6 6 0 0118 9a4.75 4.75 0 012.5 8"/><path d="M3 3l18 18"/>',
  layoutRow:
    '<rect class="f" x="3.5" y="6" width="5" height="12" rx="1.3"/><rect class="f" x="9.5" y="6" width="5" height="12" rx="1.3"/><rect class="f" x="15.5" y="6" width="5" height="12" rx="1.3"/>',
  layoutCol:
    '<rect class="f" x="6" y="3.5" width="12" height="5" rx="1.3"/><rect class="f" x="6" y="9.5" width="12" height="5" rx="1.3"/><rect class="f" x="6" y="15.5" width="12" height="5" rx="1.3"/>',
  layoutGrid:
    '<rect class="f" x="4" y="4" width="7" height="7" rx="1.5"/><rect class="f" x="13" y="4" width="7" height="7" rx="1.5"/><rect class="f" x="4" y="13" width="7" height="7" rx="1.5"/><rect class="f" x="13" y="13" width="7" height="7" rx="1.5"/>',
  layoutBlock:
    '<rect class="f" x="4" y="5" width="16" height="6" rx="1.5"/><rect x="4" y="13" width="16" height="6" rx="1.5"/>',
  wrap: '<path d="M4 7h13a3 3 0 010 6H8M10 10.5L7.5 13l2.5 2.5M4 18h6"/>',
  gap: '<path d="M4 4h16M4 20h16M12 8v8"/>',
  padding:
    '<rect x="4" y="4" width="16" height="16" rx="2"/><rect class="f" x="8" y="8" width="8" height="8" rx="1"/>',
  margin: '<rect class="f" x="7" y="7" width="10" height="10" rx="1"/><path d="M3 3v18M21 3v18"/>',
  radius: '<path d="M4 20V11a7 7 0 017-7h9"/>',
  opacity: '<circle cx="12" cy="12" r="8"/><path class="s" d="M12 4a8 8 0 010 16z"/>',
  border: '<rect x="4" y="4" width="16" height="16" rx="3" stroke-dasharray="3 2.5"/>',
  shadow:
    '<rect class="f" x="4" y="4" width="13" height="13" rx="2.5"/><path d="M20 9v8a3 3 0 01-3 3H9"/>',
  fill: '<path class="f" d="M5 11l7-7 7 7-7 7z"/><path d="M19.5 15.5s1.5 2 1.5 3a1.5 1.5 0 01-3 0c0-1 1.5-3 1.5-3z"/>',
  type: '<path d="M4 7V5h16v2M12 5v14M9 19h6"/>',
  alignLeft:
    '<path d="M4 4v16"/><rect class="f" x="7" y="6" width="12" height="4" rx="1"/><rect class="f" x="7" y="14" width="7" height="4" rx="1"/>',
  alignCenter:
    '<path d="M12 4v16"/><rect class="f" x="5" y="6" width="14" height="4" rx="1"/><rect class="f" x="8" y="14" width="8" height="4" rx="1"/>',
  alignRight:
    '<path d="M20 4v16"/><rect class="f" x="5" y="6" width="12" height="4" rx="1"/><rect class="f" x="10" y="14" width="7" height="4" rx="1"/>',
  textLeft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  textCenter: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  textRight: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  textJustify: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
  wrapIn:
    '<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="3 2.5"/><rect class="f" x="7.5" y="7.5" width="9" height="9" rx="1.5"/>',
  detach: '<path class="f" d="M8 3.5l4 4-4 4-4-4z"/><path d="M14 13l6 6M20 13l-6 6"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle class="f" cx="12" cy="12" r="3.5"/>',
  cursor: '<path class="f" d="M5 3.5l13.5 6.8-5.8 1.9-2 5.9z"/>',
  clock: '<circle class="f" cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  mouse: '<rect class="f" x="6.5" y="3" width="11" height="18" rx="5.5"/><path d="M12 7v3"/>',
  keyboardKey: '<rect class="f" x="4" y="7" width="16" height="10" rx="2.5"/><path d="M8 12h8"/>',
  hover: '<path class="f" d="M9 3.5l9 4.5-4 1.2-1.4 4.1z"/><path d="M4 14v6h6"/>',
  cursorClick:
    '<path class="f" d="M10 8.5l9 4.5-4 1.2-1.4 4.1z"/><path d="M6 3v2.5M2.8 6.5h2.5M3.8 3.8l1.8 1.8M10 3.8L8.3 5.5"/>',
  reorder: '<path d="M8 4v16M4.5 7.5L8 4l3.5 3.5M16 20V4M12.5 16.5L16 20l3.5-3.5"/>',
  inspect:
    '<rect class="f" x="3" y="4" width="18" height="14" rx="2.5"/><path d="M9 9l-2.5 2.5L9 14M15 9l2.5 2.5L15 14"/>',
  database:
    '<ellipse class="f" cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
  key: '<circle class="f" cx="8" cy="15" r="4.5"/><path d="M11.5 12L20 3.5M17 6.5l2.5 2.5M14.5 9l2 2"/>',
  wireframe:
    '<rect x="3" y="4" width="18" height="16" rx="2.5" stroke-dasharray="3 2.5"/><path d="M7 9h10M7 13h6"/><rect class="f" x="7" y="15.5" width="5" height="2" rx="1"/>',
  breakpoint:
    '<rect class="f" x="2.5" y="5" width="13" height="10" rx="1.6"/><rect x="15.5" y="8" width="6" height="11" rx="1.6"/><path d="M7 19h4"/>',
  dataset:
    '<path d="M8 4H6.5A2.5 2.5 0 004 6.5v3L2.5 12 4 14.5v3A2.5 2.5 0 006.5 20H8M16 4h1.5A2.5 2.5 0 0120 6.5v3l1.5 2.5-1.5 2.5v3a2.5 2.5 0 01-2.5 2.5H16"/>',
  star: '<path class="f" d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  home: '<path class="f" d="M4 10.5L12 4l8 6.5V20h-5.5v-5.5h-5V20H4z"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  drag: '<circle class="s" cx="9" cy="7" r="1.3"/><circle class="s" cx="15" cy="7" r="1.3"/><circle class="s" cx="9" cy="12" r="1.3"/><circle class="s" cx="15" cy="12" r="1.3"/><circle class="s" cx="9" cy="17" r="1.3"/><circle class="s" cx="15" cy="17" r="1.3"/>',
  wait: '<path class="f" d="M7 3.5h10M7 20.5h10M8 3.5c0 4 4 5 4 8.5s-4 4.5-4 8.5h8c0-4-4-5-4-8.5s4-4.5 4-8.5"/>',
  wfHeading: '<path d="M5 6v12M13 6v12M5 12h8M17 10.5l2.5-1.5v9"/>',
  wfVideo: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.5v5l4.5-2.5z"/>',
  wfChart: '<path d="M4 20h16M7 16v-4M12 16V8M17 16V5"/>',
  wfMap: '<path d="M9 4L3 6.5V20l6-2.5 6 2.5 6-2.5V4l-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/>',
  wfButton: '<rect x="3" y="8" width="18" height="8" rx="4"/><path d="M9 12h6"/>',
  wfInput: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 10v4"/>',
  wfSelect: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M14 11l2 2 2-2"/>',
  wfCheckbox: '<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="M8 12l3 3 5-6"/>',
  wfRadio: '<circle cx="12" cy="12" r="8"/><circle class="f" cx="12" cy="12" r="3.5"/>',
  wfToggle:
    '<rect x="2.5" y="7" width="19" height="10" rx="5"/><circle class="f" cx="16.5" cy="12" r="3"/>',
  wfList:
    '<path d="M9 7h11M9 12h11M9 17h8"/><circle cx="5" cy="7" r="1.3"/><circle cx="5" cy="12" r="1.3"/><circle cx="5" cy="17" r="1.3"/>',
  wfBadge: '<rect x="4" y="8" width="16" height="8" rx="4"/><path d="M8.5 12h7"/>',
  wfDivider: '<path d="M3 12h18"/><path d="M7 7h10M7 17h6" opacity=".45"/>',
  wfFooter: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 15h18"/>',
  wfHero: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 10h10M8.5 13.5h7"/>',
  wfTabs: '<path d="M3 18h18M4 18v-7h6v7"/><path d="M10 13h5v5M15 13h5v5" opacity=".55"/>',
  wfCrumb: '<path d="M3 12h3M15 12h6M10 9.5l2.5 2.5-2.5 2.5"/>',
  wfPages:
    '<rect x="3" y="9" width="5" height="6" rx="1.5"/><rect x="10" y="9" width="5" height="6" rx="1.5"/><path d="M18.5 10l2 2-2 2"/>',
  wfModal:
    '<rect x="3" y="3" width="18" height="18" rx="2.5" opacity=".35"/><rect x="6" y="7" width="12" height="10" rx="2"/><path d="M14.5 9.5l1.5 1.5M16 9.5l-1.5 1.5"/>',
} as const;

export type IconName = keyof typeof ICON_PATHS;

export const ICON_NAMES = Object.keys(ICON_PATHS) as IconName[];
