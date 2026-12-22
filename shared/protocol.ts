/** Everything on a sheet is stored in page units, so it looks the same on every screen. */
export const PAGE_W = 1000;
export const PAGE_H = 1414;

/** The two participants. Slot 0 started the session, slot 1 joined it. */
export type Slot = 0 | 1;
/** A sheet is identified by the participant who started it. */
export type SheetId = Slot;

export type Point = [x: number, y: number];
export type Stroke = Point[];

export type ItemBody =
  | { type: "text"; x: number; y: number; text: string }
  | {
      type: "blank";
      strokes: Stroke[];
      /** The statement this blank belongs to, if any. */
      statementId?: string;
      /** Set when the blank came from underscores typed inside that text. */
      fromText?: string;
    }
  | { type: "drawing"; strokes: Stroke[] }
  | { type: "answer"; blankId: string; text: string; strokes: Stroke[] };

export type Item = ItemBody & {
  id: string;
  author: Slot;
  /** The round it was written in. Anything from an earlier round is set. */
  round: number;
};

/** What a client sends: the server fills in the author. */
export type DraftItem = ItemBody & { id: string };

/** Never says what, or how much, the other participant has written. */
export type Presence = "absent" | "away" | "writing" | "ready";

export type SessionView = {
  you: Slot;
  names: [string, string | null];
  round: number;
  sheet: SheetId;
  items: Item[];
  offered: boolean;
  swapping: boolean;
  them: Presence;
};

export type ClientMessage =
  | { t: "hello"; token: string }
  | { t: "put"; seq: number; round: number; item: DraftItem }
  | { t: "del"; seq: number; round: number; id: string }
  | { t: "offer"; round: number; on: boolean }
  /** Sent once the current stroke or words are finished and saved. */
  | { t: "settled"; round: number };

export type ServerMessage =
  | { t: "welcome"; view: SessionView }
  | { t: "ack"; seq: number; ok: boolean }
  | { t: "presence"; them: Presence; theirName: string | null }
  | { t: "offered"; on: boolean }
  /** Both have offered: finish what you are doing, then send "settled". */
  | { t: "swapping"; round: number }
  | { t: "swapped"; view: SessionView }
  | { t: "item"; item: Item }
  | { t: "error"; code: "unauthorized" };

export const CLOSE_SUPERSEDED = 4001;
export const CLOSE_UNAUTHORIZED = 4003;
export const MAX_NAME = 40;
