# FITB design

The agreed design for the first version. It replaces the "FITB web app handoff" doc wherever the two differ. Terms are defined in [CONTEXT.md](../CONTEXT.md).

**I leave a space, you fill it your way.**

## Audience and scope

- The first version is for the owner and a few people they know. It should not need a rewrite for a public launch.
- The interface must be excellent on both phone and desktop.
- Included: link invite with no account, two sheets, live or hours-apart use, replies, originals and copies, a shelf on the device, and PDF and image downloads.
- Not included: email of any kind, accounts, end-to-end encryption, AI-written prompts, matching, scores, relationship labels and groups.

## Session flow

1. **Start.** One person starts a session, gives a name and shares a link. They can write before the other arrives. The link admits one other person. Each participant gets a private return link.
2. **Write.** Both write during the same round, each on the sheet they hold.
3. **Offer and swap.** Either can offer, keep writing, or withdraw. When both have offered, the sheets change hands at once. The first to offer can be away when this happens.
4. **Answer, reply, add.** Each person answers what they like, replies to answers and replies, and adds new prompts. Any prompt can be left unanswered without explanation.
5. **Suggest a last round for new blanks.** The other person agrees or just keeps writing. A suggestion can be withdrawn until it is agreed; after that it is final.
6. **Closing round.** After the next swap, people can only answer and reply.
7. **Close.** When both are done, the originals and copies are revealed together, including what was written in the closing round.

### Leaving early

- Either person can leave at any time, which ends the session. Going quiet never does; nothing expires.
- Each gets the original of the other's sheet and a copy of their own. Neither sees what the other wrote since the last swap, but each person's own version keeps their own writing.
- If no swap has happened, each keeps only their own sheet.
- The app explains this before the person confirms.

## Rules

- Only the holder can see or write on a sheet. Contents of the other sheet are never sent, even as hidden data.
- Everyone can edit or erase their own work until the swap. Then everything is set, permanently. People are told before their first swap.
- Nobody can change the other person's work.
- A blank suggests an answer but never limits it.
- If the connection drops while an offer is up, writing pauses until it returns. With no offer up, offline writing is safe and syncs later.
- A swap waits for a stroke or text entry in progress.
- Each sheet is one page. A full page prompts the pair to finish or start new sheets.

## Sheet and tools

- Fixed portrait A-series page, with positions in page units and drawings as vectors, so it looks the same everywhere.
- **Write:** tap or click anywhere and type. Each person has their own ink color and handwriting-style font.
- **Blank:** draw any shape, or type underscores to make one. Quick shapes are a short line, long line, stack of lines and box. Drawn strokes stay as drawn.
- **Draw:** freehand anywhere, including over the other person's work.
- Typed text shifts slightly to avoid covering existing words.
- The app guesses which statement and blanks form a prompt from how close they are. The author can correct it. A blank can stand alone.
- Tapping a blank zooms to it and offers typing or drawing, preselected from its shape. Long answers may spill over but stay readable.
- Tapping an answer or reply opens a text field for a reply. Drawing is a secondary option. Replies appear small beside what they respond to, joined by a thin hand-drawn line, and can be moved until the swap. They never contain blanks; a related blank is added separately.
- A quiet "Stuck?" control suggests statements from a fixed list. The person still draws the blank.

## Look and feel

- Quiet stationery: warm off-white page, two rich inks, few visible controls and no heavy paper texture.
- Desktop: page centered on a calm desk with tools beside it, and full keyboard use. Phone: page fills the width with tools within thumb reach.
- The swap is the signature moment: one sheet leaves as the other arrives, in under a second, with a fade for reduced motion. New work is gently highlighted until seen.
- The other person's state is shown only as writing, away or ready to swap.
- **Original:** both inks on the warm page. **Copy:** photocopy look, with one grey ink, a white page and a small "copy" mark. Authorship stays clear through the fonts. Downloads keep each version's look.
- WCAG 2.2 AA, with keyboard and screen reader routes for everything.

## Prototype

Built first, then judged before anything else is started.

- **Includes:** joining by link on two devices, statements, drawn and typed blanks, filling by typing or drawing, offer and swap with the real animation, and the stationery look on phone and desktop.
- **Leaves out:** replies, closing, originals and copies, downloads, the shelf and full screen reader support.
- **Judged on:** whether drawing a blank with a thumb feels natural, whether filling one does, and whether the swap makes you want another.
