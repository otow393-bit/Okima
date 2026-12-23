import { test } from "node:test";
import assert from "node:assert/strict";
import { local, seed } from "./local.mjs";
import { parse, identify, norm, start, tick, enqueue } from "../sync.mjs";
import { subtitles, playlist } from "../stream.mjs";
import { art } from "../anime.mjs";
import worker from "../worker.mjs";
for (const [kind, extensions] of Object.entries({
  video: "mp4 mov m4v webm mkv m3u8",
  archive: "avi iso m2ts",
  ignore: "jpg pdf png zip txt exe nfo torrent",
  sub: "srt ass vtt",
  part: "ts m4s",
}))
  for (const ext of extensions.split(" "))
    test("classify " + ext, () =>
      assert.equal(parse("sample." + ext.toUpperCase()).kind, kind),
    );
for (const [name, expected] of [
  ["[Group] Dragon.Ball.Z.S01.1080p.BluRay", "Dragon Ball Z"],
  ["Dragon Ball Super Box 1-11 [BDMV]", "Dragon Ball Super"],
  ["Dragon Ball Z Kai 1080p", "Dragon Ball Z Kai"],
  ["Naruto - 024.mkv", "Naruto"],
  ["One.Piece.4K", "One Piece"],
])
  test("clean " + name, () => assert.equal(identify(name), expected));
for (const [name, dir, s, e] of [
  ["S02E07.mkv", "", 2, 7],
  ["Episode 014.mp4", "Season 3", 3, 14],
  ["42.webm", "S05", 5, 42],
  ["Series - 066 [1080p].mp4", "", 1, 66],
  ["قسمت 12.mp4", "فصل 3", 3, 12],
])
  test("episode " + name, () => {
    const x = parse(name, dir);
    assert.equal(x.ep, e);
    assert.equal(x.season, s);
  });
test("Persian digits", () => assert.equal(norm("فصل ۱۲"), "فصل12"));
test("Arabic letters", () => assert.equal(norm("كي"), "کی"));
test("spacing", () => assert.equal(norm("Dragon-Ball"), norm("dragon ball")));
test("art", () => assert.equal(art("https://example.org/ad.jpg"), ""));
test("ASS conversion", () =>
  assert.match(
    subtitles("Dialogue: 0,0:00:02.15,0:00:03.10,Default,,0,0,0,,hello", "ass"),
    /00:00:02.150 --> 00:00:03.100\nhello/,
  ));
test("SRT conversion", () =>
  assert.match(
    subtitles("00:00:01,100 --> 00:00:03,200", "srt"),
    /WEBVTT\n\n00:00:01.100/,
  ));
test("VTT passthrough", () =>
  assert.equal(subtitles("WEBVTT", "vtt"), "WEBVTT"));
test("local playlist", () => assert.ok(playlist("#EXTM3U\npart01.ts")));
test("nonlocal playlist", () =>
  assert.throws(() => playlist("#EXTM3U\nhttps://invalid.example/sample.ts")));
function make() {
  const a = local();
  seed(a.sqlite);
  return a;
}
for (const [path, body, user, status] of [
  ["list", undefined, "", 401],
  ["admin/users", undefined, "101", 403],
  ["admin/list", undefined, "100", 200],
  ["admin/list", undefined, "102", 403],
  ["show?id=s0", undefined, "101", 200],
  ["show?id=no", undefined, "101", 404],
  ["ticket", { id: "m01" }, "101", 200],
  ["ticket", { id: "missing" }, "101", 404],
  ["progress", { id: "m01", pos: 15, duration: 10 }, "101", 400],
  ["progress", { id: "m01", pos: 2, duration: 10 }, "101", 200],
  ["admin/save", { id: "s0", title: "" }, "100", 400],
  [
    "admin/save",
    { id: "s0", title: "test", cover: "https://example.org/image" },
    "100",
    400,
  ],
  ["admin/save", { id: "s0", title: "test" }, "100", 200],
  ["admin/bulk", { ids: ["s0"], hidden: true }, "100", 200],
  ["admin/media", { id: "m01", ep: 4, season: 2, version: "jp" }, "100", 200],
  [
    "admin/marks",
    { id: "s0", ep: 1, season: 1, start: 22, stop: 70 },
    "100",
    200,
  ],
  ["account", { name: "demo" }, "101", 200],
  ["sessions", undefined, "101", 200],
  ["favorite", { id: "s0", on: true }, "102", 200],
  ["history", undefined, "100", 200],
  ["alerts", undefined, "100", 200],
  ["admin/stats", undefined, "100", 200],
  ["admin/user", { id: "100" }, "100", 403],
  ["admin/users", undefined, "100", 200],
  ["logout", {}, "100", 303],
  ["callback?code=demo", undefined, "", 403],
  ["login", undefined, "", 303],
])
  test(
    path + " " + user + " => " + status + " " + JSON.stringify(body),
    async () =>
      assert.equal((await make().req(path, body, user)).status, status),
  );
test("wrong origin", async () =>
  assert.equal(
    (
      await make().req("favorite", { id: "s0" }, "101", {
        Origin: "https://invalid.example",
      })
    ).status,
    403,
  ));
test("OAuth session creation and logout", async () => {
  const l = local(),
    login = await l.req("login"),
    state = new URL(login.headers.get("location")).searchParams.get("state");
  globalThis.fetch = async (url) =>
    Response.json(
      url.includes("/token")
        ? { access_token: "sample" }
        : { sub: "999", email: "demo@example.org", email_verified: true },
    );
  const r = await l.req("callback?code=sample&state=" + state, undefined, "", {
    Cookie: "__Host-state=" + state,
  });
  assert.equal(r.status, 303);
  const cookie = r.headers.getSetCookie().at(-1).split(";")[0].split("=")[1];
  assert.equal(
    (await (await l.req("me", undefined, cookie)).json()).email,
    "demo@example.org",
  );
  await l.req("logout", {}, cookie);
  assert.equal((await l.req("list", undefined, cookie)).status, 401);
});
test("no drive identifiers in listing", async () =>
  assert.doesNotMatch(
    await (await make().req("show?id=s0")).text(),
    /private01|drive0|webContentLink/,
  ));
test("block revokes session", async () => {
  let l = make();
  await l.req("admin/user", { id: "101", blocked: true });
  assert.equal((await l.req("list", undefined, "101")).status, 401);
});
test("hidden show removes history and stream", async () => {
  const l = make(),
    b = { id: "m01" },
    ticket = (await (await l.req("ticket", b)).json()).url.slice(5);
  await l.req("progress", { ...b, pos: 3, duration: 8 });
  await l.req("admin/bulk", { ids: ["s0"], hidden: true });
  assert.deepEqual(await (await l.req("history")).json(), []);
  assert.equal((await l.req(ticket)).status, 403);
});
test("session-bound URL", async () => {
  const l = make(),
    ticket = (await (await l.req("ticket", { id: "m01" })).json()).url.slice(5);
  assert.equal((await l.req(ticket, undefined, "101")).status, 403);
});
test("expired ticket", async () => {
  const l = make(),
    ticket = (await (await l.req("ticket", { id: "m01" })).json()).url.slice(5);
  l.sqlite.exec("UPDATE tickets SET expires=1");
  assert.equal((await l.req(ticket)).status, 403);
});
test("pagination", async () => {
  const l = make();
  assert.equal((await (await l.req("list?offset=10")).json()).length, 1);
});
test("user-specific favorites", async () => {
  const l = make();
  await l.req("favorite", { id: "s0", on: true });
  assert.equal(
    (await (await l.req("list?saved=1", undefined, "101")).json()).length,
    0,
  );
});
test("account removal", async () => {
  const l = make();
  await l.req("account", { action: "remove" }, "101");
  assert.equal((await l.req("list", undefined, "101")).status, 401);
});
test("request limit", async () => {
  const l = make();
  for (let i = 0; i < 180; i++) await l.req("sessions");
  assert.equal((await l.req("list")).status, 429);
});
test("migration repeatable", async () => {
  const l = make();
  l.sqlite.exec((await import("node:fs")).readFileSync("schema.sql", "utf8"));
  assert.equal((await l.db.one("SELECT count(*) n FROM shows")).n, 11);
});
test("drive scan, duplicate sync, deletion", async () => {
  const { db, env } = local();
  let items = [
    { id: "vid01", name: "S02E09.mp4", size: "900" },
    { id: "image", name: "poster.jpg" },
  ];
  globalThis.fetch = async (url) =>
    Response.json(
      url.includes("/token")
        ? { access_token: "test", expires_in: 3600 }
        : {
            files: url.includes("root01")
              ? [
                  {
                    id: "sub01",
                    name: "One Piece",
                    mimeType: "application/vnd.google-apps.folder",
                  },
                ]
              : items,
          },
    );
  for (let i = 0; i < 3; i++) {
    if (i === 2) items = [];
    await start(env, db);
    for (let n = 0; n < 5 && (await tick(env, db)); n++) {}
    const row = await db.one("SELECT count(*) n,active,season,ep FROM media");
    assert.deepEqual(
      { ...row },
      { n: 1, active: i === 2 ? 0 : 1, season: 2, ep: 9 },
    );
    await new Promise((r) => setTimeout(r, 5));
  }
});
test("429 isolated and retried later", async () => {
  const { db, env } = make();
  await enqueue(db, "meta:s0", { show: "s0", name: "One Piece" });
  await enqueue(db, "meta:s1", { show: "s1", name: "Naruto" });
  globalThis.fetch = async () => new Response("", { status: 429 });
  await tick(env, db);
  await tick(env, db);
  assert.equal(
    (
      await db.one(
        "SELECT count(*) n FROM jobs WHERE tries=1 AND error LIKE '%429' AND due>?",
        Date.now(),
      )
    ).n,
    2,
  );
});
test("cleanup", async () => {
  const { env, db } = make();
  delete env.DRIVE_REFRESH;
  await db.run("INSERT INTO tickets VALUES('old','x','m01',1)");
  await worker.scheduled({}, env);
  assert.equal((await db.one("SELECT count(*) n FROM tickets")).n, 0);
});
test("owner approval flow", async () => {
  const l = make();
  l.env.MEMBERS_ONLY = "on";
  assert.equal((await l.req("list", undefined, "101")).status, 403);
  assert.equal(
    (await (await l.req("me", undefined, "101")).json()).pending,
    true,
  );
  await l.req("admin/user", { id: "101", role: "member" });
  assert.equal(
    (await l.db.one("SELECT role FROM roles WHERE id='101'")).role,
    "member",
  );
});
test("mirror queue only accepts configured roots or indexed show", async () => {
  const l = make();
  l.env.MIRROR_SECRET = "mock";
  assert.equal(
    (
      await l.req("mirror", { folder: "root01" }, "", {
        Authorization: "Bearer mock",
      })
    ).status,
    202,
  );
  assert.equal(
    (
      await l.req("mirror", { folder: "other" }, "", {
        Authorization: "Bearer mock",
      })
    ).status,
    404,
  );
});
test("manual metadata kept after a queue job", async () => {
  const l = make();
  await l.req("admin/save", { id: "s0", title: "manual" });
  await enqueue(l.db, "meta:s0", { show: "s0", name: "One Piece" });
  await tick(l.env, l.db);
  assert.equal((await (await l.req("show?id=s0")).json()).title, "manual");
});
test("skip metadata when auto import disabled", async () => {
  const l = make();
  l.env.AUTO_IMPORT = "off";
  await enqueue(l.db, "meta:s1", { show: "s1", name: "test" });
  await tick(l.env, l.db);
  assert.equal(await l.db.one("SELECT * FROM jobs"), undefined);
});
test("reject malformed profile", async () => {
  assert.equal((await make().req("account", { avatar: {} })).status, 400);
});
test("reject invalid image type", async () => {
  assert.equal((await make().req("admin/image", {})).status, 400);
});
test("poster upload and retrieval", async () => {
  const l = make();
  const r = await worker.fetch(
    new Request(l.env.ORIGIN + "/api/admin/image", {
      method: "POST",
      headers: {
        Cookie: (
          await l.req(
            "owner/login",
            { username: l.env.ADMIN_USERNAME, password: l.env.ADMIN_PASSWORD },
            "",
          )
        ).headers
          .get("set-cookie")
          .split(";")[0],
        Origin: l.env.ORIGIN,
        "Content-Type": "image/png",
      },
      body: (await import("node:fs")).readFileSync("public/icon192.png"),
    }),
    l.env,
  );
  const path = (await r.json()).url.slice(5);
  assert.equal((await l.req(path)).headers.get("Content-Type"), "image/png");
});
test("typed filter", async () => {
  const l = make();
  assert.equal((await (await l.req("list?movie=1")).json()).length, 3);
});
test("normalized search", async () => {
  const l = make();
  assert.equal(
    (await (await l.req("list?q=dragonball")).json())[0].name,
    "Dragon Ball",
  );
});
test("new episode notification only after favorite", async () => {
  const l = make();
  await l.req("favorite", { id: "s0", on: true });
  l.sqlite.exec("UPDATE media SET added=9999999999999 WHERE id='m01'");
  assert.equal((await (await l.req("alerts")).json()).length, 1);
});
test("local scale fixture 2,000 shows and 50,000 episodes", async () => {
  const l = local(),
    a = l.sqlite.prepare(
      "INSERT INTO shows(id,name,meta,hidden) VALUES(?,?,'{}',0)",
    ),
    b = l.sqlite.prepare(
      "INSERT INTO media(id,show,season,ep,kind,added,name) VALUES(?,?,1,?,'video',?,'episode.mp4')",
    );
  l.sqlite.exec("BEGIN");
  for (let n = 0; n < 2000; n++) {
    const id = "series" + n;
    a.run(id, id);
    for (let i = 1; i <= 25; i++) b.run(id + "-" + i, id, i, n);
  }
  l.sqlite.exec("COMMIT");
  for (const sort of ["latest", "popular", "name", "score"])
    assert.equal((await (await l.req("list?sort=" + sort)).json()).length, 24);
  assert.equal(
    (await (await l.req("show?id=series999")).json()).entries.length,
    25,
  );
});
test("number at end of series name", () =>
  assert.equal(parse("One Piece 1080p.mp4").ep, 1));
test("Persian episode and season", () =>
  assert.equal(parse("قسمت ۱۲.mp4", "فصل ۳").ep, 12));
test("episode before underscore", () =>
  assert.equal(parse("S03E15_720p.webm").ep, 15));
test("Persian and Arabic numerals in filters and filenames", async () => {
  const l = make();
  await l.db.run(
    "UPDATE shows SET meta=? WHERE id='s1'",
    JSON.stringify({ title: "نمونه", year: 2024, status: "RELEASING" }),
  );
  for (let term of [
    "year=۲۰۲۴",
    "year=٢٠٢٤",
    "status=RELEASING",
    "quality=۱۸۰",
  ])
    assert.ok(
      (await (await l.req("list?" + term)).json()).some((s) => s.id === "s1"),
    );
  assert.equal(parse("قسمت ١٣.mp4", "فصل ٢").ep, 13);
});
test("guest user management response matches smoke test", async () =>
  assert.equal((await make().req("admin/users", undefined, "")).status, 403));
test('Kitsu artwork can be saved', async () => {
  const l = make();
  const banner = 'https://media.kitsu.app/anime/cover_images/10879/large.jpg';
  assert.equal(art(banner), banner);
  assert.equal((await l.req('admin/save',{id:'s0',title:'Dragon Ball Super',banner},'100')).status,200);
});
test('Repeated Drive folder and new episode preserve published show', async () => {
  const {db,env}=local();
  const folder={id:'sub01',name:'Series',mimeType:'application/vnd.google-apps.folder'};
  let files=[{id:'vid01',name:'S01E01.mp4'}];
  globalThis.fetch=async url=>Response.json(url.includes('/token')?{access_token:'test',expires_in:3600}:{files:url.includes('root01')?[folder,folder]:files});
  await start(env,db); await start(env,db);
  for(let n=0;n<10 && await tick(env,db);n++){}
  const show=await db.one('SELECT id FROM shows');
  await db.run('UPDATE shows SET hidden=0 WHERE id=?',show.id);
  files.push({id:'vid02',name:'S01E02.mp4'});
  await start(env,db);
  for(let n=0;n<10 && await tick(env,db);n++){}
  assert.equal((await db.one('SELECT count(*) n FROM shows')).n,1);
  assert.equal((await db.one('SELECT count(*) n FROM media WHERE show=? AND active=1',show.id)).n,2);
  assert.equal((await db.one('SELECT hidden FROM shows WHERE id=?',show.id)).hidden,0);
});
