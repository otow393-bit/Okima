// Watch parties on the real Workers runtime (Durable Object + D1).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const origin = "https://local.example";
let mf, db;
before(async () => {
  const bundle = await build({ entryPoints: ["worker.mjs"], write: false, format: "esm", bundle: true });
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    d1Databases: ["DB"],
    durableObjects: { ROOMS: { className: "WatchRoom", useSQLite: true } },
    compatibilityDate: "2025-12-01",
    bindings: { ORIGIN: origin, FOLDER_ID: "demo01", MEMBERS_ONLY: "off" },
  }));
  db = await mf.getD1Database("DB");
  for (const statement of readFileSync("schema.sql", "utf8").replace(/^\s*--.*$/gm, "").split(";"))
    if (statement.trim()) await db.prepare(statement).run();
  for (const id of ["ali", "sara", "reza", "mina"]) {
    await db.prepare("INSERT INTO members(id,email) VALUES(?,?)").bind(id, id + "@secret.example").run();
    await db.prepare("INSERT INTO sessions VALUES(?,?,?)")
      .bind(createHash("sha256").update(id).digest("hex"), id, Date.now() + 3600000).run();
    await db.prepare("INSERT INTO profile VALUES(?,?)").bind(id, JSON.stringify({ name: id.toUpperCase() })).run();
  }
  await db.prepare("INSERT INTO shows(id,name,meta,hidden) VALUES('a','Anime A',?,0)").bind(JSON.stringify({ title: "Anime A" })).run();
  await db.prepare("INSERT INTO shows(id,name,meta,hidden) VALUES('h','Hidden','{}',1)").run();
  for (const [id, show, ep] of [["a1", "a", 1], ["a2", "a", 2], ["h1", "h", 1]])
    await db.prepare("INSERT INTO media(id,name,show,kind,season,ep) VALUES(?,?,?,'video',1,?)").bind(id, id + ".webm", show, ep).run();
});
after(async () => mf?.dispose());

const call = (uid, path, body, headers = {}) =>
  mf.dispatchFetch(origin + "/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Cookie: "__Host-okima=" + uid, Origin: origin, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
const create = async (uid, media = "a1") => {
  const r = await call(uid, "party/create", { media });
  assert.equal(r.status, 200);
  return (await r.json()).id;
};
async function connect(uid, room, headers = {}) {
  const r = await mf.dispatchFetch(origin + "/api/party/socket?id=" + room, {
    headers: { Cookie: "__Host-okima=" + uid, Origin: origin, Upgrade: "websocket", ...headers },
  });
  if (r.status !== 101) return { status: r.status };
  const ws = r.webSocket, log = [], waiting = [];
  ws.accept();
  let closed;
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    log.push(m);
    waiting.forEach((w) => w());
  });
  ws.addEventListener("close", (e) => { closed = e.code; waiting.forEach((w) => w()); });
  let read = 0;
  return {
    status: 101, ws, log,
    send: (m) => ws.send(JSON.stringify(m)),
    // Waits for the next unread message that matches.
    next(match, ms = 4000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("timeout waiting for message; got " + JSON.stringify(log.slice(-4)))), ms);
        let done = false;
        const check = () => {
          if (done) return true; // a finished waiter must not consume messages
          for (let i = read; i < log.length; i++)
            if (match(log[i])) { done = true; read = i + 1; clearTimeout(timer); resolve(log[i]); return true; }
          return false;
        };
        if (!check()) waiting.push(check);
      });
    },
    closed: () => new Promise((resolve) => (closed ? resolve(closed) : waiting.push(() => closed && resolve(closed)))),
  };
}
const type = (t) => (m) => m.t === t;
const settle = () => new Promise((r) => setTimeout(r, 250));

test("only signed-in users and published episodes can open a room", async () => {
  assert.equal((await call("nobody", "party/create", { media: "a1" })).status, 401);
  assert.equal((await call("ali", "party/create", { media: "h1" })).status, 404);
  assert.equal((await call("ali", "party/create", { media: "https://youtube.com/x" })).status, 404);
  assert.equal((await call("ali", "party/create", { media: "a1" }, { Origin: "https://evil.example" })).status, 403);
});

test("invite, live sync, chat and isolation between rooms", async () => {
  const room = await create("ali"), other = await create("reza");
  assert.notEqual(room, other);
  const info = await (await call("sara", "party/info?id=" + room)).json();
  assert.equal(info.host, "ALI");
  assert.equal(info.media.title, "Anime A");
  assert.equal(info.isHost, false);
  assert.equal((await connect("sara", room, { Origin: "https://evil.example" })).status, 403);

  const ali = await connect("ali", room), sara = await connect("sara", room), reza = await connect("reza", other);
  assert.equal((await ali.next(type("welcome"))).you.host, true);
  const welcome = await sara.next(type("welcome"));
  assert.equal(welcome.you.host, false);
  assert.equal(welcome.room.media.id, "a1");
  assert.ok(!JSON.stringify(sara.log).includes("secret.example"), "no e-mail leaks");

  ali.send({ t: "play", pos: 12, media: "a1" });
  const played = await sara.next((m) => m.t === "state" && m.action === "play");
  assert.equal(played.play.playing, true);
  assert.equal(played.play.pos, 12);
  ali.send({ t: "pause", pos: 20, media: "a1" });
  assert.equal((await sara.next((m) => m.t === "state" && m.action === "pause")).play.playing, false);
  ali.send({ t: "seek", pos: 95, media: "a1" });
  assert.equal((await sara.next((m) => m.t === "state" && m.action === "seek")).play.pos, 95);
  ali.send({ t: "rate", rate: 1.5, media: "a1" });
  assert.equal((await sara.next((m) => m.t === "state" && m.action === "rate")).play.rate, 1.5);

  // A viewer cannot steer until the host allows it.
  sara.send({ t: "play", pos: 0, media: "a1" });
  assert.equal((await sara.next((m) => m.t === "state" && !m.action)).play.playing, false);
  sara.send({ t: "media", id: "a2" });
  assert.equal((await sara.next(type("error"))).code, "host-only");
  ali.send({ t: "settings", control: "all" });
  await sara.next(type("settings"));
  sara.send({ t: "play", pos: 30, media: "a1" });
  assert.equal((await ali.next((m) => m.t === "state" && m.action === "play" && m.name === "SARA")).play.pos, 30);

  ali.send({ t: "view", media: "a1", patch: { font: 30, color: "#ffe45e", offset: 0.5, sub: { type: "off" }, evil: "x" } });
  const view = await sara.next(type("view"));
  assert.deepEqual(view.view, { font: 30, color: "#ffe45e", offset: 0.5, sub: { type: "off", value: "" } });

  sara.send({ t: "chat", text: "سلام بچه‌ها" });
  assert.equal((await ali.next((m) => m.t === "chat" && m.m.text)).m.text, "سلام بچه‌ها");
  sara.send({ t: "react", e: "🔥" });
  assert.equal((await ali.next(type("react"))).e, "🔥");
  await settle();
  assert.ok(!reza.log.some((m) => m.t === "chat" || m.t === "state" || m.t === "react"), "other room hears nothing");

  // Uploaded subtitles reach every member of this room only.
  const cues = [{ start: 1, end: 3, text: "زیرنویس فارسی" }];
  assert.equal((await call("mina", "party/subtitle?id=" + room, { media: "a1", name: "x.srt", cues })).status, 403);
  assert.equal((await call("ali", "party/subtitle?id=" + room, { media: "a1", name: "my.srt", cues })).status, 200);
  assert.equal((await sara.next((m) => m.t === "view" && m.view.sub?.type === "upload")).view.sub.name, "my.srt");
  assert.deepEqual((await (await call("sara", "party/subtitle?id=" + room)).json()).cues, cues);
  assert.equal((await call("mina", "party/subtitle?id=" + room)).status, 403);
  assert.equal((await call("reza", "party/subtitle?id=" + other)).status, 404);

  // Episode finished: the host queues the next one for everybody.
  ali.send({ t: "ended", pos: 1400, media: "a1" });
  assert.equal((await sara.next((m) => m.t === "state" && m.action === "ended")).play.ended, true);
  ali.send({ t: "media", id: "h1" });
  assert.equal((await ali.next(type("error"))).code, "media");
  ali.send({ t: "media", id: "a2" });
  const changed = await sara.next(type("media"));
  assert.equal(changed.media.ep, 2);
  assert.equal(changed.play.playing, true);
  assert.equal(changed.view.sub, null, "old subtitle does not follow to the new episode");
  assert.equal(changed.view.font, 30);
  assert.equal((await call("sara", "party/subtitle?id=" + room)).status, 404);
  // A late command for the previous episode is ignored.
  ali.send({ t: "seek", pos: 500, media: "a1" });
  assert.equal((await ali.next((m) => m.t === "state" && !m.action)).play.pos, 0);

  // A newcomer receives the whole current state and history.
  const mina = await connect("mina", room);
  const late = await mina.next(type("welcome"));
  assert.equal(late.room.media.id, "a2");
  assert.ok(late.chat.some((x) => x.text === "سلام بچه‌ها"));
  mina.ws.close(1000);
  reza.ws.close(1000);
  ali.ws.close(1000);
  sara.ws.close(1000);
});

test("kick, lock and closing expire access", async () => {
  const room = await create("ali");
  const ali = await connect("ali", room), sara = await connect("sara", room);
  await sara.next(type("welcome"));
  const list = await ali.next((m) => m.t === "members" && m.list.length === 2);
  const target = list.list.find((x) => x.name === "SARA").pid;
  sara.send({ t: "kick", pid: list.list.find((x) => x.host).pid });
  assert.equal((await sara.next(type("error"))).code, "host-only");
  ali.send({ t: "kick", pid: target });
  await sara.next(type("kicked"));
  assert.equal(await sara.closed(), 4001);
  assert.equal((await connect("sara", room)).status, 403);
  assert.equal((await (await call("sara", "party/info?id=" + room)).json()).banned, true);
  assert.equal((await call("sara", "party/subtitle?id=" + room)).status, 403);
  ali.send({ t: "unban", pid: target });
  await ali.next((m) => m.t === "members" && m.banned?.length === 0);
  const back = await connect("sara", room);
  await back.next(type("welcome"));

  ali.send({ t: "settings", locked: true });
  await back.next(type("settings"));
  const reza = await connect("reza", room);
  assert.equal((await reza.next(type("refused"))).reason, "locked");

  back.send({ t: "close" });
  assert.equal((await back.next(type("error"))).code, "host-only");
  ali.send({ t: "close" });
  assert.equal((await back.next(type("closed"))).reason, "closed");
  assert.equal(await back.closed(), 4002);
  assert.equal((await call("sara", "party/info?id=" + room)).status, 404);
  assert.equal((await connect("ali", room)).status, 404);
  assert.equal((await (await call("ali", "party/mine")).json()).room, null);
});

test("an empty room pauses and remembers the place", async () => {
  const room = await create("ali");
  const first = await connect("ali", room);
  await first.next(type("welcome"));
  first.send({ t: "play", pos: 40, media: "a1" });
  await first.next((m) => m.t === "state" && m.action === "play");
  first.ws.close(1000);
  await settle();
  const again = await connect("ali", room);
  const { play } = (await again.next(type("welcome"))).room;
  assert.equal(play.playing, false);
  assert.ok(play.pos >= 40 && play.pos < 42);
  again.ws.close(1000);
});

test("a new room replaces the old link; signing out ends the right to stay", async () => {
  const first = await create("ali");
  const guest = await connect("sara", first);
  await guest.next(type("welcome"));
  const second = await create("ali");
  assert.equal((await guest.next(type("closed"))).reason, "closed");
  assert.equal((await call("sara", "party/info?id=" + first)).status, 404);
  assert.equal((await (await call("ali", "party/mine")).json()).room.id, second);
  assert.equal((await call("sara", "party/info?id=not-a-room")).status, 404);
});
