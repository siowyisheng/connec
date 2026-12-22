import getStroke from "perfect-freehand";
import { PAGE_W, type Item, type Point, type Slot, type Stroke } from "../shared/protocol";

export type Box = { x: number; y: number; w: number; h: number };

/** Each participant's pen: a color and a hand, so authorship never depends on color alone. */
export const PENS: Record<Slot, { ink: string; wash: string; font: string; size: number }> = {
  0: { ink: "#23429f", wash: "rgb(35 66 159 / .11)", font: "Caveat", size: 51 },
  1: { ink: "#a5341c", wash: "rgb(165 52 28 / .11)", font: "Patrick Hand", size: 41 },
};
export const LINE_HEIGHT = 1.16;
/** Answers shrink to this share of normal size before they spill over. */
const MIN_FIT = 0.62;

const metrics = new Map<Slot, number>();

export async function loadPens(): Promise<void> {
  await Promise.all(
    ([0, 1] as const).map((s) => document.fonts.load(`${PENS[s].size}px "${PENS[s].font}"`)),
  );
}

/** Distance from the top of a line box to the text baseline. */
export function baselineOffset(slot: Slot, size: number, lineHeight: number): number {
  let ratio = metrics.get(slot);
  if (ratio === undefined) {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = `100px "${PENS[slot].font}"`;
    const m = ctx.measureText("x");
    ratio = (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 200;
    metrics.set(slot, ratio);
  }
  return lineHeight / 2 + ratio * size;
}

export function strokePath(stroke: Stroke, size: number): string {
  const outline = getStroke(stroke, {
    size,
    thinning: 0.35,
    smoothing: 0.6,
    streamline: 0.35,
    simulatePressure: true,
    // Without this the smoothing trims the end of the stroke, and boxes don't close.
    last: true,
  });
  if (outline.length < 2) return "";
  const n = (v: number) => v.toFixed(1);
  let d = `M${n(outline[0][0])} ${n(outline[0][1])}Q`;
  outline.forEach(([x0, y0], i) => {
    const [x1, y1] = outline[(i + 1) % outline.length];
    d += `${n(x0)} ${n(y0)} ${n((x0 + x1) / 2)} ${n((y0 + y1) / 2)} `;
  });
  return d + "Z";
}

/** Drops points too close together to see. */
export function tidy(stroke: Stroke): Stroke {
  const out: Stroke = [];
  stroke.forEach(([x, y], i) => {
    const last = out.at(-1);
    if (!last || i === stroke.length - 1 || Math.hypot(x - last[0], y - last[1]) > 2) {
      out.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    }
  });
  return out;
}

export function boxOf(strokes: Stroke[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of strokes.flat()) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const grow = (b: Box, dx: number, dy = dx): Box => ({
  x: b.x - dx, y: b.y - dy, w: b.w + dx * 2, h: b.h + dy * 2,
});
export const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const contains = (b: Box, [x, y]: Point): boolean =>
  x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
export function gap(a: Box, b: Box): number {
  const dx = Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w);
  const dy = Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h);
  return Math.hypot(dx, dy);
}

// ---- Blanks --------------------------------------------------------------

const isFlat = (b: Box) => b.w > 24 && b.h < Math.max(16, b.w * 0.22);

export type BlankShape =
  | { kind: "lines"; box: Box; lines: { x: number; y: number; w: number }[] }
  | { kind: "area"; box: Box };

/** Reads what a drawn blank suggests: lines to write on, or a space to use freely. */
export function shapeOf(strokes: Stroke[]): BlankShape {
  const box = boxOf(strokes);
  const boxes = strokes.map((s) => boxOf([s]));
  if (!boxes.every(isFlat)) return { kind: "area", box };
  const lines = boxes
    .map((b) => ({ x: b.x, y: b.y + b.h / 2, w: b.w }))
    .sort((a, b) => a.y - b.y);
  return { kind: "lines", box, lines };
}

/**
 * Whether a new stroke continues a blank drawn a moment ago: another line in the stack, or
 * another side of a box. Lines side by side stay separate, because they ask for separate words.
 */
export function continuesBlank(strokes: Stroke[], next: Stroke): boolean {
  const nextBox = boxOf([next]);
  if (strokes.some((s) => overlaps(grow(boxOf([s]), 14), nextBox))) return true;
  if (!isFlat(nextBox) || shapeOf(strokes).kind !== "lines") return false;
  return strokes.some((s) => {
    const b = boxOf([s]);
    const shared = Math.min(b.x + b.w, nextBox.x + nextBox.w) - Math.max(b.x, nextBox.x);
    // Lines in a stack are close together and roughly the same length.
    return shared > 0.5 * Math.max(b.w, nextBox.w) && gap(b, nextBox) < 100;
  });
}

/** A line with a slight waver, so shapes that weren't drawn by hand still look at home. */
export function penLine(x: number, y: number, w: number): Stroke {
  const steps = Math.max(4, Math.round(w / 40));
  const phase = (x * 0.13 + y * 0.31) % 6.28;
  return Array.from({ length: steps + 1 }, (_, i): Point => [
    Math.round((x + (w * i) / steps) * 10) / 10,
    Math.round((y + Math.sin(phase + i * 0.9) * 1.8) * 10) / 10,
  ]);
}

export type QuickShape = "short" | "long" | "stack" | "box";

export function quickShape(shape: QuickShape, [px, py]: Point): Stroke[] {
  const [w, h] = { short: [200, 0], long: [760, 0], stack: [760, 210], box: [420, 320] }[shape];
  const x = Math.min(Math.max(px, 50), PAGE_W - 50 - w);
  const y = Math.min(Math.max(py, 60), 1370 - h);
  if (shape === "stack") return [0, 70, 140, 210].map((dy) => penLine(x, y + dy, w));
  if (shape !== "box") return [penLine(x, y, w)];
  const side = (sx: number, sy: number): Stroke =>
    penLine(sy, sx, h).map(([a, b]): Point => [b, a]);
  const top = penLine(x, y, w);
  const right = side(x + w, y);
  const bottom = penLine(x, y + h, w).reverse();
  const left = side(x, y).reverse();
  return [[...top, ...right, ...bottom, ...left, top[0]]];
}

// ---- Answers -------------------------------------------------------------

export type AnswerSpace = {
  x: number;
  width: number;
  /** Where the first line of writing sits, or null to start from the top. */
  baseline: number | null;
  top: number;
  /** Space the answer should fit before it spills. */
  height: number;
  /** Fixed for stacked lines, so writing lands on each one. */
  lineHeight: number | null;
  spillWidth: number;
};

export function answerSpace(shape: BlankShape): AnswerSpace {
  if (shape.kind === "area") {
    const { x, y, w, h } = shape.box;
    const pad = Math.min(20, w * 0.06);
    return {
      x: x + pad, width: Math.max(80, w - pad * 2), baseline: null, top: y + 8,
      height: Math.max(40, h - 16), lineHeight: null, spillWidth: Math.max(80, w - pad * 2),
    };
  }
  const [first] = shape.lines;
  const last = shape.lines.at(-1)!;
  const x = Math.min(...shape.lines.map((l) => l.x));
  const width = Math.max(...shape.lines.map((l) => l.w));
  const n = shape.lines.length;
  const spacing = n > 1 ? Math.max(30, (last.y - first.y) / (n - 1)) : null;
  return {
    x, width, baseline: first.y - 7, top: first.y - 50,
    height: spacing ? spacing * n : 0,
    lineHeight: spacing,
    spillWidth: Math.max(width, Math.min(340, PAGE_W - 30 - x)),
  };
}

/** Sizes an answer element to its blank: shrink a little, then spill over in plain sight. */
export function fitAnswer(el: HTMLElement, space: AnswerSpace, slot: Slot): void {
  const base = PENS[slot].size;
  const largest = space.lineHeight ? Math.min(base, space.lineHeight * 0.95) : base;
  const place = (size: number, width: number) => {
    const lh = space.lineHeight ?? size * LINE_HEIGHT;
    const top =
      space.baseline === null ? space.top : space.baseline - baselineOffset(slot, size, lh);
    el.style.cssText += `;font-size:${size}px;line-height:${lh}px;left:${space.x}px;top:${top}px;width:${width}px;height:auto`;
    if (el instanceof HTMLTextAreaElement) el.style.height = "0px";
    return el.scrollHeight <= Math.max(space.height, lh) + 4;
  };
  let fits = false;
  for (let size = largest; size >= base * MIN_FIT && !fits; size -= 2) {
    fits = place(size, space.width);
  }
  if (!fits) place(Math.min(largest, base * MIN_FIT), space.spillWidth);
  if (el instanceof HTMLTextAreaElement) el.style.height = `${el.scrollHeight}px`;
}

// ---- Reading a sheet -------------------------------------------------------

export type BlankItem = Item & { type: "blank" };
export type AnswerItem = Item & { type: "answer" };
export type TextItem = Item & { type: "text" };

export function describeBlank(blank: BlankItem): string {
  const shape = shapeOf(blank.strokes);
  if (shape.kind === "area") return "a space to fill freely";
  if (shape.lines.length > 1) return `${shape.lines.length} lines`;
  return shape.box.w < 350 ? "a short line" : "a long line";
}

export const visibleText = (text: string): string => text.replace(/_{2,}/g, "…").trim();
