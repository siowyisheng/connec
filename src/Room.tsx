import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import type { SessionView } from "../shared/protocol";
import { Desk, type DeskHandle, type Tool } from "./Desk";
import { Message } from "./Home";
import {
  BlankIcon, DrawIcon, EraseIcon, LinkIcon, RedoIcon, ShapeIcon, SwapIcon, UndoIcon, WriteIcon,
} from "./icons";
import { loadPens, type QuickShape } from "./ink";
import { SessionClient, saveSession, type SavedSession } from "./session";

const TOOLS: { id: Tool; label: string; key: string; Icon: () => preact.JSX.Element }[] = [
  { id: "write", label: "Write", key: "w", Icon: WriteIcon },
  { id: "blank", label: "Blank", key: "b", Icon: BlankIcon },
  { id: "draw", label: "Draw", key: "d", Icon: DrawIcon },
  { id: "erase", label: "Erase", key: "e", Icon: EraseIcon },
];
const SHAPES: { id: QuickShape; label: string }[] = [
  { id: "short", label: "Short line" },
  { id: "long", label: "Long line" },
  { id: "stack", label: "Stack of lines" },
  { id: "box", label: "Box" },
];
const TOLD = "fitb:told-permanent";

export function Room({ saved }: { saved: SavedSession }) {
  const [, update] = useReducer((n: number) => n + 1, 0);
  const [client, setClient] = useState<SessionClient | null>(null);
  const [fontsReady, setFontsReady] = useState(false);

  useEffect(() => {
    // Writing is measured on screen, so the pens must be ready first.
    void loadPens().finally(() => setFontsReady(true));
    const c = new SessionClient(saved.id, saved.token);
    setClient(c);
    const off = c.subscribe(() => update(0));
    return () => {
      off();
      c.stop();
    };
  }, []);

  const view = client?.view;
  const them = view?.names[view.you === 0 ? 1 : 0] ?? null;
  useEffect(() => {
    if (view) saveSession({ ...saved, you: view.names[view.you]!, them, at: Date.now() });
  }, [them, view?.round]);

  if (client?.connection === "unauthorized") {
    return <Message title="This link no longer opens a sheet">Ask for a new invite, or start a sheet of your own.</Message>;
  }
  if (!client || !view || !fontsReady) {
    return <main class="loading"><p role="status">{client?.connection === "lost" ? "Can’t connect. Trying again…" : "Getting your sheet…"}</p></main>;
  }
  return <Table client={client} view={view} them={them} saved={saved} />;
}

function status(view: SessionView, them: string | null): string {
  if (view.swapping) return "Swapping…";
  if (view.them === "absent") return "Waiting for someone to join";
  return `${them} is ${{ away: "away", writing: "writing", ready: "ready to swap" }[view.them]}`;
}

function Table({ client, view, them, saved }: { client: SessionClient; view: SessionView; them: string | null; saved: SavedSession }) {
  const [tool, setTool] = useState<Tool>("write");
  const [armed, setArmed] = useState<QuickShape | null>(null);
  const [editing, setEditing] = useState(false);
  const [inviting, setInviting] = useState(view.them === "absent" && view.items.length === 0);
  const [warning, setWarning] = useState(false);
  const desk = useRef<DeskHandle>(null);
  const absent = view.them === "absent";

  useViewportHeight();

  const choose = (t: Tool) => {
    desk.current?.finish();
    setArmed(null);
    setTool(t);
  };
  const offer = () => {
    desk.current?.finish();
    if (view.offered) return client.offer(false);
    if (view.round === 0 && !localStorage.getItem(`${TOLD}:${saved.id}`)) return setWarning(true);
    client.offer(true);
  };
  const confirmOffer = () => {
    localStorage.setItem(`${TOLD}:${saved.id}`, "1");
    setWarning(false);
    client.offer(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element).closest("textarea, input, dialog")) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) client.redo();
        else client.undo();
      } else if (mod || e.altKey) {
        return;
      } else if (key === "n") {
        e.preventDefault();
        choose("write");
        desk.current?.addText();
      } else if (key === "escape") {
        setArmed(null);
      } else {
        const t = TOOLS.find((o) => o.key === key);
        if (t) choose(t.id);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const { connection } = client;
  const banner =
    connection === "lost"
      ? view.offered
        ? "Reconnecting. Writing is paused, because your sheet may be about to swap."
        : "Reconnecting. You can keep writing."
      : null;

  return (
    <main class={`room ${editing ? "is-editing" : ""}`}>
      <header class="top">
        <a class="home" href="/" aria-label="Home">FITB</a>
        <p class={`presence is-${view.them}`} role="status">
          <span class="dot" aria-hidden="true" />
          {status(view, them)}
        </p>
        <button class="quiet" onClick={() => setInviting(true)}>
          <LinkIcon />
          <span>{absent ? "Invite" : "Links"}</span>
        </button>
      </header>

      <Desk client={client} tool={tool} armed={armed} onArmed={setArmed} onEditing={setEditing} handle={desk} />
      {banner && <p class="banner" role="status">{banner}</p>}

      <div class="tools" role="toolbar" aria-label="Pens">
        {tool === "blank" && (
          <div class="shapes" role="group" aria-label="Quick shapes">
            <p>{armed ? "Tap where it goes" : "Draw any shape, or pick one"}</p>
            <div>
              {SHAPES.map((s) => (
                <button key={s.id} aria-pressed={armed === s.id} aria-label={s.label} title={s.label}
                  // From the keyboard there is nowhere to tap, so it goes straight on the page.
                  onClick={(e) => e.detail === 0 ? desk.current?.addShape(s.id) : setArmed(armed === s.id ? null : s.id)}>
                  <ShapeIcon shape={s.id} />
                </button>
              ))}
            </div>
          </div>
        )}
        {TOOLS.map(({ id, label, key, Icon }) => (
          <button key={id} aria-pressed={tool === id} title={`${label} (${key.toUpperCase()})`}
            onClick={(e) => {
              choose(id);
              if (id === "write" && e.detail === 0) desk.current?.addText();
            }}>
            <Icon />
            <span>{label}</span>
          </button>
        ))}
        <span class="divider" />
        <button onClick={() => client.undo()} disabled={!client.canUndo || !client.canWrite} title="Undo">
          <UndoIcon /><span>Undo</span>
        </button>
        <button class="redo" onClick={() => client.redo()} disabled={!client.canRedo || !client.canWrite} title="Redo">
          <RedoIcon /><span>Redo</span>
        </button>
      </div>

      <footer class="swap">
        {absent ? (
          <button class="primary" onClick={() => setInviting(true)}><LinkIcon />Invite someone</button>
        ) : (
          <>
            <button class={`primary ${view.them === "ready" && !view.offered ? "is-wanted" : ""} ${view.offered ? "is-offered" : ""}`}
              onClick={offer} disabled={view.swapping || connection !== "open"}>
              <SwapIcon />
              {view.swapping ? "Swapping…" : view.offered ? "Take back offer" : view.them === "ready" ? "Swap now" : "Offer to swap"}
            </button>
            <p>
              {view.offered
                ? `Your sheet is held out. You can keep writing until ${them} swaps.`
                : view.them === "ready"
                  ? `${them} is holding out a sheet for you.`
                  : `Sheets change hands when you’ve both offered.`}
            </p>
          </>
        )}
      </footer>

      {inviting && <Links saved={saved} absent={absent} onClose={() => setInviting(false)} />}
      {warning && (
        <Dialog onClose={() => setWarning(false)} title="Ready to swap?">
          <p>Once your sheets swap, everything on them stays for good. Nothing can be changed or removed.</p>
          <div class="actions">
            <button class="secondary" onClick={() => setWarning(false)}>Keep writing</button>
            <button class="primary" onClick={confirmOffer}>Offer to swap</button>
          </div>
        </Dialog>
      )}
      {connection === "superseded" && (
        <Dialog title="Open in another tab" onClose={() => client.takeOver()}>
          <p>You can only write in one place at a time.</p>
          <div class="actions"><button class="primary" onClick={() => client.takeOver()}>Use it here</button></div>
        </Dialog>
      )}
    </main>
  );
}

function Dialog(props: { title: string; onClose: () => void; children: preact.ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current!.showModal(), []);
  return (
    <dialog ref={ref} aria-label={props.title} onClose={props.onClose}
      onClick={(e) => e.target === ref.current && props.onClose()}>
      <div class="dialog-body">
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </dialog>
  );
}

function Links({ saved, absent, onClose }: { saved: SavedSession; absent: boolean; onClose: () => void }) {
  const invite = `${location.origin}/j/${saved.id}`;
  const back = `${location.origin}/s/${saved.id}#${saved.token}`;
  const share = "share" in navigator && matchMedia("(pointer: coarse)").matches;
  return (
    <Dialog title={absent ? "Invite someone" : "Your links"} onClose={onClose}>
      {absent && (
        <>
          <p>Send this to one person. You can start writing before they arrive.</p>
          <div class="actions">
            {share && (
              <button class="primary" onClick={() => void navigator.share({ url: invite, title: "I’m writing you a sheet" }).catch(() => {})}>
                Share link
              </button>
            )}
            <Copy text={invite} label="Copy invite link" primary={!share} />
          </div>
        </>
      )}
      <p class={absent ? "aside" : ""}>
        Your private return link opens your side on any device. Keep it to yourself.
      </p>
      <div class="actions">
        <Copy text={back} label="Copy return link" />
        <button class="secondary" onClick={onClose}>{absent ? "Start writing" : "Close"}</button>
      </div>
    </Dialog>
  );
}

function Copy({ text, label, primary }: { text: string; label: string; primary?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = () => navigator.clipboard.writeText(text).then(() => setState("copied"), () => setState("failed"));
  return (
    <>
      <button class={primary ? "primary" : "secondary"} onClick={copy} aria-live="polite">
        {state === "copied" ? "Copied" : label}
      </button>
      {state === "failed" && <input class="copy-text" readOnly value={text} aria-label={label} onFocus={(e) => e.currentTarget.select()} />}
    </>
  );
}

/** Keeps the room above the on-screen keyboard. */
function useViewportHeight(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement.style;
    const apply = () => {
      if (vv.scale > 1.01) return;
      root.setProperty("--room-h", `${vv.height}px`);
      root.setProperty("--room-y", `${vv.offsetTop}px`);
    };
    apply();
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    return () => {
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      root.removeProperty("--room-h");
      root.removeProperty("--room-y");
    };
  }, []);
}
