import { describe, expect, it } from "vitest";
import { continuesBlank, penLine, quickShape, shapeOf } from "../src/ink";

describe("telling blanks apart", () => {
  it("joins stacked lines of similar length", () => {
    expect(continuesBlank([penLine(80, 500, 800)], penLine(90, 580, 760))).toBe(true);
  });
  it("keeps side by side lines separate", () => {
    expect(continuesBlank([penLine(80, 260, 250)], penLine(400, 262, 250))).toBe(false);
  });
  it("keeps a long line under a short one separate", () => {
    expect(continuesBlank([penLine(80, 260, 250)], penLine(80, 340, 820))).toBe(false);
  });
  it("joins the sides of a box drawn in several strokes", () => {
    expect(continuesBlank([penLine(80, 260, 300)], [[380, 262], [382, 500]])).toBe(true);
  });
  it("reads lines and spaces", () => {
    expect(shapeOf(quickShape("stack", [90, 400]))).toMatchObject({ kind: "lines", lines: { length: 4 } });
    expect(shapeOf(quickShape("box", [90, 400])).kind).toBe("area");
  });
});
