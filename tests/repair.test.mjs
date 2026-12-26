import { test } from "node:test";
import assert from "node:assert/strict";
import { local, seed } from "./local.mjs";
import {
  parse,
  mergeDuplicates,
  removeShow,
  start,
  tick,
  addNewFiles,
} from "../sync.mjs";
import { notifyTelegram } from "../telegram.mjs";
import { enrich } from "../metadata.mjs";
import {
  flushPositions,
  queuePosition,
  pendingPositions,
} from "../watch-save.mjs";
import { readFileSync } from "node:fs";
function sample() {
  const l = local();
  seed(l.sqlite);
  l.get = async (path, body) => {
    const r = await l.req(path, body);
    assert.equal(r.status, 200, path);
    return r.json();
  };
  return l;
}
function drive(t, files) {
  t.mock.method(globalThis, "fetch", async (url) =>
    url.includes("/token")
      ? Response.json({ access_token: "local", expires_in: 3600 })
      : url.includes("alt=media")
        ? new Response("stream")
        : Response.json({ files: files(url) }),
  );
}
test("season zero, numbered specials and underscore tags", () => {
  assert.equal(parse("S00E00.mkv").ep, 0);
  assert.equal(parse("Show - 12.5.mkv").ep, 12.5);
  assert.equal(parse("Show_S02E03_1080p_FA.mp4").version, "1080p FA");
});
test("manual entries and chapter marks survive merge", async () => {
  const l = sample();
  l.sqlite
    .exec(`UPDATE shows SET name='Title Season 1',meta='{"title":"Title"}' WHERE id='s0';
 UPDATE shows SET name='Title Season 2',meta='{"manual":true,"title":"تست"}',hidden=1 WHERE id='s1';
 INSERT INTO marks VALUES('s1',1,1,5,30,90)`);
  await mergeDuplicates(l.db);
  assert.ok(await l.db.one("select 1 from shows where id='s1'"));
  assert.equal(
    (await l.db.one("select * from marks where show='s1'")).stop,
    30,
  );
});
test("old roots, variant-only titles, literal underscore and uppercase HLS", async (t) => {
  const l = sample();
  drive(t, () => []);
  const listed = async () => (await l.get("list")).some((x) => x.id === "s0");
  l.sqlite.exec("UPDATE media SET root='retired' WHERE show='s0'");
  assert.equal(await listed(), false);
  l.sqlite.exec(
    "UPDATE media SET root='root01',name='S01E01_variant480.m3u8' WHERE id='m01'",
  );
  assert.equal(await listed(), false);
  l.sqlite.exec(
    "UPDATE media SET name='myvariant.M3U8' WHERE id='m01'; UPDATE media SET root='root01',name='part.ts',kind='part' WHERE id='m02'",
  );
  assert.equal(await listed(), true);
  assert.equal((await l.get("show?id=s0")).entries.length, 1);
  const { url } = await l.get("ticket", { id: "m01" });
  assert.equal(
    (await l.req(url.slice(5).replace(/main$/, "part.ts"))).status,
    200,
  );
});
test("display name sort, legacy statuses and same-video filters", async () => {
  const l = sample();
  l.sqlite
    .exec(`UPDATE shows SET meta='{"title":"000","status":"Running"}',name='zzz' WHERE id='s0';
 UPDATE media SET version='480p FA' WHERE id='m01';
 UPDATE media SET version='1080p JP' WHERE id='m02'`);
  assert.equal((await l.get("list?sort=name"))[0].id, "s0");
  assert.ok((await l.get("list?status=RELEASING")).some((x) => x.id === "s0"));
  assert.equal((await l.get("list?quality=1080&lang=FA")).length, 0);
  assert.equal((await l.get("list?quality=۱۰۸۰&lang=ja"))[0].id, "s0");
  l.sqlite.exec("UPDATE media SET kind='sub' WHERE id='m01'");
  assert.equal((await l.get("list?lang=FA")).length, 0);
});
test("existing episode never makes a new alert on quality change", async () => {
  const l = sample();
  l.sqlite.exec("UPDATE media SET added=1 WHERE show='s0'");
  await l.get("favorite", { id: "s0", on: true });
  await l.db.run(
    "INSERT INTO media(id,show,name,kind,season,ep,added) VALUES('q','s0','alt.mp4','video',1,1,?)",
    Date.now() + 500,
  );
  assert.deepEqual(await l.get("alerts"), []);
});
test("count only accepted download transfers once and clean statistics on deletion", async (t) => {
  const l = sample();
  drive(t, () => []);
  await l.get("progress", { id: "m01", pos: 80, duration: 100 });
  const { url } = await l.get("ticket", { id: "m01", download: true });
  assert.equal((await l.get("stats")).downloads, 0);
  for (let i = 0; i < 2; i++)
    assert.equal((await l.req(url.slice(5) + "?download=1")).status, 200);
  assert.equal((await l.get("stats")).downloads, 1);
  await removeShow(l.db, "s0");
  assert.equal((await l.get("stats")).downloads, 0);
  assert.equal(await l.db.one("SELECT * FROM seen"), undefined);
});
test("ticket renewal stays bound to the video", async () => {
  const l = sample();
  const { url } = await l.get("ticket", { id: "m01" });
  const renew = url.split("/")[3];
  assert.equal((await l.req("ticket", { id: "m02", renew })).status, 404);
  await l.get("ticket", { id: "m01", renew });
});
test("save episode zero and timing together, reject missing media and invalid times", async () => {
  const l = sample();
  const b = { id: "m01", season: 0, ep: 0, saveMarks: true, start: 1, stop: 5 };
  await l.get("admin/media", b);
  assert.equal((await l.db.one("SELECT * FROM marks WHERE show='s0'")).ep, 0);
  assert.equal((await l.req("admin/media", { ...b, id: "gone" })).status, 404);
  assert.equal(
    (await l.req("admin/media", { ...b, ep: 4, stop: -1 })).status,
    400,
  );
  assert.equal((await l.db.one("SELECT ep FROM media WHERE id='m01'")).ep, 0);
});
test("loose numbered episodes form a series, empty root fragments ignored", async (t) => {
  const l = local();
  l.env.FOLDER_ID = "root01, ,root01,";
  l.env.AUTO_IMPORT = "off";
  drive(t, () =>
    [1, 2].map((i) => ({ id: "v" + i, name: "Night S01E0" + i + ".mp4" })),
  );
  await start(l.env, l.db);
  await tick(l.env, l.db, true);
  assert.equal(
    JSON.parse((await l.db.one("SELECT meta FROM shows")).meta).movie,
    false,
  );
  assert.equal((await l.db.one("SELECT count(*) n FROM media")).n, 2);
});
test("a folder missing in a completed generation cannot receive quick imports", async (t) => {
  const l = local();
  l.env.AUTO_IMPORT = "off";
  let files = [
    {
      id: "dir11",
      name: "Series",
      mimeType: "application/vnd.google-apps.folder",
    },
  ];
  drive(t, (url) => (url.includes("dir11") ? [] : files));
  const scan = async () => {
    await start(l.env, l.db);
    for (let i = 0; i < 8 && (await tick(l.env, l.db, true)); i++) {}
  };
  await scan();
  await new Promise((r) => setTimeout(r, 5));
  files = [];
  await scan();
  files = [{ id: "v2", name: "E02.mp4", parents: ["dir11"] }];
  assert.equal(await addNewFiles(l.env, l.db), 0);
});
test("Persian metadata replaces automatic foreign fields", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(
      url.includes("graphql")
        ? {
            data: {
              Page: {
                media: [
                  { title: { english: "Night" }, genres: [], format: "TV" },
                ],
              },
            },
          }
        : {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: "شب",
                        desc: "خلاصه",
                        genres: ["اکشن"],
                      }),
                    },
                  ],
                },
              },
            ],
          },
    ),
  );
  const out = await enrich({ GEMINI_API_KEY: "local" }, "Night", {
    title: "Existing",
    desc: "Old",
    genres: ["Action"],
  });
  assert.equal(out.desc, "خلاصه");
  assert.equal(out.title, "شب");
  assert.deepEqual(out.genres, ["اکشن"]);
});
test("a transient failure leaves only that episode in the outbox", async () => {
  const map = new Map(),
    store = {
      getItem: (k) => map.get(k),
      setItem: (k, v) => map.set(k, v),
      removeItem: (k) => map.delete(k),
    };
  for (const id of ["a", "b"])
    queuePosition("user", { id, at: Date.now(), duration: 100, pos: 5 }, store);
  await flushPositions(
    "user",
    async (_, opts) =>
      new Response(null, {
        status: JSON.parse(opts.body).id === "b" ? 503 : 200,
      }),
    store,
  );
  assert.deepEqual(
    pendingPositions("user", store).map((x) => x.id),
    ["b"],
  );
});
test("blocked sign-in has no session and cancelled Google login returns to the intended page", async (t) => {
  const l = sample();
  const login = await l.req("login?next=/anime/s0");
  const state = new URL(login.headers.get("location")).searchParams.get(
    "state",
  );
  const headers = {
    Cookie: login.headers
      .getSetCookie()
      .map((x) => x.split(";")[0])
      .join("; "),
  };
  const callback = (code) =>
    l.req("callback?state=" + state + code, undefined, "", headers);
  assert.equal(
    (await callback("&error=access_denied")).headers.get("location"),
    "/anime/s0?loginError=cancelled",
  );
  l.sqlite.exec("INSERT INTO members VALUES('blocked','a@example.org',1)");
  t.mock.method(globalThis, "fetch", async (u) =>
    Response.json(
      u.includes("/token")
        ? { access_token: "local" }
        : { sub: "blocked", email: "a@example.org", email_verified: true },
    ),
  );
  assert.equal(
    (await callback("&code=local")).headers.get("location"),
    "/anime/s0?loginError=blocked",
  );
  assert.equal(
    await l.db.one("SELECT 1 FROM sessions WHERE member='blocked'"),
    undefined,
  );
});
test("recover interrupted Telegram sends, including older eligible favorites", async (t) => {
  const l = sample();
  l.env.TELEGRAM_BOT_TOKEN = "123456789:abcdefghijklmnopqrstuvwxyz_ABCDEF";
  l.sqlite
    .exec(`INSERT INTO telegram_accounts(tg_id,member,name,notify,notify_since) VALUES('1','100','user',1,1);
 INSERT INTO fav VALUES('100','s0',1);UPDATE media SET added=${Date.now() - 10 * 86400000} WHERE show='s0';
 INSERT INTO telegram_deliveries VALUES('1','s0',1,1,-5)`);
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  assert.equal(await notifyTelegram(l.env, l.db), 2);
  assert.equal(await notifyTelegram(l.env, l.db), 0);
});
test("health check matches the actual build", () => {
  const html = readFileSync("dist/index.html", "utf8");
  assert.ok(html.includes('id="root"'));
  assert.ok(readFileSync("tools/check.py", "utf8").includes('id="root"'));
});
test("Drive manager works through Worker routing with mocked Drive", async (t) => {
  const l = sample();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.includes("/token"))
      return Response.json({ access_token: "mock", expires_in: 3600 });
    requests.push(init.method);
    if (init.method === "POST")
      return Response.json({ id: "dir", name: "demo" });
    if (url.includes("files?")) return Response.json({ files: [] });
    return Response.json({
      id: "myroot",
      name: "Root",
      mimeType: "application/vnd.google-apps.folder",
    });
  });
  assert.equal(
    (await l.get("admin/drive-manager?parent=root")).folder.id,
    "myroot",
  );
  assert.equal(
    (
      await l.get("admin/drive-manager", {
        confirm: true,
        action: "mkdir",
        name: "demo",
        parent: "myroot",
      })
    ).id,
    "dir",
  );
  assert.deepEqual(requests, ["GET", "GET", "POST"]);
});
