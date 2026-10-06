/** Reserved project-token prefixes: they belong to the tokens inside frames, never to the UI. */
const RESERVED = "color-|space-|radius-|fx-|ts-|font-body|font-heading";

const COLOR_FUNCTIONS = [
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
];

export default {
  rules: {
    "color-no-hex": true,
    "color-named": "never",
    "function-disallowed-list": COLOR_FUNCTIONS,
    "custom-property-pattern": [
      `^(?!(${RESERVED})).+`,
      { message: "Custom property names must not use a reserved project-token prefix" },
    ],
    "declaration-property-value-disallowed-list": {
      "/.*/": [`/var\\(\\s*--(${RESERVED})/`],
    },
  },
  overrides: [
    {
      // The only stylesheet allowed to hold color literals.
      files: ["**/ui/tokens.css"],
      rules: {
        "color-no-hex": null,
        "color-named": null,
        "function-disallowed-list": null,
      },
    },
  ],
};
