import {
  CLOSE_SUPERSEDED,
  CLOSE_UNAUTHORIZED,
  type ClientMessage,
  type DraftItem,
  type Item,
  type ServerMessage,
  type SessionView,
} from "../shared/protocol";

/** One reversible edit: what an item was before and after. Null means it wasn't there. */
export type Change = { id: string; before: DraftItem | null; after: DraftItem | null };
type Op = { seq: number; round: number; id: string; item: DraftItem | null };
export type Connection = "connecting" | "open" | "lost" | "superseded" | "unauthorized";

export type SavedSession = { id: string; token: string; you: string; them: string | null; at: number };

const LIST = "fitb:sessions";

export function savedSessions(): SavedSession[] {
  try {
    return JSON.parse(localStorage.getItem(LIST) ?? "[]");
  } catch {
    return [];
  }
}
export const savedSession = (id: string) => savedSessions().find((s) => s.id === id);
export function saveSession(s: SavedSession): void {
  const rest = savedSessions().filter((o) => o.id !== s.id);
  localStorage.setItem(LIST, JSON.stringify([s, ...rest].slice(0, 50)));
}

const HEARTBEAT = 20_000;

/** The client's side of a session: shows edits at once, saves them, and survives a dropped connection. */
export class SessionClient {
  view: SessionView | null = null;
  connection: Connection = "connecting";
  /** The sheet that just left, kept briefly so the swap can be shown. */
  leaving: SessionView | null = null;

  private ws: WebSocket | null = null;
  private listeners = new Set<() => void>();
  private pending = new Map<string, Op>();
  private seq = 0;
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  private busy = false;
  private settledRound = -1;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private lastHeard = 0;
  private stopped = false;
  private pendingKey: string;

  constructor(
    readonly id: string,
    private token: string,
  ) {
    this.pendingKey = `fitb:pending:${id}`;
    try {
      const saved: Op[] = JSON.parse(localStorage.getItem(this.pendingKey) ?? "[]");
      for (const op of saved) this.pending.set(op.id, { ...op, seq: ++this.seq });
    } catch {
      // Nothing usable was stored.
    }
    this.connect();
    addEventListener("online", this.wake);
    document.addEventListener("visibilitychange", this.wake);
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.heartbeat);
    removeEventListener("online", this.wake);
    document.removeEventListener("visibilitychange", this.wake);
    this.ws?.close();
  }

  /**
   * Writing stops while a swap is under way. It also stops if the connection drops with an
   * offer up, because the sheet could change hands without us knowing.
   */
  get canWrite(): boolean {
    const v = this.view;
    if (!v || v.swapping) return false;
    if (this.connection === "superseded" || this.connection === "unauthorized") return false;
    return this.connection === "open" || !v.offered;
  }
  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // ---- Editing ----------------------------------------------------------

  /** Applies edits and makes them undoable as one step. */
  commit(changes: Change[]): void {
    const real = changes.filter((c) => JSON.stringify(c.before) !== JSON.stringify(c.after));
    this.write(changes.map((c) => ({ id: c.id, item: c.after })));
    if (real.length > 0) {
      this.undoStack.push(real);
      this.redoStack = [];
      this.changed();
    }
  }

  /** Saves work in progress, without adding an undo step. */
  write(edits: { id: string; item: DraftItem | null }[]): void {
    const view = this.view;
    if (!view) return;
    let items = view.items;
    for (const { id, item } of edits) {
      items = overlay(items, id, item && { ...item, author: view.you, round: view.round });
      const op: Op = { seq: ++this.seq, round: view.round, id, item };
      this.pending.set(id, op);
      this.sendOp(op);
    }
    this.view = { ...view, items };
    this.savePending();
    this.changed();
  }

  undo(): void {
    this.step(this.undoStack, this.redoStack, (c) => c.before);
  }
  redo(): void {
    this.step(this.redoStack, this.undoStack, (c) => c.after);
  }
  private step(from: Change[][], to: Change[][], pick: (c: Change) => DraftItem | null): void {
    if (!this.canWrite) return;
    const changes = from.pop();
    if (!changes) return;
    to.push(changes);
    this.write(changes.map((c) => ({ id: c.id, item: pick(c) })));
  }

  /** Tells the session that a stroke or some words are unfinished, so a swap should wait. */
  setBusy(busy: boolean): void {
    this.busy = busy;
    this.settle();
  }

  offer(on: boolean): void {
    if (this.view) this.send({ t: "offer", round: this.view.round, on });
  }

  takeOver(): void {
    this.connection = "connecting";
    this.changed();
    this.connect();
  }

  doneLeaving(): void {
    this.leaving = null;
    this.changed();
  }

  // ---- Connection -------------------------------------------------------

  private wake = (): void => {
    if (document.visibilityState !== "visible") return;
    if (this.connection === "lost") this.connect();
    else if (this.connection === "open") this.ping();
  };

  private connect(): void {
    clearTimeout(this.retry);
    if (this.stopped) return;
    const old = this.ws;
    this.ws = null;
    old?.close();
    const url = new URL(`/api/sessions/${this.id}/ws`, location.href);
    url.protocol = url.protocol.replace("http", "ws");
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => this.send({ t: "hello", token: this.token });
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      this.lastHeard = Date.now();
      if (e.data !== "pong") this.receive(JSON.parse(e.data));
    };
    ws.onclose = (e) => {
      if (ws === this.ws) this.lost(e.code);
    };
    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => this.ping(), HEARTBEAT);
  }

  private ping(): void {
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN) return;
    const sent = Date.now();
    ws.send("ping");
    setTimeout(() => {
      if (ws === this.ws && this.lastHeard < sent) this.lost(1006);
    }, 6000);
  }

  private lost(code: number): void {
    const old = this.ws;
    this.ws = null;
    old?.close();
    clearInterval(this.heartbeat);
    if (this.stopped) return;
    if (code === CLOSE_SUPERSEDED) this.connection = "superseded";
    else if (code === CLOSE_UNAUTHORIZED) this.connection = "unauthorized";
    else {
      this.connection = "lost";
      const wait = Math.min(8000, 400 * 2 ** this.attempts++);
      this.retry = setTimeout(() => this.connect(), wait);
    }
    this.changed();
  }

  private receive(msg: ServerMessage): void {
    switch (msg.t) {
      case "welcome": {
        this.connection = "open";
        this.attempts = 0;
        const missedSwap = this.view !== null && this.view.round !== msg.view.round;
        this.arrive(msg.view, missedSwap);
        break;
      }
      case "swapped":
        this.arrive(msg.view, true);
        break;
      case "ack": {
        for (const [id, op] of this.pending) if (op.seq === msg.seq) this.pending.delete(id);
        this.savePending();
        this.settle();
        return;
      }
      case "presence":
        this.patch((v) => ({
          them: msg.them,
          names: v.you === 0 ? [v.names[0], msg.theirName] : v.names,
        }));
        break;
      case "offered":
        this.patch(() => ({ offered: msg.on }));
        break;
      case "swapping":
        this.patch(() => ({ swapping: true }));
        this.settle();
        break;
      case "item":
        this.patch((v) => ({ items: overlay(v.items, msg.item.id, msg.item) }));
        break;
      case "error":
        this.lost(CLOSE_UNAUTHORIZED);
        return;
    }
    this.changed();
  }

  private patch(fn: (v: SessionView) => Partial<SessionView>): void {
    if (this.view) this.view = { ...this.view, ...fn(this.view) };
  }

  private arrive(view: SessionView, swapped: boolean): void {
    if (swapped) {
      this.leaving = this.view;
      this.undoStack = [];
      this.redoStack = [];
    }
    let items = view.items;
    for (const op of this.pending.values()) {
      if (op.round === view.round) {
        items = overlay(items, op.id, op.item && { ...op.item, author: view.you, round: view.round });
      }
      // Older ones still go: the server places them on the sheet that has moved on.
      this.sendOp(op);
    }
    this.view = { ...view, items };
    this.settledRound = -1;
    this.settle();
  }

  /** Lets a swap go ahead once nothing here is unfinished or unsaved. */
  private settle(): void {
    const v = this.view;
    if (!v?.swapping || this.busy || this.settledRound === v.round) return;
    if ([...this.pending.values()].some((op) => op.round === v.round)) return;
    this.settledRound = v.round;
    this.send({ t: "settled", round: v.round });
  }

  private sendOp(op: Op): void {
    const { seq, round, id, item } = op;
    this.send(item ? { t: "put", seq, round, item } : { t: "del", seq, round, id });
  }

  private send(msg: ClientMessage): void {
    const ready = msg.t === "hello" || this.connection === "open";
    if (ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private savePending(): void {
    if (this.pending.size === 0) localStorage.removeItem(this.pendingKey);
    else localStorage.setItem(this.pendingKey, JSON.stringify([...this.pending.values()]));
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }
}

function overlay(items: Item[], id: string, item: Item | null): Item[] {
  if (!item) return items.filter((i) => i.id !== id);
  const at = items.findIndex((i) => i.id === id);
  return at < 0 ? [...items, item] : items.with(at, item);
}

export function toDraft(item: Item): DraftItem {
  const { author: _author, round: _round, ...draft } = item;
  return draft as DraftItem;
}
