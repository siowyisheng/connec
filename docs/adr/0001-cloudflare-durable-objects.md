# Run each session as a Cloudflare Durable Object

A swap must happen exactly once, and only a sheet's holder may see or write it. We run each session as its own SQLite-backed Durable Object, which handles that session's requests in order and holds its live connections, so these rules need no cross-server coordination. The cost is lock-in: moving to another host means rewriting the server side.

## Considered Options

- **Render with Postgres**: the owner already has an account, but the free app sleeps when idle, the free database expires after 30 days, and swaps would need explicit locking.
