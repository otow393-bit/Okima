import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createHash } from "node:crypto";
let mf, ownerCookie;
const credentials = { username: "testowner", password: crypto.randomUUID() };
const origin = "https://local.example";
before(async () => {
  const bundle = await build({
    entryPoints: ["worker.mjs"],
    write: false,
    format: "esm",
    bundle: true,
  });
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0].text,
      d1Databases: ["DB"],
      compatibilityDate: "2025-12-01",
      bindings: {
        ORIGIN: origin,
        ADMIN_SUB: "owner",
        ADMIN_USERNAME: credentials.username,
        ADMIN_PASSWORD: credentials.password,
        FOLDER_ID: "demo01",
      },
    }),
  );
  const db = await mf.getD1Database("DB");
  await db.exec(readFileSync("schema.sql", "utf8").trim());
  await db
    .prepare("INSERT INTO members(id,email) VALUES(?,?)")
    .bind("owner", "owner@example.org")
    .run();
  await db
    .prepare("INSERT INTO sessions VALUES(?,?,?)")
    .bind(
      createHash("sha256").update("test").digest("hex"),
      "owner",
      Date.now() + 60000,
    )
    .run();
  await db
    .prepare(
      "INSERT INTO shows(id,name,meta,hidden) VALUES('a','Anime','{}',0)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO media(id,name,show,kind) VALUES('clip','test.webm','a','video')",
    )
    .run();
  const login = await mf.dispatchFetch(origin + "/api/owner/login", {
    method: "POST",
    body: JSON.stringify(credentials),
    headers: { Origin: origin, "Content-Type": "application/json" },
  });
  assert.equal(login.status, 200);
  ownerCookie = login.headers.get("set-cookie").split(";")[0];
});
after(async () => mf?.dispose());
for (const [route, b, status] of [
  ["me"],
  ["list"],
  ["list?quality=720"],
  ["admin/stats"],
  ["admin/list"],
  ["admin/users"],
  ["sessions"],
  ["show?id=a"],
  ["favorite", { id: "a", on: true }],
  ["progress", { id: "clip", pos: 3, duration: 22 }],
  ["history"],
  ["ticket", { id: "clip" }],
  ["admin/bulk", { ids: ["a"], hidden: true }],
  ["show?id=a", null, 404],
]) {
  test("workerd D1 " + route + " " + (status || 200), async () => {
    const res = await mf.dispatchFetch(origin + "/api/" + route, {
      method: b ? "POST" : "GET",
      body: b ? JSON.stringify(b) : undefined,
      headers: {
        Origin: origin,
        Cookie: "__Host-okima=test; " + ownerCookie,
        "Content-Type": "application/json",
      },
    });
    const data = await res.text();
    assert.equal(res.status, status || 200, data.slice(0, 160));
    if (route === "me") assert.equal(JSON.parse(data).role, "member");
    if (route === "history") assert.equal(JSON.parse(data)[0].pos, 3);
  });
}
