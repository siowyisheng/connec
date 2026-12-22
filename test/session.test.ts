import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { ClientMessage, DraftItem, ServerMessage, SessionView } from "../shared/protocol";

const worker = (exports as any).default as Fetcher;
const BASE = "https://fitb.test";

const post = (path: string, body: unknown) =>
  worker.fetch(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body) });

type Sent = ClientMessage extends infer M ? (M extends { seq: number } ? Omit<M, "seq"> : M) : never;

class Client {
  log: ServerMessage[] = [];
  raw = "";
  closed: number | null = null;
  private seq = 0;
  private constructor(private ws: WebSocket) {
    ws.accept();
    ws.addEventListener("message", (e) => {
      this.raw += e.data;
      this.log.push(JSON.parse(e.data as string));
    });
    ws.addEventListener("close", (e) => (this.closed = e.code));
  }
  static async open(id: string, token: string) {
    const res = await worker.fetch(`${BASE}/api/sessions/${id}/ws`, {
      headers: { upgrade: "websocket" },
    });
    const c = new Client(res.webSocket!);
    c.send({ t: "hello", token });
    return c;
  }
  send(m: Sent) {
    const needsSeq = m.t === "put" || m.t === "del";
    this.ws.send(JSON.stringify(needsSeq ? { ...m, seq: ++this.seq } : m));
    return this.seq;
  }
  async wait<T extends ServerMessage["t"]>(t: T, nth = 1) {
    type M = Extract<ServerMessage, { t: T }>;
    for (let i = 0; i < 200; i++) {
      const hit = this.log.filter((m): m is M => m.t === t)[nth - 1];
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no ${t} #${nth}; got ${JSON.stringify(this.log)}`);
  }
  async put(round: number, item: DraftItem) {
    const seq = this.send({ t: "put", round, item });
    return this.acked(seq);
  }
  async acked(seq: number) {
    for (let i = 0; i < 200; i++) {
      const hit = this.log.find((m) => m.t === "ack" && m.seq === seq);
      if (hit?.t === "ack") return hit.ok;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("no ack");
  }
  count(t: ServerMessage["t"]) {
    return this.log.filter((m) => m.t === t).length;
  }
  close() {
    this.ws.close(1000);
  }
}

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const text = (id: string, t: string): DraftItem => ({ id, type: "text", x: 10, y: 10, text: t });
const blank = (id: string): DraftItem => ({ id, type: "blank", strokes: [[[0, 0], [90, 0]]] });
const answer = (id: string, blankId: string, t = "yes"): DraftItem => ({
  id, type: "answer", blankId, text: t, strokes: [],
});

async function pair() {
  const { id, token: a } = await (await post("/api/sessions", { name: "Ana" })).json<any>();
  const { token: b } = await (await post(`/api/sessions/${id}/join`, { name: "Ben" })).json<any>();
  const ana = await Client.open(id, a);
  const ben = await Client.open(id, b);
  await ana.wait("welcome");
  await ben.wait("welcome");
  return { id, a, b, ana, ben };
}

async function swap(ana: Client, ben: Client, round: number): Promise<[SessionView, SessionView]> {
  ana.send({ t: "offer", round, on: true });
  ben.send({ t: "offer", round, on: true });
  await ana.wait("swapping", round + 1);
  await ben.wait("swapping", round + 1);
  ana.send({ t: "settled", round });
  ben.send({ t: "settled", round });
  return [
    (await ana.wait("swapped", round + 1)).view,
    (await ben.wait("swapped", round + 1)).view,
  ];
}

describe("joining", () => {
  it("admits two people and no more", async () => {
    const { id } = await pair();
    expect((await post(`/api/sessions/${id}/join`, { name: "Cat" })).status).toBe(409);
    const invite = await worker.fetch(`${BASE}/api/sessions/${id}/invite`);
    expect(await invite.json()).toEqual({ from: "Ana", full: true });
  });

  it("admits only one of two people joining at once", async () => {
    const { id } = await (await post("/api/sessions", { name: "Ana" })).json<any>();
    const all = await Promise.all(
      ["Ben", "Cat"].map((name) => post(`/api/sessions/${id}/join`, { name })),
    );
    expect(all.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it("turns away unknown sessions, missing names and wrong tokens", async () => {
    expect((await worker.fetch(`${BASE}/api/sessions/${"x".repeat(22)}/invite`)).status).toBe(404);
    expect((await post("/api/sessions", { name: "  " })).status).toBe(400);
    const { id } = await pair();
    const stranger = await Client.open(id, "nope");
    await stranger.wait("error");
    expect(stranger.count("welcome")).toBe(0);
  });
});

describe("swapping", () => {
  it("exchanges the sheets once both have offered", async () => {
    const { ana, ben } = await pair();
    expect(await ana.put(0, text("ana-text-1", "from ana"))).toBe(true);
    expect(await ben.put(0, text("ben-text-1", "from ben"))).toBe(true);
    const [forAna, forBen] = await swap(ana, ben, 0);
    expect(forAna.items.map((i) => i.id)).toEqual(["ben-text-1"]);
    expect(forBen.items.map((i) => i.id)).toEqual(["ana-text-1"]);
    expect([forAna.sheet, forBen.sheet, forAna.round]).toEqual([1, 0, 1]);
  });

  it("never sends the sheet someone isn't holding", async () => {
    const { ana, ben } = await pair();
    await ana.put(0, text("ana-text-1", "SECRET"));
    ana.send({ t: "offer", round: 0, on: true });
    await tick();
    expect(ben.raw).not.toContain("SECRET");
    expect(ben.raw).not.toContain("ana-text-1");
    await swap(ana, ben, 0);
    expect(ben.raw).toContain("SECRET");
  });

  it("swaps exactly once however often the offers are repeated", async () => {
    const { ana, ben } = await pair();
    for (let i = 0; i < 4; i++) {
      ana.send({ t: "offer", round: 0, on: true });
      ben.send({ t: "offer", round: 0, on: true });
    }
    for (const c of [ana, ben]) {
      await c.wait("swapping");
      c.send({ t: "settled", round: 0 });
      c.send({ t: "settled", round: 0 });
    }
    await ana.wait("swapped");
    ana.send({ t: "offer", round: 0, on: true });
    ben.send({ t: "offer", round: 0, on: true });
    await tick();
    expect(ana.count("swapped")).toBe(1);
    expect(ben.count("swapped")).toBe(1);
  });

  it("lets an offer be withdrawn", async () => {
    const { ana, ben } = await pair();
    ana.send({ t: "offer", round: 0, on: true });
    ana.send({ t: "offer", round: 0, on: false });
    await ana.wait("offered", 2);
    ben.send({ t: "offer", round: 0, on: true });
    await tick();
    expect(ben.count("swapping")).toBe(0);
  });

  it("waits for someone who is mid-stroke, and keeps that stroke", async () => {
    const { ana, ben } = await pair();
    ana.send({ t: "offer", round: 0, on: true });
    ben.send({ t: "offer", round: 0, on: true });
    await ana.wait("swapping");
    await ben.wait("swapping");
    ben.send({ t: "settled", round: 0 });
    await tick();
    expect(ben.count("swapped")).toBe(0);
    expect(await ana.put(0, text("ana-last-1", "just in time"))).toBe(true);
    ana.send({ t: "settled", round: 0 });
    expect((await ben.wait("swapped")).view.items.map((i) => i.id)).toEqual(["ana-last-1"]);
  });

  it("works when the two are never online together", async () => {
    const { id, a, b, ana, ben } = await pair();
    ben.close();
    await tick();
    await ana.put(0, text("ana-text-1", "letter"));
    ana.send({ t: "offer", round: 0, on: true });
    await ana.wait("offered");
    ana.close();
    await tick();
    const ben2 = await Client.open(id, b);
    expect((await ben2.wait("welcome")).view.them).toBe("ready");
    ben2.send({ t: "offer", round: 0, on: true });
    await ben2.wait("swapping");
    ben2.send({ t: "settled", round: 0 });
    expect((await ben2.wait("swapped")).view.items).toHaveLength(1);
    ben2.close();
    const ana2 = await Client.open(id, a);
    expect((await ana2.wait("welcome")).view).toMatchObject({ round: 1, sheet: 1, offered: false });
  });

  it("goes ahead if someone disconnects mid-swap, and accepts the work they had not sent", async () => {
    const { id, a, ana, ben } = await pair();
    await ana.put(0, text("ana-text-1", "sent"));
    ana.send({ t: "offer", round: 0, on: true });
    ben.send({ t: "offer", round: 0, on: true });
    await ana.wait("swapping");
    await ben.wait("swapping");
    ben.send({ t: "settled", round: 0 });
    ana.close();
    await ben.wait("swapped");
    const ana2 = await Client.open(id, a);
    await ana2.wait("welcome");
    expect(await ana2.put(0, text("ana-late-1", "late"))).toBe(true);
    expect((await ben.wait("item")).item.id).toBe("ana-late-1");
    // Late ink can add, but not change what is already set.
    expect(await ana2.put(0, text("ana-text-1", "changed"))).toBe(false);
    expect(await ana2.put(0, text("ana-late-1", "changed"))).toBe(false);
  });
});

describe("writing", () => {
  it("sets everything at the swap", async () => {
    const { ana, ben } = await pair();
    await ana.put(0, text("ana-text-1", "one"));
    expect(await ana.put(0, text("ana-text-1", "two"))).toBe(true);
    await swap(ana, ben, 0);
    const [forAna] = await swap(ana, ben, 1);
    expect(await ana.put(2, text("ana-text-1", "three"))).toBe(false);
    await ana.acked(ana.send({ t: "del", round: 2, id: "ana-text-1" }));
    expect(forAna.items[0]).toMatchObject({ text: "two" });
    const [, forBen] = await swap(ana, ben, 2);
    expect(forBen.items[0]).toMatchObject({ id: "ana-text-1", text: "two" });
  });

  it("refuses changes to the other person's work and stale rounds", async () => {
    const { ana, ben } = await pair();
    await ana.put(0, text("ana-text-1", "one"));
    await swap(ana, ben, 0);
    expect(await ben.put(1, text("ana-text-1", "mine now"))).toBe(false);
    expect(await ben.put(0, text("ben-stale-1", "old round"))).toBe(false);
  });

  it("allows one answer per blank, only from the other person", async () => {
    const { ana, ben } = await pair();
    await ana.put(0, blank("ana-blank-1"));
    expect(await ana.put(0, answer("ana-answer-1", "ana-blank-1"))).toBe(false);
    await swap(ana, ben, 0);
    expect(await ben.put(1, answer("ben-answer-1", "ana-blank-1"))).toBe(true);
    expect(await ben.put(1, answer("ben-answer-1", "ana-blank-1", "edited"))).toBe(true);
    expect(await ben.put(1, answer("ben-answer-2", "ana-blank-1"))).toBe(false);
  });

  it("rejects malformed items", async () => {
    const { ana } = await pair();
    expect(await ana.put(0, { id: "bad-item-1", type: "text", x: 1, y: 1 } as any)).toBe(false);
    expect(await ana.put(0, { id: "bad-item-2", type: "blank", strokes: [[["x", 1]]] } as any)).toBe(false);
  });
});

it("lets only the most recent tab write", async () => {
  const { id, a, ana } = await pair();
  const second = await Client.open(id, a);
  await second.wait("welcome");
  await tick();
  expect(ana.closed).toBe(4001);
  expect(await second.put(0, text("tab-two-1", "hi"))).toBe(true);
});
