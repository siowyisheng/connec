// Two people on two devices go through the loop: Ana on a phone, Ben on a laptop.
// Needs the app running (npm run preview) and Playwright available.
// Usage: node e2e/loop.mjs [url] [screenshot folder]
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const [url = "http://localhost:8787", shots] = process.argv.slice(2);

const browser = await chromium.launch();
const phone = await browser.newContext({ ...devices["iPhone 13"], defaultBrowserType: undefined });
const laptop = await browser.newContext({ viewport: { width: 1360, height: 850 }, deviceScaleFactor: 2 });
const ana = await phone.newPage();
const ben = await laptop.newPage();
const errors = [];
let benHeard = "";
for (const p of [ana, ben]) {
  p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => errors.push(e.message));
}
ben.on("websocket", (ws) => ws.on("framereceived", (f) => (benHeard += f.payload)));

const shot = async (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
const step = (name) => console.log("✓", name);

/** Page units to screen pixels. */
async function at(page, x, y) {
  const box = await page.locator(".arriving .page").boundingBox();
  return [box.x + (x / 1000) * box.width, box.y + (y / 1414) * box.height];
}
const cdp = await phone.newCDPSession(ana);
async function swipe(points) {
  const px = [];
  for (const [x, y] of points) px.push(await at(ana, x, y));
  const send = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  await send("touchStart", [{ x: px[0][0], y: px[0][1] }]);
  for (let i = 1; i < px.length; i++) {
    for (let t = 1; t <= 6; t++) {
      const f = t / 6;
      await send("touchMove", [{ x: px[i - 1][0] + (px[i][0] - px[i - 1][0]) * f, y: px[i - 1][1] + (px[i][1] - px[i - 1][1]) * f }]);
    }
  }
  await send("touchEnd", []);
}
async function drag(points) {
  await ben.mouse.move(...(await at(ben, ...points[0])));
  await ben.mouse.down();
  for (const p of points.slice(1)) await ben.mouse.move(...(await at(ben, ...p)), { steps: 8 });
  await ben.mouse.up();
}
const tap = async (x, y) => ana.touchscreen.tap(...(await at(ana, x, y)));
const click = async (x, y) => ben.mouse.click(...(await at(ben, x, y)));
const still = (page) => page.waitForTimeout(420);
const tool = (page, name) => page.getByRole("toolbar").getByRole("button", { name, exact: true }).click();
const items = (page) => page.evaluate(() => document.querySelectorAll(".arriving .marks path[d]:not([d=''])").length);
async function write(page, tapAt, x, y, text) {
  await tapAt(x, y);
  await page.keyboard.type(text);
  await still(page);
  await page.getByRole("button", { name: "Done" }).click();
  await still(page);
}

// ---- Starting and joining
await ana.goto(url);
await shot(ana, "01-home-phone");
await ana.getByLabel("Your name").fill("Ana");
await ana.getByRole("button", { name: "Start a sheet" }).tap();
await ana.getByRole("dialog").waitFor();
await shot(ana, "02-invite");
await ana.getByRole("button", { name: "Start writing" }).tap();

const id = new URL(ana.url()).pathname.split("/")[2];
await write(ana, tap, 80, 130, "My perfect rest day");
step("Ana writes before Ben arrives");

await ben.goto(`${url}/j/${id}`);
await shot(ben, "03-join-laptop");
await ben.getByLabel("Your name").fill("Ben");
await ben.getByRole("button", { name: "Open my sheet" }).click();
await ana.getByText("Ben is writing").waitFor();
step("Ben joins by link");

// ---- All four original kinds of blank, with a finger
await tool(ana, "Blank");
await swipe([[80, 260], [330, 262]]);
await swipe([[400, 262], [650, 258]]);
assert.equal(await ana.locator(".arriving .sr-only").count(), 2, "side by side lines are separate blanks");
await swipe([[80, 380], [900, 384]]);
await ana.waitForTimeout(2600);
for (const y of [560, 640, 720]) await swipe([[80, y], [900, y + 3]]);
assert.equal(await ana.locator(".arriving .sr-only").count(), 4, "a stack of lines is one blank");
await ana.waitForTimeout(2600);
await swipe([[100, 960], [560, 962], [562, 1300], [98, 1298], [101, 955]]);
assert.equal(await ana.locator(".arriving .sr-only").count(), 5);
await tool(ana, "Write");
await write(ana, tap, 100, 880, "Draw a cat");
await shot(ana, "04-phone-written");
step("Ana draws short lines, a long line, a stack and a box by touch");

await tool(ana, "Undo");
await ana.getByText("Draw a cat").waitFor({ state: "detached" });
assert.equal(await ana.locator(".arriving .sr-only").count(), 5, "undo leaves other blanks alone");
await write(ana, tap, 100, 880, "Draw a cat");
step("Undo takes back one step");

// ---- Ben: typed underscores, mouse strokes, quick shape
await write(ben, click, 90, 140, "The best meal I ever had was ____ with ______");
assert.equal(await ben.locator(".arriving .sr-only").count(), 2, "typed underscores become blanks");
await tool(ben, "Blank");
await shot(ben, "05-laptop-blank-tool");
await ben.getByRole("button", { name: "Stack of lines" }).click();
await click(90, 480);
await tool(ben, "Write");
await write(ben, click, 90, 390, "Tell me about a time you changed your mind");
await tool(ben, "Draw");
await drag([[700, 950], [760, 880], [820, 950], [760, 1010], [700, 950]]);
await shot(ben, "06-laptop-written");
step("Ben makes blanks by typing, by mouse and from a quick shape");

// ---- Swap
assert.ok(!benHeard.includes("Draw a cat"), "Ben must not receive Ana's sheet before the swap");
await ana.getByRole("button", { name: "Offer to swap" }).tap();
await shot(ana, "07-first-offer");
await ana.getByRole("dialog").getByRole("button", { name: "Offer to swap" }).tap();
await ben.getByText("Ana is ready to swap").waitFor();
await shot(ben, "08-laptop-ready");
await ben.getByRole("button", { name: "Swap now" }).click();
await ben.getByRole("dialog").getByRole("button", { name: "Offer to swap" }).click();
await ben.locator(".departing").waitFor();
await ben.waitForTimeout(380);
await shot(ben, "09-mid-swap");
await ben.getByRole("article", { name: "Ana’s sheet" }).waitFor();
await ana.getByRole("article", { name: "Ben’s sheet" }).waitFor();
await ben.waitForTimeout(900);
await ana.waitForTimeout(400);
await shot(ana, "10-phone-after-swap");
step("The sheets swap, and nothing leaks beforehand");

// ---- Filling
const fillBen = async (x, y, text) => {
  await click(x, y);
  await ben.getByRole("textbox", { name: "Your answer" }).waitFor();
  await ben.keyboard.type(text);
  await still(ben);
  await ben.getByRole("button", { name: "Done" }).click();
  await still(ben);
};
await fillBen(200, 245, "slow coffee");
await fillBen(500, 245, "nowhere");
await fillBen(400, 360, "waking up late with rain on the window and absolutely nothing planned at all");
await fillBen(400, 600, "I used to think I had to earn a day off, and now I just take one, ideally by the sea with a book I never open");
await click(330, 1130);
await drag([[220, 1180], [230, 1060], [270, 1110], [330, 1110], [370, 1060], [380, 1180], [300, 1230], [220, 1180]]);
await drag([[270, 1150], [272, 1156]]);
await drag([[330, 1150], [332, 1156]]);
await still(ben);
await shot(ben, "11-laptop-filling");
await ben.getByRole("button", { name: "Done" }).click();
await shot(ben, "12-laptop-filled");
step("Ben fills every kind of blank, typing and drawing");

await ana.locator(".blank-hit").first().waitFor();
const first = await ana.locator(".blank-hit").first().boundingBox();
await ana.touchscreen.tap(first.x + first.width / 2, first.y + first.height / 2);
await ana.keyboard.type("noodles");
await still(ana);
await shot(ana, "13-phone-filling");
await ana.getByRole("button", { name: "Done" }).click();
await still(ana);
await tap(400, 580);
await ana.keyboard.type("About dogs. Completely.");
await still(ana);
await shot(ana, "14-phone-filling-stack");
await ana.getByRole("button", { name: "Done" }).click();
await still(ana);
await shot(ana, "15-phone-filled");
step("Ana fills blanks on the phone");

// ---- Reload, set ink, and swapping while the other person is away
const before = await items(ana);
await ana.reload();
await ana.getByRole("article", { name: "Ben’s sheet" }).waitFor();
assert.equal(await items(ana), before);
assert.ok(await ana.getByText("noodles", { exact: true }).count());
step("A refresh loses nothing");

await tool(ben, "Erase");
await click(200, 145);
await still(ben);
assert.equal(await ben.getByText("My perfect rest day", { exact: true }).count(), 1);
step("Ben can't erase Ana's work");

await ana.getByRole("button", { name: "Offer to swap" }).tap();
await ben.getByText("Ana is ready to swap").waitFor();
await ana.goto("about:blank");
await ben.getByRole("button", { name: "Swap now" }).click();
await ben.getByRole("article", { name: "Your sheet" }).waitFor();
await ben.waitForTimeout(1000);
await shot(ben, "16-laptop-answers-back");
await ana.goto(`${url}/s/${id}`);
await ana.getByRole("article", { name: "Your sheet" }).waitFor();
await ana.waitForTimeout(500);
await shot(ana, "17-phone-answers-back");
step("The swap happens while Ana is away, and she returns to her answers");

// ---- Offline
await phone.setOffline(true);
await ana.evaluate(() => dispatchEvent(new Event("offline")));
await write(ana, tap, 600, 1340, "written offline");
await phone.setOffline(false);
await ana.waitForTimeout(1500);
await ana.reload();
await ana.getByText("written offline").waitFor();
step("Writing through a dropped connection is kept");

// ---- Keyboard only
await ben.locator(".desk").focus();
await ben.keyboard.press("n");
await ben.keyboard.type("Next summer I want to ____");
await ben.keyboard.press("Escape");
await ben.locator(".words", { hasText: "Next summer I want to" }).waitFor();
step("Ben writes with only the keyboard");

// ---- An offer with no connection pauses writing
await still(ana);
await ana.getByRole("button", { name: "Offer to swap" }).tap();
await ana.getByRole("button", { name: "Take back offer" }).waitFor();
await phone.setOffline(true);
await ana.getByText("Writing is paused").waitFor({ timeout: 40000 });
await phone.setOffline(false);
await ana.getByText("Writing is paused").waitFor({ state: "detached", timeout: 15000 });
step("With an offer up, writing pauses until the connection returns");

// ---- Swapping mid-sentence, with the phone keyboard open
await tap(100, 1390);
await ana.setViewportSize({ width: 390, height: 360 });
await ana.keyboard.type("I was still ");
await still(ana);
await shot(ana, "18-phone-keyboard-open");
const field = await ana.getByRole("textbox", { name: "Write something" }).boundingBox();
assert.ok(field.y > 0 && field.y + field.height < 300, `writing stays above the keyboard: ${JSON.stringify(field)}`);
await ben.getByRole("button", { name: "Swap now" }).click();
await ana.keyboard.type("finishing this", { delay: 60 });
await ben.getByRole("article", { name: "Ana’s sheet" }).waitFor();
await ben.locator(".words", { hasText: "I was still finishing this" }).waitFor();
await ana.setViewportSize({ width: 390, height: 664 });
step("A swap waits for a sentence in progress");

// ---- Pinch
await ana.waitForTimeout(1200);
const width = async () => (await ana.locator(".arriving .page").boundingBox()).width;
const fitted = await width();
const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
await touch("touchStart", [[180, 300]]);
await touch("touchStart", [[180, 300], [210, 300]]);
for (let d = 5; d <= 60; d += 5) await touch("touchMove", [[180 - d, 300], [210 + d, 300]]);
await touch("touchEnd", []);
assert.ok((await width()) > fitted * 2, "pinching zooms in");
assert.equal(await ana.locator("textarea").count(), 0, "pinching leaves no mark");
await ana.getByRole("button", { name: "Show whole page" }).tap();
await still(ana);
assert.ok(Math.abs((await width()) - fitted) < 2);
step("Pinching zooms the page");

assert.deepEqual(errors, []);
await browser.close();
console.log("All good");
