// Watch parties ("تماشای گروهی"). Every room is one Durable Object, so its
// playback state, chat and members are physically separate from every other
// room. D1 only keeps the list of open rooms; deleting the row expires the link.
import { database } from "./sync.mjs";
import { playable } from "./library-rules.mjs";
import { positionAt } from "./party-sync.mjs";

export const LIMITS = {
  lifetime: 24 * 3600000, // a link never outlives one day
  idle: 2 * 3600000, // closed after this long with nobody connected
  members: 50,
  tabs: 4,
  chat: 100,
  chatLength: 500,
  subtitleBytes: 1500000,
  cues: 6000,
  lead: 3000, // countdown before a newly chosen episode starts
};
const RECHECK = 60000;
const REACTIONS = ["❤️", "😂", "😮", "😢", "🔥", "👏"];
const ROOM_ID = /^[A-Za-z0-9_-]{22}$/;
const json = (value, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const newRoomId = () => base64url(crypto.getRandomValues(new Uint8Array(16)));
async function memberId(room, uid) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(room + ":" + uid));
  return Array.from(new Uint8Array(bytes, 0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function ensurePartyTable(db) {
  await db.run("CREATE TABLE IF NOT EXISTS watch_rooms(id TEXT PRIMARY KEY, host TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)");
}
// A missing table only means nobody has opened a room yet.
const optional = async (promise, fallback) => {
  try {
    return await promise;
  } catch (e) {
    if (/no such table/i.test(String(e?.message))) return fallback;
    throw e;
  }
};
const openRoom = (db, id) =>
  optional(db.one("SELECT * FROM watch_rooms WHERE id=? AND expires>?", id, Date.now()), null);

/** Only a published, playable episode of this site can be watched together. */
export async function partyMedia(env, db, mediaId) {
  if (typeof mediaId !== "string" || !mediaId || mediaId.length > 150) return null;
  const row = await db.one(
    `SELECT m.id,m.show,m.season,m.ep,s.name sname,s.meta FROM media m JOIN shows s ON s.id=m.show WHERE m.id=? AND s.hidden=0 AND ${playable(env)}`,
    mediaId,
  );
  if (!row) return null;
  let meta = {};
  try {
    meta = JSON.parse(row.meta) || {};
  } catch {}
  return {
    id: row.id,
    show: row.show,
    season: row.season,
    ep: row.ep,
    title: String(meta.title || row.sname || "").slice(0, 200),
    cover: String(meta.cover || meta.banner || "").slice(0, 500),
    movie: !!meta.movie,
  };
}

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max);

async function displayName(db, uid) {
  let name = "";
  try {
    const data = JSON.parse((await db.one("SELECT data FROM profile WHERE id=?", uid))?.data || "{}");
    name = data.name || data.googleName || "";
  } catch {}
  if (!name)
    name = (await optional(db.one("SELECT name FROM telegram_accounts WHERE member=?", uid), null))?.name || "";
  // Never expose e-mail addresses to other people in a room.
  return String(name).trim().slice(0, 40);
}

const stubFor = (env, id) => env.ROOMS.get(env.ROOMS.idFromName(id));
const roomRequest = (env, id, action, identity, init = {}) =>
  stubFor(env, id).fetch(
    new Request("https://room/" + action, {
      ...init,
      headers: { ...(init.headers || {}), "x-party": encodeURIComponent(JSON.stringify(identity)) },
    }),
  );

/** Closes every room of an account (account removal, block, or a new room). */
export async function closeRoomsOf(env, db, uid) {
  if (!env.ROOMS) return;
  const rows = await optional(db.all("SELECT id FROM watch_rooms WHERE host=?", uid), []);
  for (const row of rows) {
    await roomRequest(env, row.id, "destroy", { uid, room: row.id }, { method: "POST" });
    await db.run("DELETE FROM watch_rooms WHERE id=?", row.id);
  }
}
export async function cleanupParties(db) {
  await optional(db.run("DELETE FROM watch_rooms WHERE expires<?", Date.now()), null);
}

async function readLimited(req, max) {
  if (Number(req.headers.get("Content-Length") || 0) > max || !req.body) return null;
  const reader = req.body.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * HTTP surface of the feature. The worker has already authenticated `uid` and
 * applied the membership, approval and rate-limit rules.
 */
export async function partyRoute(req, env, db, uid, sessionKey, p) {
  if (!env.ROOMS) return json({ error: "PARTY_DISABLED" }, 503);
  const url = new URL(req.url),
    post = req.method === "POST",
    action = p.slice("/api/party/".length);
  const identity = async (id) => ({
    uid,
    room: id,
    pid: await memberId(id, uid),
    name: clean(url.searchParams.get("name"), 40) || (await displayName(db, uid)),
    key: sessionKey,
  });

  if (action === "mine" && !post) {
    const row = await optional(
      db.one("SELECT id FROM watch_rooms WHERE host=? AND expires>? ORDER BY created DESC LIMIT 1", uid, Date.now()),
      null,
    );
    if (!row) return json({ room: null });
    const info = await roomRequest(env, row.id, "info", await identity(row.id));
    if (!info.ok) {
      await db.run("DELETE FROM watch_rooms WHERE id=?", row.id);
      return json({ room: null });
    }
    return json({ room: { id: row.id, ...(await info.json()) } });
  }

  if (action === "create" && post) {
    const raw = await readLimited(req, 2000);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({}, 400);
    }
    const media = await partyMedia(env, db, body?.media);
    if (!media) return json({ error: "MEDIA" }, 404);
    await ensurePartyTable(db);
    // One open link per host: making a new one expires the previous one.
    await closeRoomsOf(env, db, uid);
    const id = newRoomId(),
      created = Date.now(),
      expires = created + LIMITS.lifetime;
    const who = await identity(id);
    const pos = Number.isFinite(body.pos) && body.pos > 0 ? Math.min(body.pos, 86400) : 0;
    const made = await roomRequest(env, id, "create", who, {
      method: "POST",
      body: JSON.stringify({ media, pos, expires, title: clean(body.title, 60) }),
    });
    if (!made.ok) return json({ error: "Service unavailable" }, 502);
    await db.run("INSERT INTO watch_rooms VALUES(?,?,?,?)", id, uid, created, expires);
    return json({ id });
  }

  const id = url.searchParams.get("id") || "";
  if (!ROOM_ID.test(id) || !(await openRoom(db, id))) return json({ error: "EXPIRED" }, 404);

  if (action === "info" && !post) return roomRequest(env, id, "info", await identity(id));
  if (action === "socket" && !post) {
    // Browsers always send Origin on WebSocket handshakes; reject other sites.
    if (req.headers.get("Origin") !== env.ORIGIN) return json({}, 403);
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return json({}, 426);
    return roomRequest(env, id, "socket", await identity(id), { headers: { Upgrade: "websocket" } });
  }
  if (action === "subtitle") {
    if (!post) return roomRequest(env, id, "subtitle", await identity(id));
    const raw = await readLimited(req, LIMITS.subtitleBytes);
    if (raw == null) return json({ error: "TOO_LARGE" }, 413);
    return roomRequest(env, id, "subtitle", await identity(id), { method: "POST", body: raw });
  }
  if (action === "avatar" && !post) {
    const target = await roomRequest(env, id, "who?pid=" + encodeURIComponent(url.searchParams.get("u") || ""), await identity(id));
    if (!target.ok) return json({}, 404);
    const img = await db.one("SELECT bytes FROM images WHERE id=?", "avatar:" + (await target.json()).uid);
    return img
      ? new Response(new Uint8Array(img.bytes), {
          headers: { "Content-Type": "image/jpeg", "Cache-Control": "private,max-age=300", "X-Content-Type-Options": "nosniff" },
        })
      : json({}, 404);
  }
  return json({}, 404);
}

/* ------------------------------------------------------------------ room -- */

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);
// Shared player settings a controller may change; everything else is ignored.
const VIEW = {
  quality: (v) => text(v, 20),
  audio: (v) => text(v, 90),
  subOn: (v) => (typeof v === "boolean" ? v : null),
  offset: (v) => (Number.isFinite(v) ? clamp(v, -600, 600) : null),
  font: (v) => (Number.isFinite(v) ? clamp(Math.round(v), 12, 46) : null),
  color: (v) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : null),
  position: (v) => (Number.isFinite(v) ? clamp(Math.round(v), 3, 75) : null),
  sub: (v) => {
    if (!v || !["off", "server", "embedded"].includes(v.type)) return null;
    return { type: v.type, value: text(v.value, 200) || "" };
  },
};

export class WatchRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.db = database(env);
    this.room = undefined;
    this.chat = undefined;
  }
  async load() {
    if (this.room === undefined) {
      this.room = (await this.ctx.storage.get("room")) || null;
      this.chat = (await this.ctx.storage.get("chat")) || [];
    }
    return this.room;
  }
  save() {
    return this.ctx.storage.put("room", this.room);
  }
  sockets() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1 && !ws.deserializeAttachment()?.gone);
  }
  send(ws, message) {
    try {
      ws.send(JSON.stringify(message));
    } catch {}
  }
  broadcast(message) {
    const data = JSON.stringify(message),
      stale = Date.now() - RECHECK * 3;
    for (const ws of this.sockets()) {
      // A client that stops pinging is no longer re-authorized, so drop it.
      if (ws.deserializeAttachment().checked < stale) this.drop(ws, 4003, "stale");
      else
        try {
          ws.send(data);
        } catch {}
    }
  }
  drop(ws, code, reason) {
    const a = ws.deserializeAttachment() || {};
    ws.serializeAttachment({ ...a, gone: true });
    try {
      ws.close(code, reason);
    } catch {}
  }
  members() {
    const seen = new Map();
    for (const ws of this.sockets()) {
      const a = ws.deserializeAttachment();
      seen.set(a.pid, { pid: a.pid, name: a.name, host: a.uid === this.room.host });
    }
    return [...seen.values()].sort((a, b) => b.host - a.host || a.pid.localeCompare(b.pid));
  }
  sendMembers() {
    const list = this.members(),
      banned = this.room.banned.map(({ pid, name }) => ({ pid, name }));
    for (const ws of this.sockets()) {
      const host = ws.deserializeAttachment().uid === this.room.host;
      this.send(ws, { t: "members", list, ...(host ? { banned } : {}) });
    }
  }
  publicState() {
    const r = this.room;
    return {
      media: r.media,
      play: r.play,
      view: r.view,
      settings: r.settings,
      expires: r.expires,
    };
  }
  async addChat(entry) {
    const message = { id: ++this.room.seq, at: Date.now(), ...entry };
    this.chat.push(message);
    while (this.chat.length > LIMITS.chat) this.chat.shift();
    await this.ctx.storage.put({ chat: this.chat, room: this.room });
    this.broadcast({ t: "chat", m: message });
  }
  async destroy(reason) {
    for (const ws of this.ctx.getWebSockets()) {
      this.send(ws, { t: "closed", reason });
      this.drop(ws, 4002, reason);
    }
    const id = this.room?.id;
    this.room = null;
    this.chat = [];
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return id;
  }
  async schedule() {
    const idle = this.sockets().length ? Infinity : Date.now() + LIMITS.idle;
    await this.ctx.storage.setAlarm(Math.min(this.room.expires, idle));
  }
  async alarm() {
    if (!(await this.load())) return;
    if (Date.now() < this.room.expires && this.sockets().length) return this.schedule();
    const id = await this.destroy("expired");
    await this.db.run("DELETE FROM watch_rooms WHERE id=?", id);
  }

  async fetch(req) {
    const url = new URL(req.url),
      action = url.pathname.slice(1);
    const who = JSON.parse(decodeURIComponent(req.headers.get("x-party")));
    await this.load();

    if (action === "create") {
      const { media, pos, expires, title } = await req.json();
      this.room = {
        id: who.room,
        host: who.uid,
        hostName: who.name,
        title,
        expires,
        media,
        play: { playing: false, pos, at: Date.now(), rate: 1 },
        view: null,
        settings: { control: "host", locked: false, chat: true },
        banned: [],
        joined: {},
        sub: 0,
        seq: 0,
      };
      this.chat = [];
      await this.save();
      await this.ctx.storage.setAlarm(Math.min(expires, Date.now() + LIMITS.idle));
      return json({ ok: true });
    }
    if (action === "destroy") {
      if (this.room && this.room.host === who.uid) await this.destroy("closed");
      return json({ ok: true });
    }
    const room = this.room;
    if (!room || Date.now() >= room.expires) return json({ error: "EXPIRED" }, 404);
    const banned = room.banned.some((x) => x.uid === who.uid),
      isHost = who.uid === room.host,
      online = this.members(),
      present = online.some((x) => x.pid === who.pid),
      full = !present && !isHost && online.length >= LIMITS.members,
      locked = room.settings.locked && !isHost && !room.joined[who.pid];

    if (action === "info")
      return json({
        host: room.hostName,
        title: room.title || "",
        name: who.name,
        media: room.media,
        online: online.length,
        isHost,
        banned,
        locked,
        full,
        expires: room.expires,
      });
    if (banned) return json({ error: "BANNED" }, 403);

    if (action === "socket") {
      const pair = new WebSocketPair(),
        client = pair[0],
        server = pair[1];
      const refuse = (code, reason) => {
        server.accept();
        server.send(JSON.stringify({ t: "refused", reason }));
        server.close(code, reason);
        return new Response(null, { status: 101, webSocket: client });
      };
      if (locked) return refuse(4005, "locked");
      if (full) return refuse(4004, "full");
      const mine = this.sockets().filter((ws) => ws.deserializeAttachment().uid === who.uid);
      if (mine.length >= LIMITS.tabs) this.drop(mine[0], 4006, "replaced");
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        uid: who.uid,
        pid: who.pid,
        name: who.name,
        key: who.key,
        checked: Date.now(),
        tokens: 20,
        last: Date.now(),
        chats: [],
      });
      const first = !room.joined[who.pid];
      room.joined[who.pid] = true;
      if (isHost) room.hostName = who.name;
      await this.save();
      this.send(server, {
        t: "welcome",
        you: { pid: who.pid, host: isHost, name: who.name },
        room: { ...this.publicState(), title: room.title || "" },
        chat: this.chat,
        now: Date.now(),
      });
      this.sendMembers();
      if (first && !isHost) await this.addChat({ sys: "join", name: who.name, pid: who.pid });
      return new Response(null, { status: 101, webSocket: client });
    }
    // Everything below is for people who are actually inside the room.
    if (!present && !isHost) return json({ error: "NOT_MEMBER" }, 403);
    if (action === "who") {
      const pid = url.searchParams.get("pid");
      const target = this.sockets().map((ws) => ws.deserializeAttachment()).find((a) => a.pid === pid);
      return target ? json({ uid: target.uid }) : json({}, 404);
    }
    if (action === "subtitle" && req.method === "GET") {
      const sub = await this.ctx.storage.get("sub");
      return sub ? json(sub) : json({}, 404);
    }
    if (action === "subtitle") {
      if (!isHost && room.settings.control !== "all") return json({ error: "HOST_ONLY" }, 403);
      let body;
      try {
        body = JSON.parse(await req.text());
      } catch {
        return json({}, 400);
      }
      if (body?.media !== room.media.id) return json({ error: "STALE" }, 409);
      if (!Array.isArray(body.cues) || !body.cues.length || body.cues.length > LIMITS.cues) return json({}, 400);
      const cues = body.cues.map((c) => ({
        start: Number(c?.start),
        end: Number(c?.end),
        text: text(c?.text, 600),
      }));
      if (cues.some((c) => !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.text == null)) return json({}, 400);
      const name = text(body.name, 120) || "subtitle",
        version = ++room.sub;
      if (new TextEncoder().encode(JSON.stringify(cues)).length > LIMITS.subtitleBytes) return json({ error: "TOO_LARGE" }, 413);
      await this.ctx.storage.put("sub", { v: version, name, cues });
      room.view = { ...(room.view || {}), sub: { type: "upload", value: String(version), name }, subOn: true };
      await this.save();
      this.broadcast({ t: "view", view: room.view, by: who.pid });
      await this.addChat({ sys: "subtitle", name: online.find((x) => x.pid === who.pid)?.name || who.name, pid: who.pid });
      return json({ v: version });
    }
    return json({}, 404);
  }

  // Sessions can be revoked while a socket is open (logout, block, removal).
  async authorized(a) {
    return !!(await this.db.one(
      "SELECT 1 ok FROM members JOIN sessions ON members.id=sessions.member WHERE sessions.key=? AND sessions.expires>? AND members.id=? AND blocked=0",
      a.key,
      Date.now(),
      a.uid,
    ));
  }

  async webSocketMessage(ws, data) {
    if (!(await this.load())) return this.drop(ws, 4002, "expired");
    let a = ws.deserializeAttachment();
    if (!a || a.gone) return;
    if (typeof data !== "string" || data.length > 4000) return;
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (!m || typeof m.t !== "string") return;
    const now = Date.now();
    // Token bucket: protects the room from a runaway or hostile client.
    const tokens = Math.min(20, a.tokens + ((now - a.last) / 1000) * 6);
    if (tokens < 1) return this.send(ws, { t: "error", code: "slow" });
    a = { ...a, tokens: tokens - 1, last: now };
    if (now - a.checked > RECHECK) {
      if (!(await this.authorized(a))) return this.drop(ws, 4003, "signed-out");
      a.checked = now;
    }
    ws.serializeAttachment(a);

    const room = this.room,
      isHost = a.uid === room.host,
      controls = isHost || room.settings.control === "all";
    if (m.t === "ping") return this.send(ws, { t: "pong", c: m.c, s: now });
    if (m.t === "sync") return this.send(ws, { t: "state", play: room.play, media: room.media.id });

    if (m.t === "chat") {
      const body = typeof m.text === "string" ? m.text.trim().slice(0, LIMITS.chatLength) : "";
      if (!body) return;
      if (!room.settings.chat && !isHost) return this.send(ws, { t: "error", code: "chat-off" });
      const recent = a.chats.filter((x) => now - x < 6000);
      if (recent.length >= 5) return this.send(ws, { t: "error", code: "slow" });
      ws.serializeAttachment({ ...a, chats: [...recent, now] });
      return this.addChat({ name: a.name, pid: a.pid, host: isHost, text: body });
    }
    if (m.t === "react") {
      if (REACTIONS.includes(m.e) && (room.settings.chat || isHost))
        this.broadcast({ t: "react", e: m.e, name: a.name, pid: a.pid });
      return;
    }

    if (["play", "pause", "seek", "rate", "ended"].includes(m.t)) {
      // Commands aimed at the previous episode are ignored.
      if (!controls || m.media !== room.media.id) return this.send(ws, { t: "state", play: room.play, media: room.media.id });
      const play = room.play;
      let pos = Number.isFinite(m.pos) ? clamp(m.pos, 0, 86400) : positionAt(play, now);
      if (m.t === "rate") {
        if (![0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].includes(m.rate)) return;
        room.play = { ...play, pos: positionAt(play, now), at: Math.max(now, play.at), rate: m.rate };
      } else if (m.t === "seek") room.play = { ...play, pos, at: now, ended: false };
      else if (m.t === "play") room.play = { ...play, playing: true, pos, at: now, ended: false };
      else room.play = { ...play, playing: false, pos, at: now, ended: m.t === "ended" };
      await this.save();
      return this.broadcast({ t: "state", play: room.play, media: room.media.id, by: a.pid, name: a.name, action: m.t });
    }

    if (m.t === "view") {
      if (!controls || m.media !== room.media.id || !m.patch || typeof m.patch !== "object") return;
      const view = { ...(room.view || {}) };
      for (const [key, check] of Object.entries(VIEW))
        if (Object.hasOwn(m.patch, key)) {
          const value = check(m.patch[key]);
          if (value !== null) view[key] = value;
        }
      room.view = view;
      await this.save();
      return this.broadcast({ t: "view", view, by: a.pid });
    }

    // Another file of the same episode (quality/version) keeps the position.
    if (m.t === "version") {
      if (!controls) return;
      const media = await partyMedia(this.env, this.db, m.id);
      if (!media || media.show !== room.media.show || media.season !== room.media.season || media.ep !== room.media.ep) return;
      room.media = media;
      room.play = { ...room.play, pos: positionAt(room.play, now), at: now };
      await this.save();
      return this.broadcast({ t: "media", media, play: room.play, view: room.view, same: true });
    }

    if (!isHost) return this.send(ws, { t: "error", code: "host-only" });

    if (m.t === "media") {
      const media = await partyMedia(this.env, this.db, m.id);
      if (!media) return this.send(ws, { t: "error", code: "media" });
      room.media = media;
      room.play = { playing: true, pos: 0, at: now + LIMITS.lead, rate: room.play.rate };
      // Subtitles and audio tracks belong to a file; the look is kept.
      if (room.view) {
        const { sub, quality, offset, ...look } = room.view;
        room.view = { ...look, quality, offset: 0, sub: sub?.type === "embedded" ? sub : null };
      }
      await this.ctx.storage.delete("sub");
      await this.save();
      this.broadcast({ t: "media", media, play: room.play, view: room.view });
      return this.addChat({ sys: "media", name: a.name, pid: a.pid, title: media.title, ep: media.ep, season: media.season, movie: media.movie });
    }
    if (m.t === "settings") {
      if (m.control === "host" || m.control === "all") room.settings.control = m.control;
      if (typeof m.locked === "boolean") room.settings.locked = m.locked;
      if (typeof m.chat === "boolean") room.settings.chat = m.chat;
      if (typeof m.title === "string") room.title = clean(m.title, 60);
      await this.save();
      return this.broadcast({ t: "settings", settings: room.settings, title: room.title || "" });
    }
    if (m.t === "kick") {
      const targets = this.sockets().filter((x) => x.deserializeAttachment().pid === m.pid);
      const target = targets[0]?.deserializeAttachment();
      if (!target || target.uid === room.host) return;
      room.banned.push({ uid: target.uid, pid: target.pid, name: target.name });
      delete room.joined[target.pid];
      await this.save();
      for (const x of targets) {
        this.send(x, { t: "kicked" });
        this.drop(x, 4001, "kicked");
      }
      this.sendMembers();
      return this.addChat({ sys: "kick", name: target.name, pid: target.pid });
    }
    if (m.t === "unban") {
      room.banned = room.banned.filter((x) => x.pid !== m.pid);
      await this.save();
      return this.sendMembers();
    }
    if (m.t === "delete") {
      this.chat = this.chat.filter((x) => x.id !== m.id);
      await this.ctx.storage.put("chat", this.chat);
      return this.broadcast({ t: "deleted", id: m.id });
    }
    if (m.t === "close") {
      // Remove the link first so nobody can join while sockets are closing.
      await this.db.run("DELETE FROM watch_rooms WHERE id=?", room.id);
      await this.destroy("closed");
    }
  }

  async gone(ws) {
    if (!(await this.load())) return;
    const a = ws.deserializeAttachment();
    if (a && !a.gone) ws.serializeAttachment({ ...a, gone: true });
    this.sendMembers();
    // Nobody is watching: keep the place for whoever comes back.
    const play = this.room.play;
    if (!this.sockets().length && play.playing) {
      this.room.play = { ...play, playing: false, pos: positionAt(play, Date.now()), at: Date.now() };
      await this.save();
    }
    await this.schedule();
  }
  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {}
    await this.gone(ws);
  }
  async webSocketError(ws) {
    await this.gone(ws);
  }
}
