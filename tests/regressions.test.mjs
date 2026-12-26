// Guards fixes that were lost once: translation binding and chunking, the open
// site Telegram link form, and the queue speed of the cron run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../worker.mjs";
import { local, seed } from "./local.mjs";

test("deployment config keeps the Workers AI binding", () => {
  assert.equal(JSON.parse(readFileSync("wrangler.jsonc", "utf8")).ai?.binding, "AI");
});

test("long descriptions are translated in small pieces without losing text", async () => {
  const l = local();
  seed(l.sqlite);
  const sent = [];
  l.env.AI = { run: async (_model, input) => (sent.push(input.text), { translated_text: input.text }) };
  const first = "A pirate sails the sea. ".repeat(60).trim(),
    second = "word ".repeat(200).trim(),
    third = "x".repeat(450);
  const res = await l.req("admin/translate", { text: [first, "", second, third].join("\n") });
  assert.equal(res.status, 200);
  const lines = (await res.json()).text.split("\n");
  assert.ok(sent.every((x) => x && x.length <= 400), "piece too long");
  assert.deepEqual(lines.slice(0, 3), [first, "", second]);
  assert.equal(lines[3].replaceAll(" ", ""), third);
});

test("open site: /api/me offers account linking only to a Telegram-only account", async () => {
  const l = local();
  seed(l.sqlite);
  const token = "123456789:abcdefghijklmnopqrstuvwxyz_ABCDEF";
  Object.assign(l.env, { TELEGRAM_BOT_TOKEN: token, MEMBERS_ONLY: "on" });
  assert.equal((await l.req("admin/access", { requireLogin: false })).status, 200);
  const p = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: 777, first_name: "Test" }),
  });
  const data = [...p].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + "=" + v).join("\n");
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  p.set("hash", createHmac("sha256", key).update(data).digest("hex"));
  const as = (route, body, cookie) => l.req(route, body, "", { Cookie: cookie });
  const login = await as("telegram/login", { initData: p.toString() }, "");
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const me = async (c) => (await as("me", undefined, c)).json();
  assert.equal((await me(cookie)).telegramLinkable, true);
  assert.equal((await me("__Host-okima=101")).telegramLinkable, false);
  const { code } = await (await l.req("telegram/pair-code", {}, "101")).json();
  const linked = await as("telegram/pair", { code }, cookie);
  assert.equal(linked.status, 200);
  assert.equal((await me(linked.headers.getSetCookie()[0].split(";")[0])).telegramLinkable, false);
});

test("one cron run handles several HLS folders", async () => {
  const l = local();
  l.env.AUTO_IMPORT = "off";
  const folder = "application/vnd.google-apps.folder";
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/token")) return Response.json({ access_token: "x", expires_in: 3600 });
    const parent = new URL(url).searchParams.get("q").match(/^'([^']+)'/)?.[1];
    const files =
      parent === "root01"
        ? [{ id: "show01", name: "Series", mimeType: folder }]
        : parent === "show01"
          ? [1, 2].map((n) => ({ id: "ep" + n, name: "S01E0" + n, mimeType: folder }))
          : parent
            ? [{ id: parent + "list", name: "S01E0" + parent.slice(2) + ".m3u8", size: "100" }]
            : [];
    return Response.json({ files });
  };
  try {
    const jobs = async () => (await l.db.one("SELECT count(*) n FROM jobs")).n;
    // Four folder pages finish within two runs (one page a run needed four).
    await worker.scheduled({ scheduledTime: 3 * 60000 }, l.env);
    await worker.scheduled({ scheduledTime: 4 * 60000 }, l.env);
    assert.equal((await l.db.one("SELECT count(*) n FROM media")).n, 2);
    assert.equal(await jobs(), 0);
    // A finished pass rests, so a later update does not queue the library again.
    await worker.scheduled({ scheduledTime: 6 * 60000 }, l.env);
    assert.equal(await jobs(), 0);
  } finally {
    globalThis.fetch = original;
  }
});
