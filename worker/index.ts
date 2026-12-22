import { MAX_NAME } from "../shared/protocol";
import type { Session } from "./session";

export { Session } from "./session";

interface Env {
  SESSIONS: DurableObjectNamespace<Session>;
}

const ID = /^[A-Za-z0-9_-]{22}$/;

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function readName(request: Request): Promise<string | null> {
  const body = await request.json<{ name?: unknown }>().catch(() => null);
  if (typeof body?.name !== "string") return null;
  return body.name.trim().slice(0, MAX_NAME) || null;
}

export default {
  async fetch(request, env) {
    const [, , resource, id, action] = new URL(request.url).pathname.split("/");
    if (resource !== "sessions") return json({ error: "not_found" }, 404);

    if (!id) {
      if (request.method !== "POST") return json({ error: "method" }, 405);
      const name = await readName(request);
      if (!name) return json({ error: "name_required" }, 400);
      const newId = randomId();
      const token = await env.SESSIONS.getByName(newId).create(name);
      return json({ id: newId, token }, 201);
    }

    if (!ID.test(id)) return json({ error: "not_found" }, 404);
    const session = env.SESSIONS.getByName(id);

    if (action === "invite" && request.method === "GET") {
      const invite = await session.invite();
      return invite ? json(invite) : json({ error: "not_found" }, 404);
    }
    if (action === "join" && request.method === "POST") {
      const name = await readName(request);
      if (!name) return json({ error: "name_required" }, 400);
      const result = await session.join(name);
      if (result === "missing") return json({ error: "not_found" }, 404);
      if (result === "full") return json({ error: "full" }, 409);
      return json(result, 201);
    }
    if (action === "ws") {
      if (request.headers.get("upgrade") !== "websocket") return json({ error: "upgrade" }, 426);
      const origin = request.headers.get("origin");
      if (origin && new URL(origin).host !== new URL(request.url).host) {
        return json({ error: "origin" }, 403);
      }
      return session.fetch(request);
    }
    return json({ error: "not_found" }, 404);
  },
} satisfies ExportedHandler<Env>;
