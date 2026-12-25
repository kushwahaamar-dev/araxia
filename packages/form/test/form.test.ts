import { describe, expect, it } from "vitest";
import { formCss, formStyles } from "../src/index.js";

describe("form", () => {
  it("inlines all three font files", () => {
    expect(formCss().match(/@font-face/g)).toHaveLength(3);
    expect(formStyles()).not.toContain("@font-face");
  });
  it("has no gradients", () => {
    expect(formCss()).not.toMatch(/gradient/);
  });
  it("closes every comment", () => {
    const css = formStyles();
    expect(css.split("/*").length).toBe(css.split("*/").length);
  });
});
