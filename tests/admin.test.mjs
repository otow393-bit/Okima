import { test } from "node:test";
import assert from "node:assert/strict";
import { local } from "./local.mjs";
const login = (l) =>
  l.req(
    "owner/login",
    { username: l.env.ADMIN_USERNAME, password: l.env.ADMIN_PASSWORD },
    "",
  );
async function session(l) {
  const r = await login(l);
  assert.equal(r.status, 200);
  return { Cookie: r.headers.get("Set-Cookie").split(";")[0] };
}
test("Google owner is not a panel session", async () => {
  const l = local();
  assert.equal(
    (await l.req("admin/list", undefined, "", { Cookie: "__Host-okima=100" }))
      .status,
    403,
  );
});
test("no default credentials", async () => {
  const l = local();
  delete l.env.ADMIN_PASSWORD;
  assert.equal((await login(l)).status, 503);
});
test("independent login and logout", async () => {
  const l = local(),
    h = await session(l);
  assert.equal((await l.req("admin/users", undefined, "", h)).status, 200);
  assert.equal((await l.req("list", undefined, "", h)).status, 401);
  await l.req("owner/logout", {}, "", h);
  assert.equal((await l.req("admin/users", undefined, "", h)).status, 403);
});
test("credential rotation revokes access", async () => {
  const l = local(),
    h = await session(l);
  l.env.ADMIN_PASSWORD = crypto.randomUUID();
  assert.equal((await l.req("admin/users", undefined, "", h)).status, 403);
});
test("login attempt cap", async () => {
  const l = local();
  for (let i = 0; i < 6; i++)
    assert.equal(
      (
        await l.req(
          "owner/login",
          { username: "testowner", password: "wrong" },
          "",
        )
      ).status,
      401,
    );
  assert.equal((await login(l)).status, 429);
});
test("expired owner session", async () => {
  const l = local(),
    h = await session(l);
  l.sqlite.exec("UPDATE admin_sessions SET expires=0");
  assert.equal((await l.req("admin/list", undefined, "", h)).status, 403);
});
