import type { DraftItem, Stroke } from "../shared/protocol";

const MAX_TEXT = 4000;
const MAX_POINTS = 12000;
const ITEM_ID = /^[A-Za-z0-9-]{8,40}$/;

const isId = (v: unknown): v is string => typeof v === "string" && ITEM_ID.test(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_TEXT;
/** Marks can run a little past the page edge, but not to nonsense coordinates. */
const isCoord = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 5000;

function isStrokes(v: unknown): v is Stroke[] {
  if (!Array.isArray(v)) return false;
  let points = 0;
  for (const stroke of v) {
    if (!Array.isArray(stroke) || stroke.length === 0) return false;
    points += stroke.length;
    if (points > MAX_POINTS) return false;
    for (const p of stroke) {
      if (!Array.isArray(p) || p.length !== 2 || !p.every(isCoord)) return false;
    }
  }
  return true;
}

/** Rebuilds the item from known fields only, or returns null if it is malformed. */
export function parseItem(raw: unknown): DraftItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isId(r.id)) return null;
  const id = r.id;
  switch (r.type) {
    case "text":
      if (!isText(r.text) || !isCoord(r.x) || !isCoord(r.y)) return null;
      return { id, type: "text", x: r.x, y: r.y, text: r.text };
    case "blank":
      if (!isStrokes(r.strokes) || r.strokes.length === 0) return null;
      return {
        id,
        type: "blank",
        strokes: r.strokes,
        ...(isId(r.statementId) && { statementId: r.statementId }),
        ...(isId(r.fromText) && { fromText: r.fromText }),
      };
    case "drawing":
      if (!isStrokes(r.strokes) || r.strokes.length === 0) return null;
      return { id, type: "drawing", strokes: r.strokes };
    case "answer":
      if (!isId(r.blankId) || !isText(r.text) || !isStrokes(r.strokes)) return null;
      return { id, type: "answer", blankId: r.blankId, text: r.text, strokes: r.strokes };
    default:
      return null;
  }
}
