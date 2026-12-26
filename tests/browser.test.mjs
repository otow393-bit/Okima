import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { serve } from "./local.mjs";
let b,
  p,
  app,
  errors = [];
before(async () => {
  app = await serve();
  const c =
    process.platform === "linux" && !process.env.LOCAL_CHROME
      ? (await import("@sparticuz/chromium")).default
      : null;
  b = await chromium.launch(
    c
      ? {
          executablePath: await c.executablePath(),
          args: [
            ...c.args.filter((x) => !x.includes("disable-web-security")),
            "--autoplay-policy=no-user-gesture-required",
          ],
        }
      : { args: ["--autoplay-policy=no-user-gesture-required"] },
  );
  p = await b.newPage();
  p.setDefaultTimeout(10000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.status() + " " + r.url());
  });
});
after(async () => {
  await b?.close();
  app?.close();
});
async function visit(path, selector) {
  await p.goto(app.url + path, { waitUntil: "domcontentloaded" });
  await p.locator(selector).first().waitFor();
}
for (const width of [1440, 390, 320])
  test("home layout " + width, async () => {
    await p.setViewportSize({ width, height: 844 });
    await visit("/", ".card");
    await p.evaluate(() => document.fonts.ready);
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
  });
test("favorite and persistence", async () => {
  await visit("/anime/s0", ".show-page");
  await p.click(".show-actions button[aria-pressed]");
  await p.waitForSelector('.show-actions button[aria-pressed="true"]');
  await visit("/browse?saved=1", ".card");
  assert.equal(await p.locator(".card").count(), 1);
});
test("search filter", async () => {
  await visit("/browse", ".card");
  await p.fill("[name=q]", "Naruto");
  await p.waitForFunction(
    () => document.querySelectorAll(".card").length === 1,
  );
  assert.equal(await p.locator(".card").getAttribute("href"), "/anime/s4");
});
test("video decoding, playback and progress", async () => {
  await visit("/watch/s0/m01", "video");
  await p.locator("video").evaluate((v) => {
    v.muted = true;
    return v.play();
  });
  await p.waitForFunction(
    () => document.querySelector("video").currentTime > 0.45,
  );
  await p.locator("video").evaluate((v) => v.pause());
  await visit("/history", ".stack a");
  assert.match(await p.locator(".stack a").first().getAttribute("href"), /m01/);
});
test("separate admin login", async () => {
  await visit("/", ".card");
  assert.equal(await p.locator('a[href="/admin"]').count(), 0);
  await visit("/admin", "input[name=username]");
  assert.equal(await p.locator("nav").count(), 0);
  await p.fill("[name=username]", app.credentials.username);
  await p.fill("[name=password]", app.credentials.password);
  await p.click("button.primary");
  await p.waitForSelector("details");
});
test("admin save & draft", async () => {
  await visit("/admin/s0", ".edit input");
  await p.locator(".edit input").first().fill("تست ویرایش");
  await p.getByText("پیش‌نویس", { exact: true }).click();
  await p.getByText("ذخیرهٔ عنوان").click();
  await p.waitForURL("**/admin");
  await p
    .getByText(/تست ویرایش/)
    .first()
    .waitFor();
  await visit("/browse", ".card");
  assert.equal(await p.locator('a[href="/anime/s0"]').count(), 0);
});
for (const [url, selector] of [
  ["/admin/users", ".box"],
  ["/account", ".account-dashboard"],
  ["/history", "main p"],
  ["/admin", "details"],
  ["/anime/s1", ".show-page"],
  ["/browse", ".card"],
])
  test("mobile " + url, async () => {
    await visit(url, selector);
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth),
      320,
    );
  });
test("mobile account edit opens profile settings", async () => {
  await visit("/account", ".account-dashboard");
  assert.equal(await p.locator("input[name=name]").count(), 0);
  await p.locator(".account-edit").click();
  await p.locator("input[name=name]").waitFor();
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 320);
  await p.locator(".account-edit").click();
  assert.equal(await p.locator("input[name=name]").count(), 0);
});
test("no browser or HTTP errors", () => assert.deepEqual(errors, []));

test("admin logout preserves ordinary account", async () => {
  await visit("/admin", "details");
  await p.getByText("خروج مدیر").click();
  await p.waitForSelector("input[name=username]");
  await visit("/", ".card");
  assert.equal(await p.locator('a[href="/admin"]').count(), 0);
});
test("Persian labels and active navigation after a filtered search", async () => {
  await visit("/browse?q=Naruto", ".card");
  assert.equal(await p.locator("nav .active").innerText(), "جست‌وجو");
  assert.equal(
    await p.locator("option[value=RELEASING]").innerText(),
    "در حال پخش",
  );
  await visit("/browse?saved=1&sort=name", "nav");
  assert.equal(await p.locator("nav .active").innerText(), "فهرست من");
});
test("English and Arabic release status labels and layout direction", async () => {
  for (const [lang, label, dir] of [
    ["en", "Airing", "ltr"],
    ["ar", "يُعرض حاليًا", "rtl"],
    ["fa", "در حال پخش", "rtl"],
  ]) {
    await p.evaluate((l) => localStorage.setItem("language", l), lang);
    await visit("/browse", ".card");
    assert.equal(await p.locator("option[value=RELEASING]").innerText(), label);
    assert.equal(await p.locator("html").getAttribute("dir"), dir);
  }
});
test("malformed saved search history does not break browsing", async () => {
  await p.evaluate(() => localStorage.setItem("terms", "broken"));
  await visit("/browse", ".card");
  await p.evaluate(() => localStorage.removeItem("terms"));
});
test("player saves the selected speed and restores it on reload",async()=>{
  await p.setViewportSize({width:1024,height:768});
  await visit("/watch/s1/m11","video");
  await p.locator("video").evaluate(v=>v.pause());
  await p.locator("button.gear").click();
  await p.locator(".opt-main button").last().click();
  const saved=p.waitForResponse(r=>r.url().endsWith("/api/account")&&r.request().method()==="POST");
  await p.locator(".rates button").nth(4).click();
  assert.ok((await saved).ok());
  await p.reload({waitUntil:"domcontentloaded"});
  await p.waitForFunction(()=>document.querySelector("video")?.playbackRate===1.5);
});
test("opening alerts clears the dot until the next episode",async()=>{
  const at=Date.now()+1000;
  app.sqlite.prepare("INSERT OR REPLACE INTO fav VALUES('100','s1',?)").run(at);
  app.sqlite.prepare("UPDATE media SET added=? WHERE id='m11'").run(at+10);
  await visit("/","a.bell-link.dot");
  await visit("/alerts","a.box");
  await p.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith("okima:alerts:")));
  const response=p.waitForResponse(r=>r.url().endsWith("/api/alerts"));
  await visit("/","a.bell-link");await response;
  await p.waitForSelector(".card");
  assert.equal(await p.locator("a.bell-link.dot").count(),0);
  app.sqlite.prepare("UPDATE media SET added=? WHERE id='m12'").run(at+20);
  await visit("/","a.bell-link.dot");
});
test("admin expiry preserves unsaved title and offers reauthentication",async()=>{
  await visit("/admin","input[name=username]");
  await p.fill("[name=username]",app.credentials.username);
  await p.fill("[name=password]",app.credentials.password);
  await p.click("button.primary");await p.waitForSelector("details");
  await visit("/admin/s1",".edit input");
  await p.locator(".edit input").first().fill("ویرایش آزمایشی");
  app.sqlite.exec("UPDATE admin_sessions SET expires=1");
  await p.getByText("ذخیرهٔ عنوان").click();
  await p.locator(".expired-admin a").waitFor();
  assert.equal(await p.locator(".edit input").first().inputValue(),"ویرایش آزمایشی");
});
