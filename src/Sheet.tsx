import { memo } from "preact/compat";
import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { PAGE_H, PAGE_W, type Item, type SessionView, type Stroke } from "../shared/protocol";
import {
  type AnswerItem, answerSpace, type BlankItem, boxOf, type Box, describeBlank, fitAnswer, grow,
  LINE_HEIGHT, PENS, shapeOf, strokePath, type TextItem, visibleText,
} from "./ink";

export const BLANK_PEN = 5;
export const DRAW_PEN = 6;

export const textWidth = (x: number) => PAGE_W - 36 - x;

export function textStyle(item: { x: number; y: number }, pen: (typeof PENS)[0]) {
  return {
    left: `${item.x}px`,
    top: `${item.y}px`,
    width: `${textWidth(item.x)}px`,
    font: `${pen.size}px/${LINE_HEIGHT} "${pen.font}"`,
    color: pen.ink,
  };
}

const Ink = memo(({ strokes, size, ink }: { strokes: Stroke[]; size: number; ink: string }) => (
  <path d={strokes.map((s) => strokePath(s, size)).join("")} fill={ink} />
));

function Text({ item }: { item: TextItem }) {
  // Underscores become drawn blanks: keep their space, hide the characters.
  const parts = item.text.split(/(_{2,})/);
  return (
    <div class="writing" data-id={item.id} style={textStyle(item, PENS[item.author])}>
      <span class="words">
        {parts.map((p, i) => (i % 2 ? <span key={i} class="gap" aria-hidden="true">{p}</span> : p))}
      </span>
    </div>
  );
}

function Answer({ item, blank }: { item: AnswerItem; blank: BlankItem }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    fitAnswer(ref.current!, answerSpace(shapeOf(blank.strokes)), item.author);
  }, [item.text, blank, item.author]);
  const pen = PENS[item.author];
  return (
    <div ref={ref} class="writing answer" data-id={item.id} style={{ fontFamily: `"${pen.font}"`, color: pen.ink }}>
      <span class="words">{item.text}</span>
    </div>
  );
}

const place = (b: Box) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });

/** The area that belongs to a blank: its lines plus the space above them for writing. */
export function blankBox(blank: BlankItem): Box {
  const shape = shapeOf(blank.strokes);
  if (shape.kind === "area") return shape.box;
  return { x: shape.box.x, y: shape.box.y - 46, w: shape.box.w, h: shape.box.h + 58 };
}

type Props = {
  view: SessionView;
  /** Items being edited are drawn by the editor instead. */
  hidden?: string | null;
  onOpenBlank?: (blank: BlankItem) => void;
};

/** One sheet, drawn in page units. Display only: the desk around it handles the pen. */
export const Sheet = memo(function Sheet({ view, hidden, onOpenBlank }: Props) {
  const { items, you, round, names, sheet } = view;
  const { blanks, answers, readingOrder } = useMemo(() => {
    const blanks = new Map(
      items.filter((i): i is BlankItem => i.type === "blank").map((b) => [b.id, b]),
    );
    const answers = new Map(
      items.filter((i): i is AnswerItem => i.type === "answer").map((a) => [a.blankId, a]),
    );
    const top = (i: TextItem | BlankItem) => (i.type === "text" ? i.y : boxOf(i.strokes).y - 30);
    const readingOrder = items
      .filter((i): i is TextItem | BlankItem => i.type === "text" || i.type === "blank")
      .sort((a, b) => top(a) - top(b));
    return { blanks, answers, readingOrder };
  }, [items]);

  const isNew = (i: Item) => i.author !== you && i.round === round - 1;
  const nameOf = (i: Item) => (i.author === you ? "You" : names[i.author]);
  const statementOf = (b: BlankItem) => {
    const text = items.find((i): i is TextItem => i.type === "text" && i.id === b.statementId);
    return text ? `“${visibleText(text.text)}”, ` : "";
  };

  return (
    <article class="page" style={{ width: `${PAGE_W}px`, height: `${PAGE_H}px` }} aria-label={`${sheet === you ? "Your" : `${names[sheet]}’s`} sheet`}>
      <p class="page-name">{names[sheet]}’s sheet</p>

      {items.map((i) => {
        if (i.type === "blank") {
          const open = i.author !== you && !answers.has(i.id) && hidden !== i.id;
          return open && <div key={i.id} class="wash waiting" style={{ ...place(grow(blankBox(i), 8, 2)), background: PENS[i.author].wash }} />;
        }
        if (i.type === "drawing" && isNew(i)) {
          return <div key={i.id} class="wash fresh" style={{ ...place(grow(boxOf(i.strokes), 14)), background: PENS[i.author].wash }} />;
        }
        if (i.type === "answer" && isNew(i) && blanks.has(i.blankId)) {
          return <div key={i.id} class="wash fresh" style={{ ...place(grow(blankBox(blanks.get(i.blankId)!), 8, 2)), background: PENS[i.author].wash }} />;
        }
        return null;
      })}

      <svg class="marks" viewBox={`0 0 ${PAGE_W} ${PAGE_H}`} aria-hidden="true">
        {items.map((i) =>
          i.type === "text" ? null : (
            <Ink key={i.id} strokes={i.strokes} size={i.type === "blank" ? BLANK_PEN : DRAW_PEN} ink={PENS[i.author].ink} />
          ),
        )}
      </svg>

      {readingOrder.map((i) => {
        if (i.type === "text") return i.id !== hidden && <Text key={i.id} item={i} />;
        const answer = answers.get(i.id);
        const canFill = i.author !== you && (!answer || (answer.author === you && answer.round === round));
        const said = answer && [answer.text, answer.strokes.length > 0 && "a drawing"].filter(Boolean).join(" and ");
        const label = `${nameOf(i)}: ${statementOf(i)}blank, ${describeBlank(i)}. ${
          answer ? `${nameOf(answer)} answered: ${said}` : canFill ? "Fill it in" : "Not answered yet"
        }`;
        return (
          <div key={i.id}>
            {canFill && onOpenBlank ? (
              <button class="blank-hit" style={place(blankBox(i))} aria-label={label}
                // Pointer taps are handled by the desk; this is the keyboard and screen reader route.
                onClick={(e) => e.detail === 0 && onOpenBlank(i)} />
            ) : (
              <span class="sr-only">{label}</span>
            )}
            {answer?.text && hidden !== i.id && <div aria-hidden="true"><Answer item={answer} blank={i} /></div>}
          </div>
        );
      })}
    </article>
  );
});
