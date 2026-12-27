// End to end: real browsers, real player, real Durable Object. Only Google Drive
// is replaced by the small local test video.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions, Response } from "miniflare";
import { chromium } from "playwright";

const port = 8797, origin = "http://localhost:" + port;
const shots = process.env.PARTY_SHOTS;
let mf, browser, host, sara, reza, errors = [];
const srt = "1\n00:00:00,000 --> 00:10:00,000\nزیرنویس سرور برای همه\n";

before(async () => {
  const bundle = await build({ entryPoints: ["worker.mjs"], write: false, format: "esm", bundle: true });
  const video = readFileSync("tests/demo.webm");
  const types = { html: "text/html", css: "text/css", js: "application/javascript", png: "image/png", woff2: "font/woff2", webp: "image/webp", webmanifest: "application/manifest+json" };
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    host: "localhost",
    port,
    d1Databases: ["DB"],
    durableObjects: { ROOMS: { className: "WatchRoom", useSQLite: true } },
    compatibilityDate: "2025-12-01",
    bindings: { ORIGIN: origin, FOLDER_ID: "demo01", MEMBERS_ONLY: "off", DRIVE_REFRESH: "x", GOOGLE_ID: "x", GOOGLE_SECRET: "x" },
    serviceBindings: {
      ASSETS: async (request) => {
        const path = new URL(request.url).pathname;
        const file = path.includes(".") && existsSync("dist" + path) ? "dist" + path : "dist/index.html";
        return new Response(readFileSync(file), { headers: { "Content-Type": types[file.split(".").pop()] || "text/plain" } });
      },
    },
    outboundService: async (request) => {
      if (request.url.includes("/token")) return Response.json({ access_token: "fake", expires_in: 3600 });
      if (request.url.includes("subfile")) return new Response(srt);
      const start = Number(request.headers.get("Range")?.match(/(\d+)-/)?.[1] || 0);
      return new Response(video.subarray(start), {
        status: request.headers.has("Range") ? 206 : 200,
        headers: { "Accept-Ranges": "bytes", "Content-Length": String(video.length - start),
          ...(request.headers.has("Range") ? { "Content-Range": `bytes ${start}-${video.length - 1}/${video.length}` } : {}) },
      });
    },
  }));
  const db = await mf.getD1Database("DB");
  for (const statement of readFileSync("schema.sql", "utf8").replace(/^\s*--.*$/gm, "").split(";"))
    if (statement.trim()) await db.prepare(statement).run();
  for (const [id, name] of [["ali", "علی"], ["sara", "سارا"], ["reza", "رضا"]]) {
    await db.prepare("INSERT INTO members(id,email) VALUES(?,?)").bind(id, id + "@example.org").run();
    await db.prepare("INSERT INTO sessions VALUES(?,?,?)").bind(createHash("sha256").update(id).digest("hex"), id, Date.now() + 3600000).run();
    await db.prepare("INSERT INTO profile VALUES(?,?)").bind(id, JSON.stringify({ name })).run();
  }
  await db.prepare("INSERT INTO shows VALUES('s0','d0','One Piece',?,1,0,1)").bind(JSON.stringify({ title: "One Piece" })).run();
  for (const e of [1, 2])
    await db.prepare("INSERT INTO media(id,drive,show,parent,name,season,ep,kind,version,added) VALUES(?,?,'s0','p',?,1,?,'video','WebM',1)")
      .bind("m" + e, "video" + e, "E0" + e + ".webm", e).run();
  await db.prepare("INSERT INTO media(id,drive,show,parent,name,season,ep,kind,version,added) VALUES('sub1','subfile','s0','p','E01.srt',1,1,'sub','fa',1)").run();

  const c = process.platform === "linux" && !process.env.LOCAL_CHROME ? (await import("@sparticuz/chromium")).default : null;
  browser = await chromium.launch(c ? {
    executablePath: await c.executablePath(),
    args: [...c.args.filter((x) => !x.includes("disable-web-security") && x !== "--single-process"), "--autoplay-policy=no-user-gesture-required"],
  } : { args: ["--autoplay-policy=no-user-gesture-required"] });
  const person = async (uid, viewport) => {
    const context = await browser.newContext({ viewport });
    await context.addCookies([{ name: "__Host-okima", value: uid, url: origin.replace("http:", "https:"), secure: true, httpOnly: true }]);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => errors.push(uid + ": " + e.message));
    return page;
  };
  host = await person("ali", { width: 1366, height: 860 });
  sara = await person("sara", { width: 1280, height: 800 });
  reza = await person("reza", { width: 390, height: 844 });
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => { await browser?.close(); await mf?.dispose(); });

const video = (page) => page.evaluate(() => {
  const v = document.querySelector("video");
  return v && { t: v.currentTime, paused: v.paused, rate: v.playbackRate, ready: v.readyState, duration: v.duration };
});
async function until(check, message, ms = 9000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 120));
  }
  assert.fail(message);
}
const snap = async (page, name) => {
  if (!shots) return;
  await page.locator("#okima-loader").waitFor({ state: "hidden" }).catch(() => {});
  await new Promise((r) => setTimeout(r, 700)); // the loader fades out
  await page.screenshot({ path: shots + "/" + name + ".png" });
};
let link;

test("host creates a room from the episode page and friends accept", async () => {
  await host.goto(origin + "/anime/s0");
  await host.click(".party-start");
  await host.locator('.party-episodes button[aria-pressed="true"]').waitFor();
  await snap(host, "1-create");
  await host.click(".party-confirm");
  await host.waitForURL(/\/party\/[\w-]{22}$/);
  link = host.url();
  await host.click(".party-invite .primary");
  await host.locator(".party-link").waitFor();
  assert.equal(await host.inputValue(".party-link"), link);
  await snap(host, "2-invite");
  await host.click(".party-dialog-head button");
  for (const page of [sara, reza]) {
    await page.goto(link);
    await page.getByRole("button", { name: /قبول دعوت/ }).waitFor();
    if (page === sara) await snap(sara, "3-accept");
    await page.getByRole("button", { name: /قبول دعوت/ }).click();
    await page.locator("video").waitFor();
  }
  for (const page of [host, sara, reza])
    await until(async () => (await video(page))?.ready >= 2, "video loads for everyone");
  await host.getByRole("tab", { name: /اعضا/ }).click();
  await until(async () => (await host.locator(".party-people > div").count()) === 3, "three members");
});

test("play, pause, seek and speed are identical for everyone", async () => {
  await host.click(".ctrl.play");
  for (const page of [sara, reza]) await until(async () => !(await video(page)).paused, "play reaches guests");
  await new Promise((r) => setTimeout(r, 1200));
  const [a, b, c] = await Promise.all([host, sara, reza].map(video));
  assert.ok(Math.abs(a.t - b.t) < 1.2 && Math.abs(a.t - c.t) < 1.2, `in sync: ${a.t} ${b.t} ${c.t}`);
  await host.click(".ctrl.pause");
  for (const page of [sara, reza]) await until(async () => (await video(page)).paused, "pause reaches guests");
  await host.locator(".scrub").fill("6");
  for (const page of [sara, reza]) await until(async () => Math.abs((await video(page)).t - 6) < 0.6, "seek reaches guests");
  // A guest cannot steer: the controls are locked and the video stays paused.
  await sara.click(".ctrl.play");
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await video(sara)).paused, true);
  assert.equal((await video(host)).paused, true);
  assert.equal(await sara.locator(".scrub").isDisabled(), true);
  await host.click(".ctrl.gear");
  await host.getByRole("button", { name: /سرعت پخش/ }).click();
  await host.getByRole("button", { name: "1.5×" }).click();
  for (const page of [sara, reza]) await until(async () => (await video(page)).rate === 1.5, "speed reaches guests");
});

test("rapid play and pause never fight the room state", async () => {
  await host.locator(".scrub").fill("0.5");
  await new Promise((r) => setTimeout(r, 600));
  for (let i = 0; i < 3; i++) {
    await host.click(".ctrl.play");
    for (const page of [host, sara, reza]) await until(async () => !(await video(page)).paused, "everyone plays " + i);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await video(host)).paused, false, "the host stays playing");
    await host.click(".ctrl.pause");
    for (const page of [host, sara, reza]) await until(async () => (await video(page)).paused, "everyone pauses " + i);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await video(host)).paused, true, "the host stays paused");
  }
});

test("subtitles and their look are shared", async () => {
  await host.click(".ctrl.cc");
  await host.getByRole("button", { name: /زیرنویس 1/ }).click();
  for (const page of [sara, reza]) await page.locator(".cues", { hasText: "زیرنویس سرور" }).waitFor();
  await host.getByLabel("انتخاب فایل زیرنویس").setInputFiles({
    name: "mine.srt", mimeType: "text/plain", buffer: Buffer.from("1\n00:00:00,000 --> 00:10:00,000\nزیرنویس آپلودی میزبان\n"),
  });
  for (const page of [sara, reza]) await page.locator(".cues", { hasText: "آپلودی میزبان" }).waitFor();
  await host.locator('.swatches button[aria-label="#ffe45e"]').click();
  await host.locator('.sub-tools input[type="range"]').first().fill("34");
  await until(async () => sara.evaluate(() => {
    const c = document.querySelector(".cues");
    return c && c.style.fontSize === "34px" && c.style.color === "rgb(255, 228, 94)";
  }), "size and colour reach guests");
  await host.click(".ctrl.cc");
  // Reloading (or joining late) shows the same subtitle and look.
  await sara.reload();
  await sara.getByRole("button", { name: /قبول دعوت/ }).click();
  await sara.locator(".cues", { hasText: "آپلودی میزبان" }).waitFor();
  await until(async () => sara.evaluate(() => document.querySelector(".cues")?.style.fontSize === "34px"), "late joiner gets the look");
});

test("live chat and reactions", async () => {
  await sara.fill(".party-compose input", "سلام! آماده‌ام 🍿");
  await sara.press(".party-compose input", "Enter");
  await host.getByRole("tab", { name: /گفتگو/ }).click();
  await host.locator(".party-feed article", { hasText: "آماده‌ام" }).waitFor();
  await reza.locator(".party-feed article", { hasText: "آماده‌ام" }).waitFor();
  await host.fill(".party-compose input", "شروع می‌کنیم");
  await host.press(".party-compose input", "Enter");
  await sara.locator(".party-feed article", { hasText: "شروع می‌کنیم" }).waitFor();
  await host.click(".ctrl.play");
  await sara.click('.party-reactions button[aria-label="🔥"]');
  await host.locator(".party-floats span").first().waitFor();
  assert.equal(await host.locator(".now-playing a").count(), 0, "no link leads out of the room");
  await snap(host, "4-room-host");
  await snap(sara, "5-room-guest");
  await snap(reza, "6-room-mobile");
  assert.equal(await reza.evaluate(() => document.documentElement.scrollWidth), 390, "no sideways scroll on phones");
});

test("when the episode ends the host picks the next one for all", async () => {
  const { duration } = await video(host);
  await host.locator(".scrub").fill(String(duration - 2));
  await new Promise((r) => setTimeout(r, 600));
  if ((await video(host)).paused) await host.click(".ctrl.play");
  await host.locator(".party-ended").waitFor();
  await sara.locator(".party-ended", { hasText: "منتظر" }).waitFor();
  await snap(host, "7-ended");
  await host.getByRole("button", { name: /پخش بعدی/ }).click();
  for (const page of [host, sara, reza]) {
    await page.locator('[data-party-media="m2"] video').waitFor();
    await until(async () => { const v = await video(page); return v.ready >= 2 && !v.paused && v.t > 0.4; }, "next episode plays", 14000);
  }
  await host.getByRole("button", { name: "تغییر قسمت" }).click();
  await host.getByRole("button", { name: /انیمهٔ دیگر/ }).click();
  await host.locator(".party-shows button", { hasText: "One Piece" }).waitFor();
  await snap(host, "8-search");
  await host.click(".party-dialog-head button");
});

test("kick in one click, then close and expire the link", async () => {
  await host.getByRole("tab", { name: /اعضا/ }).click();
  await host.locator(".party-people > div", { hasText: "رضا" }).getByRole("button", { name: "اخراج" }).click();
  await reza.getByRole("heading", { name: "از اتاق حذف شدی" }).waitFor();
  await reza.goto(link);
  await reza.getByRole("heading", { name: "از اتاق حذف شدی" }).waitFor();
  await host.locator(".party-bar").getByRole("button", { name: "بستن اتاق" }).click();
  await host.getByRole("button", { name: "بله، ببند" }).click();
  await sara.getByRole("heading", { name: "اتاق بسته شد" }).waitFor();
  await sara.goto(link);
  await sara.getByRole("heading", { name: "لینک منقضی شده" }).waitFor();
  assert.deepEqual(errors, []);
});
