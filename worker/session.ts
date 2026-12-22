import { DurableObject } from "cloudflare:workers";
import {
  CLOSE_SUPERSEDED,
  CLOSE_UNAUTHORIZED,
  type ClientMessage,
  type DraftItem,
  type Item,
  type Presence,
  type ServerMessage,
  type SessionView,
  type SheetId,
  type Slot,
} from "../shared/protocol";
import { parseItem } from "./validate";

/** How long a swap waits for a connected participant to finish a stroke or sentence. */
const SETTLE_MS = 12_000;
const MAX_MESSAGE = 400_000;
const MAX_ITEMS = 3000;

const other = (slot: Slot): Slot => (slot === 0 ? 1 : 0);

/** Kept on the socket, so it survives hibernation. */
type Attachment = { slot: Slot; settledRound: number | null };

type ParticipantRow = {
  slot: Slot;
  name: string;
  offered: number;
  /** A round in which the swap went ahead without this participant confirming their work was saved. */
  late_round: number | null;
};

async function hash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(24))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** One session: two participants, two sheets, and the only authority on who holds which. */
export class Session extends DurableObject {
  private sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // Lets clients notice a dead connection without waking a sleeping session.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // ---- Setting up -------------------------------------------------------

  async create(name: string): Promise<string> {
    const token = newToken();
    const tokenHash = await hash(token);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`
        CREATE TABLE session (round INTEGER NOT NULL, swap_pending INTEGER NOT NULL);
        CREATE TABLE participant (
          slot INTEGER PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL,
          offered INTEGER NOT NULL DEFAULT 0, late_round INTEGER
        );
        CREATE TABLE sheet (id INTEGER PRIMARY KEY, held_by INTEGER NOT NULL);
        CREATE TABLE item (
          id TEXT PRIMARY KEY, sheet INTEGER NOT NULL, author INTEGER NOT NULL,
          round INTEGER NOT NULL, body TEXT NOT NULL
        );
        INSERT INTO session VALUES (0, 0);
        INSERT INTO sheet VALUES (0, 0), (1, 1);
      `);
      this.addParticipant(0, name, tokenHash);
    });
    return token;
  }

  invite(): { from: string; full: boolean } | null {
    if (!this.exists()) return null;
    return { from: this.participant(0)!.name, full: this.participant(1) !== null };
  }

  async join(name: string): Promise<{ token: string } | "missing" | "full"> {
    if (!this.exists()) return "missing";
    const token = newToken();
    const tokenHash = await hash(token);
    // Checked after the await, so two people joining at once can't both get in.
    if (this.participant(1)) return "full";
    this.addParticipant(1, name, tokenHash);
    this.tellPresence(0);
    return { token };
  }

  // ---- Connections ------------------------------------------------------

  override async fetch(): Promise<Response> {
    if (!this.exists()) return new Response(null, { status: 404 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE) return ws.close(1009);
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return ws.close(1007);
    }
    if (msg.t === "hello") return this.hello(ws, msg.token);

    const at = ws.deserializeAttachment() as Attachment | null;
    if (!at) return ws.close(CLOSE_UNAUTHORIZED);
    switch (msg.t) {
      case "put":
        return this.send(ws, { t: "ack", seq: msg.seq, ok: this.put(at.slot, msg.round, msg.item) });
      case "del":
        return this.send(ws, { t: "ack", seq: msg.seq, ok: this.del(at.slot, msg.round, msg.id) });
      case "offer":
        return this.offer(at.slot, msg.round, msg.on === true);
      case "settled":
        ws.serializeAttachment({ ...at, settledRound: msg.round } satisfies Attachment);
        return this.maybeSwap();
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    const at = ws.deserializeAttachment() as Attachment | null;
    ws.serializeAttachment(null);
    if (!at) return;
    this.tellPresence(other(at.slot));
    this.maybeSwap();
  }

  override webSocketError(ws: WebSocket): Promise<void> {
    return this.webSocketClose(ws);
  }

  private async hello(ws: WebSocket, token: unknown): Promise<void> {
    const tokenHash = await hash(String(token));
    const row = this.sql
      .exec<{ slot: Slot }>("SELECT slot FROM participant WHERE token_hash = ?", tokenHash)
      .toArray()[0];
    if (!row) {
      this.send(ws, { t: "error", code: "unauthorized" });
      return ws.close(CLOSE_UNAUTHORIZED);
    }
    // Only the most recent tab can write.
    const previous = this.socket(row.slot);
    if (previous && previous !== ws) {
      previous.serializeAttachment(null);
      previous.close(CLOSE_SUPERSEDED);
    }
    ws.serializeAttachment({ slot: row.slot, settledRound: null } satisfies Attachment);
    this.send(ws, { t: "welcome", view: this.view(row.slot) });
    this.tellPresence(other(row.slot));
  }

  // ---- Writing ----------------------------------------------------------

  private put(slot: Slot, round: number, raw: unknown): boolean {
    const item = parseItem(raw);
    const sheet = this.writableSheet(slot, round);
    if (!item || sheet === null) return false;

    const existing = this.sql
      .exec<{ author: Slot; round: number; sheet: SheetId }>(
        "SELECT author, round, sheet FROM item WHERE id = ?",
        item.id,
      )
      .toArray()[0];
    if (existing) {
      const ownAndUnset = existing.author === slot && existing.round === round;
      // Late ink can be added to a sheet that has moved on, never changed on it.
      if (!ownAndUnset || round !== this.round()) return false;
    } else if (this.countItems(sheet) >= MAX_ITEMS) {
      return false;
    }
    if (item.type === "answer" && !this.canAnswer(slot, sheet, item)) return false;

    const { id, ...body } = item;
    this.sql.exec(
      `INSERT INTO item (id, sheet, author, round, body) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET body = excluded.body`,
      id,
      sheet,
      slot,
      round,
      JSON.stringify(body),
    );
    if (round !== this.round()) {
      this.sendTo(other(slot), { t: "item", item: { ...item, author: slot, round } });
    }
    return true;
  }

  private del(slot: Slot, round: number, id: unknown): boolean {
    if (typeof id !== "string" || round !== this.round()) return false;
    this.sql.exec("DELETE FROM item WHERE id = ? AND author = ? AND round = ?", id, slot, round);
    return true;
  }

  /** The sheet this participant may write on for the given round, if any. */
  private writableSheet(slot: Slot, round: number): SheetId | null {
    const current = this.round();
    if (round === current) return this.heldSheet(slot);
    // Work written before a swap this participant missed still belongs on the sheet they had.
    if (round === current - 1 && this.participant(slot)?.late_round === round) {
      return this.heldSheet(other(slot));
    }
    return null;
  }

  private canAnswer(slot: Slot, sheet: SheetId, answer: DraftItem & { type: "answer" }): boolean {
    const blank = this.sql
      .exec<{ author: Slot; body: string }>(
        "SELECT author, body FROM item WHERE id = ? AND sheet = ?",
        answer.blankId,
        sheet,
      )
      .toArray()[0];
    if (!blank || blank.author === slot || JSON.parse(blank.body).type !== "blank") return false;
    const answers = this.sql
      .exec(
        `SELECT 1 FROM item WHERE sheet = ? AND id != ?
         AND json_extract(body, '$.type') = 'answer' AND json_extract(body, '$.blankId') = ?`,
        sheet,
        answer.id,
        answer.blankId,
      )
      .toArray();
    return answers.length === 0;
  }

  // ---- Swapping ---------------------------------------------------------

  private offer(slot: Slot, round: number, on: boolean): void {
    // A repeated or delayed offer for an earlier round must not count towards this one.
    if (round !== this.round() || this.swapPending() || !this.participant(1)) return;
    this.sql.exec("UPDATE participant SET offered = ? WHERE slot = ?", on ? 1 : 0, slot);
    this.sendTo(slot, { t: "offered", on });
    this.tellPresence(other(slot));

    if (this.participant(0)!.offered && this.participant(1)!.offered) {
      this.sql.exec("UPDATE session SET swap_pending = 1");
      for (const s of [0, 1] as const) this.sendTo(s, { t: "swapping", round });
      void this.ctx.storage.setAlarm(Date.now() + SETTLE_MS);
      this.maybeSwap();
    }
  }

  override async alarm(): Promise<void> {
    if (this.swapPending()) this.swap();
  }

  /** Swaps once everyone who is connected has finished what they were writing. */
  private maybeSwap(): void {
    if (!this.swapPending()) return;
    const round = this.round();
    const waiting = ([0, 1] as const).some((slot) => {
      const ws = this.socket(slot);
      return ws !== null && !this.isSettled(ws, round);
    });
    if (!waiting) this.swap();
  }

  private isSettled(ws: WebSocket, round: number): boolean {
    return (ws.deserializeAttachment() as Attachment).settledRound === round;
  }

  private swap(): void {
    const round = this.round();
    this.ctx.storage.transactionSync(() => {
      for (const slot of [0, 1] as const) {
        const ws = this.socket(slot);
        const late = ws && this.isSettled(ws, round) ? null : round;
        this.sql.exec("UPDATE participant SET offered = 0, late_round = ? WHERE slot = ?", late, slot);
      }
      this.sql.exec("UPDATE sheet SET held_by = 1 - held_by");
      this.sql.exec("UPDATE session SET round = round + 1, swap_pending = 0");
    });
    void this.ctx.storage.deleteAlarm();
    for (const slot of [0, 1] as const) {
      this.sendTo(slot, { t: "swapped", view: this.view(slot) });
    }
  }

  // ---- Reading ----------------------------------------------------------

  /** Everything a participant may know. Never includes the sheet they are not holding. */
  private view(slot: Slot): SessionView {
    const sheet = this.heldSheet(slot);
    const items = this.sql
      .exec<{ id: string; author: Slot; round: number; body: string }>(
        "SELECT id, author, round, body FROM item WHERE sheet = ? ORDER BY round, rowid",
        sheet,
      )
      .toArray()
      .map(({ body, ...rest }) => ({ ...JSON.parse(body), ...rest }) as Item);
    return {
      you: slot,
      names: [this.participant(0)!.name, this.participant(1)?.name ?? null],
      round: this.round(),
      sheet,
      items,
      offered: this.participant(slot)!.offered === 1,
      swapping: this.swapPending(),
      them: this.presence(other(slot)),
    };
  }

  private presence(slot: Slot): Presence {
    const p = this.participant(slot);
    if (!p) return "absent";
    if (p.offered) return "ready";
    return this.socket(slot) ? "writing" : "away";
  }

  private tellPresence(to: Slot): void {
    const them = other(to);
    this.sendTo(to, {
      t: "presence",
      them: this.presence(them),
      theirName: this.participant(them)?.name ?? null,
    });
  }

  private exists(): boolean {
    return (
      this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session'").toArray()
        .length > 0
    );
  }

  private addParticipant(slot: Slot, name: string, tokenHash: string): void {
    this.sql.exec(
      "INSERT INTO participant (slot, name, token_hash) VALUES (?, ?, ?)",
      slot,
      name,
      tokenHash,
    );
  }

  private participant(slot: Slot): ParticipantRow | null {
    return (
      this.sql
        .exec<ParticipantRow>(
          "SELECT slot, name, offered, late_round FROM participant WHERE slot = ?",
          slot,
        )
        .toArray()[0] ?? null
    );
  }

  private round(): number {
    return this.sql.exec<{ round: number }>("SELECT round FROM session").one().round;
  }

  private swapPending(): boolean {
    return this.sql.exec<{ p: number }>("SELECT swap_pending AS p FROM session").one().p === 1;
  }

  private heldSheet(slot: Slot): SheetId {
    return this.sql.exec<{ id: SheetId }>("SELECT id FROM sheet WHERE held_by = ?", slot).one().id;
  }

  private countItems(sheet: SheetId): number {
    return this.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM item WHERE sheet = ?", sheet)
      .one().n;
  }

  private socket(slot: Slot): WebSocket | null {
    return (
      this.ctx
        .getWebSockets()
        .find(
          (ws) =>
            ws.readyState === WebSocket.OPEN &&
            (ws.deserializeAttachment() as Attachment | null)?.slot === slot,
        ) ?? null
    );
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // The socket is already gone; webSocketClose handles the rest.
    }
  }

  private sendTo(slot: Slot, msg: ServerMessage): void {
    const ws = this.socket(slot);
    if (ws) this.send(ws, msg);
  }
}
