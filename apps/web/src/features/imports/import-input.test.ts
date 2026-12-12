import { describe, expect, it } from "vitest";
import { parseOrigins, parseTags } from "./import-input";

describe("import input", () => {
  it("reads registered tags, comma or space separated, keeping only custom element names", () => {
    expect(parseTags(" md-button, md-checkbox md-button ,div,")).toEqual({
      tags: ["md-button", "md-checkbox"],
      invalid: ["div"],
    });
    expect(parseTags("")).toEqual({ tags: [], invalid: [] });
  });

  it("reads network domains as https origins and refuses anything else", () => {
    expect(
      parseOrigins("fonts.example.com, https://cdn.example.com https://fonts.example.com"),
    ).toEqual({
      origins: ["https://fonts.example.com", "https://cdn.example.com"],
      invalid: [],
    });
    expect(
      parseOrigins("http://plain.example.com *.example.com https://cdn.example.com/x"),
    ).toEqual({
      origins: [],
      invalid: ["http://plain.example.com", "*.example.com", "https://cdn.example.com/x"],
    });
  });
});
