import { flushSync } from "preact/compat";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Ref } from "preact";
import { PAGE_H, PAGE_W, type DraftItem, type Item, type Point, type Stroke } from "../shared/protocol";
import {
  type AnswerItem, answerSpace, type BlankItem, type Box, boxOf, contains, continuesBlank, fitAnswer, gap,
  grow, overlaps, penLine, PENS, quickShape, type QuickShape, shapeOf, strokePath, type TextItem, tidy,
} from "./ink";
import { type Change, type SessionClient, toDraft } from "./session";
import { BLANK_PEN, blankBox, DRAW_PEN, Sheet, textStyle } from "./Sheet";

export type Tool = "write" | "blank" | "draw" | "erase";

type Editor =
  | { kind: "text"; id: string; x: number; y: number; before: Change[] }
  | { kind: "fill"; blank: BlankItem; id: string; mode: "type" | "draw"; before: DraftItem | null };

type View = { s: number; x: number; y: number };

type Gesture =
  | { kind: "stroke"; points: Stroke }
  | { kind: "pan"; from: Point; view: View }
  | { kind: "move"; items: DraftItem[]; from: Point }
  | { kind: "erase"; changes: Change[] }
  | { kind: "press"; from: Point; client: Point; pointer: string }
  | { kind: "pinch"; view: View; mid: Point; dist: number }
  | { kind: "ignore" };

export type DeskHandle = {
  /** Finishes whatever is being written. */
  finish: () => void;
  addShape: (shape: QuickShape) => void;
  addText: () => void;
};

type Props = {
  client: SessionClient;
  tool: Tool;
  /** A quick shape waiting to be placed with a tap. */
  armed: QuickShape | null;
  onArmed: (shape: QuickShape | null) => void;
  onEditing: (editing: boolean) => void;
  handle: Ref<DeskHandle>;
};

const newId = () => crypto.randomUUID();
const TAP = 7;
const MAX_SCALE = 3;

export function Desk({ client, tool, armed, onArmed, onEditing, handle }: Props) {
  const session = client.view!;
  const { you, round } = session;
  const pen = PENS[you];

  const desk = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const live = useRef<SVGPathElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const view = useRef<View>({ s: 1, x: 0, y: 0 });
  const zoomed = useRef(false);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const lastBlank = useRef({ id: "", at: 0 });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [canReset, setCanReset] = useState(false);

  const [editor, setEditorState] = useState<Editor | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const setEditor = (e: Editor | null) => {
    editorRef.current = e;
    setEditorState(e);
    onEditing(e !== null);
  };

  const itemsNow = () => client.view!.items;
  const find = (id: string) => itemsNow().find((i) => i.id === id);
  const isMineNow = (i: Item) => i.author === you && i.round === client.view!.round;
  const answerTo = (id: string) =>
    itemsNow().find((i): i is AnswerItem => i.type === "answer" && i.blankId === id);

  // ---- Looking around ---------------------------------------------------

  const show = (v: View, glide = false) => {
    view.current = v;
    const el = world.current!;
    el.classList.toggle("glide", glide);
    el.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.s})`;
  };

  const fit = (): View => {
    const { clientWidth: w, clientHeight: h } = desk.current!;
    const m = w < 700 ? 10 : 28;
    const s = Math.min((w - m * 2) / PAGE_W, (h - m * 2) / PAGE_H);
    return { s, x: (w - PAGE_W * s) / 2, y: (h - PAGE_H * s) / 2 };
  };

  const reset = (glide = true) => {
    zoomed.current = false;
    setCanReset(false);
    show(fit(), glide);
  };

  /** Keeps the page from being lost off the edge of the desk. */
  const clamp = ({ s, x, y }: View): View => {
    const { clientWidth: w, clientHeight: h } = desk.current!;
    const axis = (pos: number, size: number, room: number) =>
      size + 20 <= room
        ? (room - size) / 2
        : Math.min(room * 0.3, Math.max(room * 0.7 - size, pos));
    return { s, x: axis(x, PAGE_W * s, w), y: axis(y, PAGE_H * s, h) };
  };

  const userView = (v: View) => {
    zoomed.current = v.s > fit().s * 1.03;
    setCanReset(zoomed.current);
    show(zoomed.current ? clamp(v) : fit());
  };

  /** Brings a part of the page close enough to write on, above the keyboard. */
  const focusOn = (box: Box) => {
    const { clientWidth: w, clientHeight: h } = desk.current!;
    const base = fit().s;
    // Readable already, as on most desktops: leave the page where it is.
    const wanted = Math.min((w * 0.92) / box.w, (h * 0.8) / box.h, 0.75);
    const s = Math.max(base, wanted);
    if (base >= 0.52 && !zoomed.current) return;
    const centre = (room: number, start: number, size: number, at: number) =>
      size * s > room * 0.92 ? room * 0.04 - start * s : room * at - (start + size / 2) * s;
    zoomed.current = true;
    show({ s, x: centre(w, box.x, box.w, 0.5), y: centre(h, box.y, box.h, 0.45) }, true);
  };

  const editorBox = (e: Editor): Box => {
    if (e.kind === "text") return { x: e.x - 20, y: e.y, w: Math.min(560, PAGE_W - e.x + 10), h: 140 };
    // Small blanks keep some of the sentence around them in sight.
    const box = grow(blankBox(e.blank), 24);
    const w = Math.max(box.w, 620);
    const x = Math.max(0, Math.min(box.x - (w - box.w) / 2, PAGE_W - w));
    return { ...box, x, w };
  };

  useLayoutEffect(() => {
    show(fit());
    const observer = new ResizeObserver(() => {
      if (editorRef.current) focusOn(editorBox(editorRef.current));
      else if (zoomed.current) show(clamp(view.current));
      else show(fit());
    });
    observer.observe(desk.current!);
    return () => observer.disconnect();
  }, []);

  const toPage = (e: { clientX: number; clientY: number }): Point => {
    const r = desk.current!.getBoundingClientRect();
    const { s, x, y } = view.current;
    return [(e.clientX - r.left - x) / s, (e.clientY - r.top - y) / s];
  };

  // ---- Measuring what is on the page --------------------------------------

  const element = (id: string) =>
    world.current!.querySelector<HTMLElement>(`.arriving [data-id="${id}"]`);

  /** The space the words really take up, in page units. */
  const wordsBox = (id: string): Box | null => {
    const el = element(id);
    const words = el?.querySelector(".words");
    if (!el || !words) return null;
    const outer = el.getBoundingClientRect();
    const inner = words.getBoundingClientRect();
    const k = el.offsetWidth / outer.width;
    return {
      x: el.offsetLeft + (inner.left - outer.left) * k,
      y: el.offsetTop, w: inner.width * k, h: el.offsetHeight,
    };
  };

  const boxOfItem = (i: Item): Box | null => {
    if (i.type === "text") return wordsBox(i.id);
    if (i.type === "blank") return blankBox(i);
    if (i.type === "drawing") return boxOf(i.strokes);
    return i.strokes.length ? boxOf(i.strokes) : wordsBox(i.id);
  };

  /** Extra reach, so small blanks are still comfortable to tap. */
  const reach = (b: Box, coarse: boolean): Box => {
    const min = (coarse ? 44 : 24) / view.current.s;
    return grow(b, Math.max(4, (min - b.w) / 2), Math.max(4, (min - b.h) / 2));
  };

  const fillableAt = (p: Point, coarse: boolean): BlankItem | null => {
    const hits = itemsNow()
      .filter((i): i is BlankItem => i.type === "blank" && i.author !== you)
      .filter((b) => {
        const a = answerTo(b.id);
        return !a || isMineNow(a);
      })
      .map((b) => ({ b, box: blankBox(b) }))
      .filter(({ box }) => contains(reach(box, coarse), p))
      .sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h);
    return hits[0]?.b ?? null;
  };

  const ownAt = (p: Point): Item | null => {
    const r = 12 / view.current.s;
    const near = (strokes: Stroke[]) =>
      strokes.some((s) => s.some(([x, y], i) => {
        const [x0, y0] = s[Math.max(0, i - 1)];
        const len = Math.hypot(x - x0, y - y0);
        const t = len ? Math.max(0, Math.min(1, ((p[0] - x0) * (x - x0) + (p[1] - y0) * (y - y0)) / len ** 2)) : 0;
        return Math.hypot(p[0] - x0 - t * (x - x0), p[1] - y0 - t * (y - y0)) < r;
      }));
    return (
      itemsNow().filter(isMineNow).findLast((i) => {
        if (i.type === "text") return contains(grow(wordsBox(i.id) ?? { x: 0, y: 0, w: 0, h: 0 }, 6), p);
        if (i.type === "answer" && i.text && contains(wordsBox(i.id) ?? { x: 0, y: 0, w: 0, h: 0 }, p)) return true;
        return near(i.strokes);
      }) ?? null
    );
  };

  // ---- Making marks ---------------------------------------------------------

  /** The nearest of your own statements, if one is close enough to belong to this blank. */
  const nearestStatement = (blank: Box): string | undefined => {
    let best: { id: string; d: number } | undefined;
    for (const i of itemsNow()) {
      if (i.type !== "text" || !isMineNow(i)) continue;
      const box = wordsBox(i.id);
      const d = box ? gap(box, blank) : Infinity;
      if (d < 160 && (!best || d < best.d)) best = { id: i.id, d };
    }
    return best?.id;
  };

  const addBlank = (strokes: Stroke[], mayContinue: boolean) => {
    const prev = find(lastBlank.current.id);
    const recent = performance.now() - lastBlank.current.at < 2500;
    if (mayContinue && recent && prev?.type === "blank" && isMineNow(prev) && continuesBlank(prev.strokes, strokes[0])) {
      const before = toDraft(prev) as DraftItem & { type: "blank" };
      client.commit([{ id: prev.id, before, after: { ...before, strokes: [...prev.strokes, ...strokes] } }]);
      lastBlank.current.at = performance.now();
      return;
    }
    const id = newId();
    const statementId = nearestStatement(boxOf(strokes));
    client.commit([{ id, before: null, after: { id, type: "blank", strokes, ...(statementId && { statementId }) } }]);
    lastBlank.current = { id, at: performance.now() };
  };

  const finishStroke = (raw: Stroke) => {
    live.current!.setAttribute("d", "");
    const stroke = tidy(raw);
    const e = editorRef.current;
    if (e?.kind === "fill") {
      const now = answerTo(e.blank.id);
      client.commit([{
        id: e.id,
        before: now ? toDraft(now) : null,
        after: { id: e.id, type: "answer", blankId: e.blank.id, text: now?.text ?? "", strokes: [...(now?.strokes ?? []), stroke] },
      }]);
    } else if (tool === "blank") {
      const { w, h } = boxOf([stroke]);
      if (Math.max(w, h) > 24) addBlank([stroke], true);
    } else {
      const id = newId();
      client.commit([{ id, before: null, after: { id, type: "drawing", strokes: [stroke] } }]);
    }
  };

  /** Finds room for new things below everything of yours, for keyboard use. */
  const freeSpot = (): Point => {
    const bottoms = itemsNow().map((i) => {
      const b = boxOfItem(i);
      return b ? b.y + b.h : 0;
    });
    const y = Math.max(70, ...bottoms) + 30;
    return [80, Math.min(y, PAGE_H - 110)];
  };

  // ---- Typing ---------------------------------------------------------------

  const startText = (at: Point, existing?: TextItem) => {
    const id = existing?.id ?? newId();
    const before: Change[] = existing
      ? [existing, ...itemsNow().filter((i) => i.type === "blank" && i.fromText === id)].map((i) => ({
          id: i.id, before: toDraft(i), after: null,
        }))
      : [];
    const x = existing?.x ?? Math.round(Math.max(24, Math.min(at[0], PAGE_W - 260)));
    const y = existing?.y ?? Math.round(Math.max(20, Math.min(at[1] - 34, PAGE_H - 90)));
    const next: Editor = { kind: "text", id, x, y, before };
    // Rendered at once, so the phone keyboard opens as part of the tap.
    flushSync(() => setEditor(next));
    area.current!.value = existing?.text ?? "";
    // The drawn blanks turn back into underscores while the words are edited.
    const blanks = before.slice(1);
    if (blanks.length) client.write(blanks.map((c) => ({ id: c.id, item: null })));
    growArea();
    area.current!.focus({ preventScroll: true });
    client.setBusy(true);
    focusOn(editorBox(next));
  };

  const startFill = (blank: BlankItem) => {
    const now = answerTo(blank.id);
    const mode = now?.strokes.length && !now.text ? "draw" : shapeOf(blank.strokes).kind === "area" && !now?.text ? "draw" : "type";
    const next: Editor = { kind: "fill", blank, id: now?.id ?? newId(), mode, before: now ? toDraft(now) : null };
    flushSync(() => setEditor(next));
    if (area.current) {
      area.current.value = now?.text ?? "";
      growArea();
      if (mode === "type") area.current.focus({ preventScroll: true });
    }
    client.setBusy(mode === "type");
    focusOn(editorBox(next));
  };

  const setFillMode = (mode: "type" | "draw") => {
    const e = editorRef.current;
    if (e?.kind !== "fill") return;
    flushSync(() => setEditor({ ...e, mode }));
    if (mode === "type") area.current!.focus({ preventScroll: true });
    else area.current!.blur();
    client.setBusy(mode === "type");
  };

  const growArea = () => {
    const el = area.current;
    const e = editorRef.current;
    if (!el || !e) return;
    if (e.kind === "fill") return fitAnswer(el, answerSpace(shapeOf(e.blank.strokes)), you);
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  };

  const saveTyping = () => {
    clearTimeout(saveTimer.current);
    const e = editorRef.current;
    const el = area.current;
    if (!e || !el) return;
    const text = el.value;
    if (e.kind === "text") {
      client.write([{ id: e.id, item: text.trim() ? { id: e.id, type: "text", x: e.x, y: e.y, text } : null }]);
    } else {
      const strokes = answerTo(e.blank.id)?.strokes ?? [];
      const item: DraftItem | null = text.trim() || strokes.length
        ? { id: e.id, type: "answer", blankId: e.blank.id, text: text.trim() ? text : "", strokes }
        : null;
      client.write([{ id: e.id, item }]);
    }
  };

  const onType = () => {
    growArea();
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(saveTyping, 350);
  };

  const finish = () => {
    const e = editorRef.current;
    if (!e) return;
    saveTyping();
    flushSync(() => setEditor(null));
    if (e.kind === "text") finishText(e);
    else {
      const now = answerTo(e.blank.id);
      const after = now ? toDraft(now) : null;
      client.commit([{ id: e.id, before: e.before, after }]);
    }
    client.setBusy(false);
    reset();
  };

  /** Settles finished words: off other words, with any underscores turned into drawn blanks. */
  const finishText = (e: Editor & { kind: "text" }) => {
    const changes: Change[] = [...e.before];
    const item = find(e.id);
    if (item?.type !== "text") return client.commit(changes);
    let text = toDraft(item) as DraftItem & { type: "text" };
    text = { ...text, text: text.text.trimEnd() };

    const mine = wordsBox(e.id);
    if (mine) {
      const dy = dodge(mine, e.id);
      text = { ...text, y: text.y + dy };
      flushSync(() => client.write([{ id: e.id, item: text }]));
    }
    const drawn = blanksInText(e.id);
    const set = (id: string, after: DraftItem | null, before: DraftItem | null = null) => {
      const known = changes.find((c) => c.id === id);
      if (known) known.after = after;
      else changes.push({ id, before, after });
    };
    set(e.id, text);
    const reuse = e.before.slice(1).map((c) => c.id);
    drawn.forEach((strokes, i) => {
      const id = reuse[i] ?? newId();
      set(id, { id, type: "blank", strokes, statementId: e.id, fromText: e.id });
    });
    // Blanks drawn before the words can now find their statement.
    for (const i of itemsNow()) {
      if (i.type !== "blank" || !isMineNow(i) || i.statementId || !mine) continue;
      if (gap(mine, blankBox(i)) < 160) {
        const before = toDraft(i) as DraftItem & { type: "blank" };
        set(i.id, { ...before, statementId: e.id }, before);
      }
    }
    client.commit(changes);
  };

  /** How far to nudge words so they don't land on other words. Gives up rather than jump far. */
  const dodge = (box: Box, id: string): number => {
    const others = itemsNow()
      .filter((i) => i.id !== id && (i.type === "text" || i.type === "answer"))
      .map((i) => wordsBox(i.id))
      .filter((b): b is Box => b !== null)
      .map((b) => grow(b, 0, -6));
    const clear = (dy: number) => {
      const moved = { ...box, y: box.y + dy };
      return moved.y >= 0 && moved.y + moved.h <= PAGE_H && !others.some((o) => overlaps(o, moved));
    };
    for (let d = 0; d <= 200; d += 4) {
      if (clear(d)) return d;
      if (clear(-d)) return -d;
    }
    return 0;
  };

  /** Finds each run of underscores on the page. Runs on consecutive lines make one stacked blank. */
  const blanksInText = (id: string): Stroke[][] => {
    const el = element(id);
    if (!el) return [];
    const outer = el.getBoundingClientRect();
    const k = el.offsetWidth / outer.width;
    const groups: Stroke[][] = [];
    let previous: Element | null = null;
    for (const span of el.querySelectorAll(".gap")) {
      const strokes = [...span.getClientRects()]
        .filter((r) => r.width > 0)
        .map((r) => penLine(el.offsetLeft + (r.left - outer.left) * k, el.offsetTop + (r.bottom - outer.top) * k - pen.size * 0.18, r.width * k - 8));
      const between = previous && textBetween(previous, span);
      if (between !== null && /^[ \t]*\n[ \t]*$/.test(between)) groups.at(-1)!.push(...strokes);
      else groups.push(strokes);
      previous = span;
    }
    return groups;
  };

  // ---- Pen, finger and mouse ------------------------------------------------

  const drawing = () => tool === "blank" || tool === "draw";
  const fillDrawing = () => editorRef.current?.kind === "fill" && editorRef.current.mode === "draw";

  const endGesture = () => {
    gesture.current = null;
    live.current!.setAttribute("d", "");
    if (!editorRef.current || fillDrawing()) client.setBusy(false);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as Element).closest("textarea, .desk-ui")) return;
    desk.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);

    if (pointers.current.size === 2) {
      endGesture();
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        kind: "pinch", view: view.current,
        mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dist: Math.hypot(a[0] - b[0], a[1] - b[1]),
      };
      return;
    }
    if (pointers.current.size > 2) return;
    if (editorRef.current && !fillDrawing()) {
      // The first tap elsewhere just puts the pen down.
      gesture.current = { kind: "ignore" };
      finish();
      return;
    }
    gesture.current = { kind: "press", from: toPage(e), client: [e.clientX, e.clientY], pointer: e.pointerType };
    if (tool === "erase") eraseAt(toPage(e));
  };

  const eraseAt = (p: Point) => {
    if (!client.canWrite || editorRef.current) return;
    const hit = ownAt(p);
    if (!hit) return;
    // Words and the blanks typed within them go together.
    const textId = hit.type === "blank" && hit.fromText ? hit.fromText : hit.id;
    const gone = itemsNow().filter((i) => i.id === hit.id || i.id === textId || (i.type === "blank" && i.fromText === textId));
    client.commit(gone.map((i) => ({ id: i.id, before: toDraft(i), after: null })));
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    const g = gesture.current;
    if (!g) return;

    if (g.kind === "pinch") {
      const [a, b] = [...pointers.current.values()];
      if (!b) return;
      const r = desk.current!.getBoundingClientRect();
      const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const s = Math.min(MAX_SCALE, Math.max(fit().s * 0.9, (g.view.s * Math.hypot(a[0] - b[0], a[1] - b[1])) / g.dist));
      const px = (g.mid[0] - r.left - g.view.x) / g.view.s;
      const py = (g.mid[1] - r.top - g.view.y) / g.view.s;
      const v = { s, x: mid[0] - r.left - px * s, y: mid[1] - r.top - py * s };
      if (editorRef.current) show(v);
      else userView(v);
      return;
    }

    if (g.kind === "press") {
      const moved = Math.hypot(e.clientX - g.client[0], e.clientY - g.client[1]);
      if (fillDrawing() || drawing()) {
        if (moved < 3) return;
        if (!client.canWrite) return;
        gesture.current = { kind: "stroke", points: [g.from] };
        client.setBusy(true);
      } else if (moved >= TAP) {
        const own = tool === "write" && client.canWrite ? ownAt(g.from) : null;
        if (own && own.type !== "answer") {
          const root = own.type === "blank" && own.fromText ? own.fromText : own.id;
          const together = itemsNow().filter((i) => i.id === root || (i.type === "blank" && i.fromText === root));
          gesture.current = { kind: "move", from: g.from, items: together.map(toDraft) };
          client.setBusy(true);
        } else if (tool !== "erase" && zoomed.current) {
          gesture.current = { kind: "pan", from: g.client, view: view.current };
        } else if (tool !== "erase") {
          gesture.current = { kind: "ignore" };
        } else eraseAt(toPage(e));
      }
    }

    const now = gesture.current;
    if (now?.kind === "stroke") {
      const batch = e.getCoalescedEvents?.() ?? [];
      for (const c of batch.length ? batch : [e]) now.points.push(toPage(c));
      const size = fillDrawing() || tool === "draw" ? DRAW_PEN : BLANK_PEN;
      live.current!.setAttribute("d", strokePath(now.points, size));
    } else if (now?.kind === "pan") {
      userView({ ...now.view, x: now.view.x + e.clientX - now.from[0], y: now.view.y + e.clientY - now.from[1] });
    } else if (now?.kind === "move") {
      const [x, y] = toPage(e);
      const dx = x - now.from[0], dy = y - now.from[1];
      client.write(now.items.map((i) => ({ id: i.id, item: shift(i, dx, dy) })));
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (g?.kind === "pinch") {
      // Wait for both fingers, so the second one lifting doesn't leave a mark.
      gesture.current = pointers.current.size ? { kind: "ignore" } : null;
      return;
    }
    if (g?.kind === "stroke") {
      if (e.type === "pointerup") finishStroke(g.points);
    } else if (g?.kind === "move") {
      // Moved words may wrap differently, so their blanks are found again.
      const words = g.items.find((i) => i.type === "text");
      const redrawn = words ? blanksInText(words.id) : [];
      let n = 0;
      client.commit(g.items.map((before) => {
        const now = find(before.id);
        const after = now ? toDraft(now) : before;
        const strokes = after.type === "blank" && after.fromText ? redrawn[n++] : undefined;
        return { id: before.id, before, after: strokes ? { ...after, strokes } as DraftItem : after };
      }));
    } else if (g?.kind === "press" && e.type === "pointerup") {
      tap(g.from, g.pointer !== "mouse");
    }
    if (pointers.current.size === 0) endGesture();
  };

  const tap = (p: Point, coarse: boolean) => {
    if (!client.canWrite || tool === "erase") return;
    if (fillDrawing()) {
      const e = editorRef.current as Editor & { kind: "fill" };
      if (contains(grow(blankBox(e.blank), 40), p)) finishStroke([p]);
      else finish();
      return;
    }
    if (armed) {
      addBlank(quickShape(armed, p), false);
      onArmed(null);
      return;
    }
    const blank = fillableAt(p, coarse);
    if (blank) return startFill(blank);
    if (p[0] < 0 || p[1] < 0 || p[0] > PAGE_W || p[1] > PAGE_H) return;
    if (tool === "draw") return finishStroke([p]);
    if (tool !== "write") return;
    const own = ownAt(p);
    if (own?.type === "text") return startText(p, own);
    if (own?.type === "blank" && own.fromText) {
      const text = find(own.fromText);
      if (text?.type === "text") return startText(p, text);
    }
    startText(p);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (editorRef.current) return;
    const v = view.current;
    if (!e.ctrlKey && !e.metaKey) {
      if (zoomed.current) userView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
      return;
    }
    const r = desk.current!.getBoundingClientRect();
    const s = Math.min(MAX_SCALE, Math.max(fit().s, v.s * Math.exp(-e.deltaY * 0.005)));
    const cx = e.clientX - r.left, cy = e.clientY - r.top;
    userView({ s, x: cx - ((cx - v.x) / v.s) * s, y: cy - ((cy - v.y) / v.s) * s });
  };

  useEffect(() => {
    const el = desk.current!;
    // Keeps the browser from moving focus out of a text box we have just opened.
    const keepFocus = (e: MouseEvent) => {
      if (!(e.target as Element).closest("textarea, button")) e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("mousedown", keepFocus);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("mousedown", keepFocus);
    };
  });

  // A swap can only wait so long for someone who is still typing. Pausing counts as finishing.
  useEffect(() => {
    if (!session.swapping || !editor) return;
    let timer = setTimeout(finish, 1500);
    const el = area.current;
    const again = () => {
      clearTimeout(timer);
      timer = setTimeout(finish, 1500);
    };
    const limit = setTimeout(finish, 9000);
    el?.addEventListener("input", again);
    return () => {
      clearTimeout(timer);
      clearTimeout(limit);
      el?.removeEventListener("input", again);
    };
  }, [session.swapping, editor]);

  useEffect(() => {
    if (editorRef.current && !client.canWrite && !session.swapping) finish();
  }, [client.canWrite, session.swapping]);

  useEffect(() => {
    // The sheet changed under an open editor, for example after reconnecting.
    if (editorRef.current) {
      clearTimeout(saveTimer.current);
      setEditor(null);
      client.setBusy(false);
      reset(false);
    }
  }, [round]);

  useImperativeHandle(handle, () => ({
    finish,
    addShape: (shape) => client.canWrite && addBlank(quickShape(shape, freeSpot()), false),
    addText: () => client.canWrite && startText([freeSpot()[0], freeSpot()[1] + 34]),
  }));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      e.stopPropagation();
      finish();
      desk.current!.focus();
    }
  };

  const leaving = client.leaving;
  const space = editor?.kind === "fill" ? answerSpace(shapeOf(editor.blank.strokes)) : null;
  const newWords = editor?.kind === "text" && editor.before.length === 0;

  return (
    <div
      ref={desk}
      class={`desk tool-${editor ? (fillDrawing() ? "draw" : "none") : armed ? "place" : tool} ${client.canWrite ? "" : "paused"}`}
      tabIndex={-1}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div ref={world} class="world">
        {leaving && (
          <div key={`round-${leaving.round}`} class="motion departing" onAnimationEnd={(e) => e.target === e.currentTarget && client.doneLeaving()} aria-hidden="true" inert>
            <Sheet view={leaving} />
          </div>
        )}
        <div key={`round-${round}`} class={`motion arriving ${leaving ? "enters" : ""} ${session.offered ? "held-out" : ""}`}>
          <Sheet view={session} hidden={editor?.kind === "fill" ? editor.blank.id : editor?.id} onOpenBlank={client.canWrite ? startFill : undefined} />
          <svg class="marks" viewBox={`0 0 ${PAGE_W} ${PAGE_H}`} aria-hidden="true">
            <path ref={live} fill={pen.ink} />
          </svg>
          {editor && (
            <textarea
              key={editor.id}
              ref={area}
              class={`writing ${editor.kind === "fill" ? "answer" : ""}`}
              style={editor.kind === "text" ? textStyle(editor, pen) : { fontFamily: `"${pen.font}"`, color: pen.ink, left: `${space!.x}px` }}
              aria-label={editor.kind === "text" ? "Write something" : "Your answer"}
              placeholder={newWords ? "Something to finish ____" : undefined}
              readOnly={editor.kind === "fill" && editor.mode === "draw"}
              autocapitalize="sentences"
              enterkeyhint="enter"
              rows={1}
              onInput={onType}
              onKeyDown={onKeyDown}
              onFocus={() => editor.kind === "fill" && editor.mode === "draw" && setFillMode("type")}
            />
          )}
        </div>
      </div>

      {editor && (
        <div class="desk-ui editor-bar">
          {editor.kind === "fill" ? (
            <div class="segmented" role="group" aria-label="Answer by">
              <button aria-pressed={editor.mode === "type"} onClick={() => setFillMode("type")}>Type</button>
              <button aria-pressed={editor.mode === "draw"} onClick={() => setFillMode("draw")}>Draw</button>
            </div>
          ) : (
            <p class="tip"><b>__</b> makes a blank</p>
          )}
          <button class="primary" onClick={finish}>Done</button>
        </div>
      )}
      {canReset && !editor && (
        <button class="desk-ui whole-page" onClick={() => reset()}>Show whole page</button>
      )}
    </div>
  );
}

function shift(item: DraftItem, dx: number, dy: number): DraftItem {
  if (item.type === "text") return { ...item, x: Math.round(Math.max(0, Math.min(item.x + dx, PAGE_W - 200))), y: Math.round(item.y + dy) };
  return { ...item, strokes: item.strokes.map((s) => s.map(([x, y]): Point => [Math.round((x + dx) * 10) / 10, Math.round((y + dy) * 10) / 10])) };
}

function textBetween(a: Element, b: Element): string {
  let text = "";
  for (let n = a.nextSibling; n && n !== b; n = n.nextSibling) text += n.textContent;
  return text;
}
