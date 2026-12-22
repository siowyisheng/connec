import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { MAX_NAME } from "../shared/protocol";
import { go } from "./main";
import { savedSession, savedSessions, saveSession } from "./session";

const NAME = "fitb:name";

function NameForm(props: { action: string; onSubmit: (name: string) => Promise<void> }) {
  const [name, setName] = useState(localStorage.getItem(NAME) ?? "");
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
  const submit = async (e: Event) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || state === "sending") return;
    localStorage.setItem(NAME, trimmed);
    setState("sending");
    try {
      await props.onSubmit(trimmed);
    } catch {
      setState("failed");
    }
  };
  return (
    <form class="name-form" onSubmit={submit}>
      <label for="name">Your name</label>
      <input
        id="name"
        value={name}
        maxLength={MAX_NAME}
        autocomplete="given-name"
        required
        onInput={(e) => setName(e.currentTarget.value)}
      />
      <button class="primary" disabled={state === "sending"}>
        {props.action}
      </button>
      {state === "failed" && (
        <p role="alert">That didn’t go through. Check your connection and try again.</p>
      )}
    </form>
  );
}

async function post<T>(path: string, name: string): Promise<{ status: number; body: T }> {
  const res = await fetch(path, { method: "POST", body: JSON.stringify({ name }) });
  if (!res.ok && res.status !== 409) throw new Error(String(res.status));
  return { status: res.status, body: await res.json() };
}

function Paper({ children }: { children: ComponentChildren }) {
  return (
    <main class="cover">
      <div class="cover-sheet">{children}</div>
    </main>
  );
}

export function Message(props: { title: string; children: ComponentChildren }) {
  return (
    <Paper>
      <h1>{props.title}</h1>
      <p>{props.children}</p>
      <a class="button" href="/">
        Start a sheet
      </a>
    </Paper>
  );
}

export function Home() {
  const recent = savedSessions();
  const start = async (name: string) => {
    const { body } = await post<{ id: string; token: string }>("/api/sessions", name);
    saveSession({ ...body, you: name, them: null, at: Date.now() });
    go(`/s/${body.id}`);
  };
  return (
    <Paper>
      <h1 class="motto">
        I leave a <Space label="space" />, you fill it <em>your way.</em>
      </h1>
      <p>
        Two people, two sheets. Write blanks for each other, swap when you’re both ready, and see
        what comes back.
      </p>
      <NameForm action="Start a sheet" onSubmit={start} />
      {recent.length > 0 && (
        <nav class="recent" aria-label="Your sheets">
          <h2>Pick up where you left off</h2>
          <ul>
            {recent.slice(0, 5).map((s) => (
              <li key={s.id}>
                <a href={`/s/${s.id}`}>
                  <span>{s.them ? `With ${s.them}` : "Waiting for someone to join"}</span>
                  <time>
                    {new Date(s.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                  </time>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </Paper>
  );
}

/** The word sits on a drawn line, as an answer would. */
function Space({ label }: { label: string }) {
  return (
    <span class="motto-blank">
      <em>{label}</em>
      <svg viewBox="0 0 120 8" preserveAspectRatio="none" aria-hidden="true">
        <path d="M2 5C24 2 42 6 62 4s38-1 56 1" />
      </svg>
    </span>
  );
}

export function Join({ id }: { id: string }) {
  const [invite, setInvite] = useState<{ from: string; full: boolean } | "missing" | "failed" | null>(null);
  useEffect(() => {
    if (savedSession(id)) return go(`/s/${id}`, true);
    fetch(`/api/sessions/${id}/invite`)
      .then(async (r) => setInvite(r.ok ? await r.json() : "missing"))
      .catch(() => setInvite("failed"));
  }, [id]);

  if (!invite) return <Paper><p role="status">Opening…</p></Paper>;
  if (invite === "failed") {
    return <Message title="Couldn’t reach the sheet">Check your connection, then open the link again.</Message>;
  }
  if (invite === "missing") {
    return <Message title="This link doesn’t lead anywhere">Ask for it again, or start a sheet of your own.</Message>;
  }
  if (invite.full) {
    return (
      <Message title="Two people are already here">
        If one of them is you, use your private return link or the device you joined on.
      </Message>
    );
  }
  const join = async (name: string) => {
    const { status, body } = await post<{ token: string }>(`/api/sessions/${id}/join`, name);
    if (status === 409) return setInvite({ ...invite, full: true });
    saveSession({ id, token: body.token, you: name, them: invite.from, at: Date.now() });
    go(`/s/${id}`, true);
  };
  return (
    <Paper>
      <h1>{invite.from} is writing you a sheet</h1>
      <p>
        You get one too. Write things for {invite.from} to finish, leave blanks, and swap when you’re
        both ready.
      </p>
      <NameForm action="Open my sheet" onSubmit={join} />
    </Paper>
  );
}
