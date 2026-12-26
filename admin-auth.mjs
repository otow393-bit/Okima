// Dedicated owner login. Credentials are Worker secrets, never user profile fields.
const bytes = (s) => new TextEncoder().encode(s);
const pair = (a, b) => bytes(JSON.stringify([a, b]));
const ready = (env) =>
  typeof env.ADMIN_USERNAME === "string" &&
  env.ADMIN_USERNAME.trim().length > 0 &&
  env.ADMIN_USERNAME.length <= 100 &&
  typeof env.ADMIN_PASSWORD === "string" &&
  env.ADMIN_PASSWORD.trim().length >= 15 &&
  env.ADMIN_PASSWORD.length <= 256;
async function sessionKey(env, token) {
  const secret = await crypto.subtle.importKey(
    "raw",
    pair(env.ADMIN_USERNAME, env.ADMIN_PASSWORD),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.sign("HMAC", secret, bytes(token))),
    ),
  );
}
async function matches(env, body) {
  if (typeof body?.username !== "string" || typeof body?.password !== "string")
    return false;
  const mac = await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const expected = await crypto.subtle.sign(
    "HMAC",
    mac,
    pair(env.ADMIN_USERNAME, env.ADMIN_PASSWORD),
  );
  return crypto.subtle.verify(
    "HMAC",
    mac,
    expected,
    pair(body.username.trim(), body.password),
  );
}
function answer(status, cookie) {
  const headers = { "Cache-Control": "no-store" };
  if (cookie) headers["Set-Cookie"] = cookie;
  return Response.json({ ok: status === 200 }, { status, headers });
}
function cookie(token, seconds) {
  return (
    "__Host-okima-owner=" +
    token +
    "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" +
    seconds
  );
}
export async function isOwner(db, env, token) {
  if (!ready(env) || !token) return false;
  return !!(await db.one(
    "SELECT 1 FROM admin_sessions WHERE k=? AND expires>?",
    await sessionKey(env, token),
    Date.now(),
  ));
}
export async function ownerAction(req, env, db, token, logout) {
  if (req.method !== "POST" || req.headers.get("Origin") !== env.ORIGIN)
    return answer(403);
  if (logout) {
    if (ready(env) && token)
      await db.run(
        "DELETE FROM admin_sessions WHERE k=?",
        await sessionKey(env, token),
      );
    return answer(200, cookie("", 0));
  }
  if (!ready(env)) return answer(503);
  if (
    req.headers.get("Content-Type")?.split(";")[0] !== "application/json" ||
    Number(req.headers.get("Content-Length")) > 4096
  )
    return answer(400);
  const minute = Math.floor(Date.now() / 60000);
  for (const [scope, cap] of [
    ["ip:" + (req.headers.get("CF-Connecting-IP") || "local"), 6],
    // Independent per-source buckets prevent unrelated addresses locking each other out.
  ]) {
    const k = minute + ":login:" + scope;
    const row = await db.one(
      "INSERT INTO limits VALUES(?,1) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n",
      k,
    );
    if (row.n > cap) return answer(429);
  }
  const raw = await req.text();
  if (raw.length > 4096) return answer(400);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer(400);
  }
  if (!(await matches(env, body))) return answer(401);
  const value = crypto.randomUUID() + crypto.randomUUID();
  await db.run(
    "INSERT INTO admin_sessions VALUES(?,?)",
    await sessionKey(env, value),
    Date.now() + 3600000,
  );
  return answer(200, cookie(value, 3600));
}
