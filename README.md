# FITB

A web app where two people get to know each other by writing fill-in-the-blanks for one another on two sheets that they swap.

**I leave a space, you fill it your way.**

This is the prototype: join by link, write, draw blanks, fill them, and swap. See [the design](docs/design.md) for what comes next, [the glossary](CONTEXT.md) for the words used in the code, and [docs/adr](docs/adr) for the main decisions.

## Run it

Needs Node 22 or later.

```sh
npm install
npm run preview   # the built app on http://localhost:8787
npm run dev       # the same, plus live reload on http://localhost:5173
```

To play both people on one computer, open the invite link in a private window.

## Put it online

It runs on a free Cloudflare account.

```sh
npx wrangler login
npm run deploy
```

## Test it

```sh
npm test          # server rules and blank shapes
npm run e2e       # two browsers through the whole loop; needs `npm run preview` running and Playwright installed
```

## Where things are

- `worker/session.ts`: one session, and the only authority on who holds which sheet
- `shared/protocol.ts`: what the browser and server say to each other
- `src/session.ts`: saving, undo, reconnecting
- `src/Desk.tsx`: pen, finger, mouse, typing and zoom
- `src/Sheet.tsx`, `src/ink.ts`: how a sheet is drawn, and how blanks are read and filled
