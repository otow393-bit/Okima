import {playable,canonicalStatus,statuses} from "./library-rules.mjs";
import { feedbackConfigured, deliverFeedback } from "./feedback.mjs";
import { manageDrive } from "./drive-manager.mjs";
import { drive, driveAsset } from "./sync.mjs";
import { telegramLogin, telegramConfig, telegramWebhook, clearTelegramCookie, ensureTelegram, getTelegramAccount, publicAccount, createPairCode, claimPairCode, telegramAdminStatus, setupTelegram, toggleTelegramNotifications, notifyTelegram, telegramMaintenance, deleteTelegramAccount } from "./telegram.mjs";
import { genreIndex, discover } from "./discovery.mjs";
import { ownerAction, isOwner } from "./admin-auth.mjs";
import { art } from "./anime.mjs";
import { partyRoute, closeRoomsOf, cleanupParties } from "./party.mjs";
export { WatchRoom } from "./party.mjs";
import { searchMetadata, searchDetails } from "./metadata-search.mjs";
const cookie = (name, value, age) =>
  "__Host-" +
  name +
  "=" +
  value +
  "; Path=/; Max-Age=" +
  age +
  "; Secure; HttpOnly; SameSite=Lax";
const json = (value, status = 200) =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
function redirect(url, ...cookies) {
  const headers = new Headers({
    Location: url,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  cookies.forEach((c) => headers.append("Set-Cookie", c));
  return new Response(null, { status: 303, headers });
}
async function requestJSON(url, opts) {
  const r = await fetch(url, {...opts,signal:AbortSignal.timeout(12000)});
  if (!r.ok) throw Error("upstream error");
  return r.json();
}
const random = () => crypto.randomUUID() + crypto.randomUUID();
// Owner-controlled sign-in wall. A missing table or row means sign-in is
// required, so the site stays closed until the owner opens it from the panel.
async function loginRequired(db) {
  try {
    const row = await db.one("SELECT value FROM app_settings WHERE k='require_login'");
    return row?.value !== "0";
  } catch (e) {
    if (/no such table/i.test(String(e?.message))) return true;
    throw e;
  }
}
async function saveLoginRequired(db, on) {
  await db.run("CREATE TABLE IF NOT EXISTS app_settings(k TEXT PRIMARY KEY, value TEXT NOT NULL)");
  await db.run("INSERT OR REPLACE INTO app_settings VALUES('require_login',?)", on ? "1" : "0");
}
// The only routes open to a visitor without an account while the site is open.
// Personal account and management routes are never on this list.
const guestRoute = (p) =>
  ["/api/list", "/api/search", "/api/genres", "/api/show", "/api/ticket"].includes(p) ||
  p.startsWith("/api/play/") ||
  p.startsWith("/api/image/");
async function digest(key) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
async function readProfileImageBody(req,max){
  const declared=Number(req.headers.get("Content-Length")||0);
  if(declared>max||!req.body)return null;
  const reader=req.body.getReader(), chunks=[];
  let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>max){await reader.cancel();return null;}
      chunks.push(value);
    }
  }catch{return null;}
  finally{reader.releaseLock();}
  const out=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.byteLength;}
  return out;
}
function isProfileCover(a){
  // Read JPEG frame dimensions without allocating decoded image memory.
  let i=2;
  while(i+4<a.length){
    if(a[i++]!==255)return false;
    while(a[i]===255)i++;
    const marker=a[i++];
    if(marker===0xda||marker===0xd9)return false;
    if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
    const length=(a[i]<<8)|a[i+1];
    if(length<2||i+length>a.length)return false;
    if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
      if(length<8)return false;
      const h=(a[i+3]<<8)|a[i+4],w=(a[i+5]<<8)|a[i+6];
      return w===1200&&h===500;
    }
    i+=length;
  }
  return false;
}
// The translation model cuts off long input, so each line is sent as short
// pieces that end at a sentence, or at a space when a sentence is too long.
function textPieces(text, max = 400) {
  return text.split(/\r?\n/).map((line) => {
    const pieces = [];
    let rest = line.trim();
    while (rest.length > max) {
      const head = rest.slice(0, max + 1);
      let cut = Math.max(...[". ", "! ", "? ", "; "].map((mark) => head.lastIndexOf(mark))) + 1;
      if (cut < max / 3) cut = head.lastIndexOf(" ");
      if (cut < 1) cut = max;
      pieces.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) pieces.push(rest);
    return pieces;
  });
}
async function route(req, env) {
  const url = new URL(req.url),
    p = url.pathname;
  if (!p.startsWith("/api/")) return env.ASSETS.fetch(req);
  if (url.origin !== env.ORIGIN) return json({ error: "ORIGIN" }, 403);
  const cookies = Object.fromEntries(
    (req.headers.get("Cookie") || "").split("; ").map((v) => v.split("=")),
  );
  const sid = cookies["__Host-okima"] || cookies["__Host-okima-tg"];
  const db = database(env),
    q = Object.fromEntries(url.searchParams),
    post = req.method === "POST";
  // Bot webhooks are server-to-server: use Telegram's secret header, not browser Origin.
  if (p === "/api/telegram/webhook") return telegramWebhook(req,env,db);
  if (
    req.method !== "GET" &&
    (!post || req.headers.get("Origin") !== env.ORIGIN)
  )
    return json({}, 403);
  if (p === "/api/telegram/login")
    // An open site has no approval queue for Mini App visitors either.
    return telegramLogin(req, (await loginRequired(db)) ? env : { ...env, MEMBERS_ONLY: "off" }, db, sid);
  if (p === "/api/telegram/config" && !post) return json(await telegramConfig(env,db));
  if (
    p === "/api/mirror" &&
    post &&
    env.MIRROR_SECRET &&
    req.headers.get("Authorization") === "Bearer " + env.MIRROR_SECRET
  ) {
    const { folder } = await req.json();
    const root = env.FOLDER_ID.split(",")
      .map((x) => x.trim())
      .find((x) => x === folder);
    const row = root
      ? { root, parent: root, dir: "" }
      : await db.one(
          "SELECT s.source parent,d.root,d.dir,d.show FROM shows s JOIN dirs d ON d.id=s.source WHERE s.source=?",
          folder,
        );
    if (
      !row ||
      !env.FOLDER_ID.split(",")
        .map((x) => x.trim())
        .includes(row.root)
    )
      return json({}, 404);
    if (
      await db.one(
        "SELECT id FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=?",
        row.root,
      )
    )
      return json({ busy: true }, 409);
    await enqueue(db, "scan:" + row.parent, {
      ...row,
      partial: true,
      stamp: now(),
    });
    return json({ queued: true }, 202);
  }
  const destination = value => {
    try {
      const u=new URL(value||"/",env.ORIGIN);
      if(u.origin===env.ORIGIN && /^\/(?:browse|account|alerts|history|party(?:\/[\w-]+)?|anime\/[\w-]+|watch\/[\w-]+\/[\w-]+)?$/.test(u.pathname))
        return u.pathname+u.search;
    } catch {}
    return "/";
  };
  const callback = env.ORIGIN + "/api/callback";
  if (p === "/api/login") {
    const state = random();
    const params = new URLSearchParams({
      client_id: env.GOOGLE_ID,
      redirect_uri: callback,
      response_type: "code",
      scope: "openid email profile",
      state,
      prompt: "select_account",
    });
    return redirect(
      "https://accounts.google.com/o/oauth2/v2/auth?" + params,
      cookie("state", state, 600),
      cookie("next",encodeURIComponent(destination(q.next).slice(0,800)),600),
    );
  }
  if (p === "/api/callback") {
    const code = url.searchParams.get("code");
    if (!cookies["__Host-state"] || q.state!==cookies["__Host-state"]) return json({},403);
    let next="/";
    try{next=destination(decodeURIComponent(cookies["__Host-next"]||""));}catch{}
    const failed=reason=>redirect(next+(next.includes("?")?"&":"?")+"loginError="+reason,cookie("state","",0),cookie("next","",0));
    if(!code) return failed("cancelled");
    try {
    const token = await requestJSON("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: env.GOOGLE_ID,
        client_secret: env.GOOGLE_SECRET,
        redirect_uri: callback,
        code,
        grant_type: "authorization_code",
      }),
    });
    const user = await requestJSON(
      "https://openidconnect.googleapis.com/v1/userinfo",
      { headers: { Authorization: "Bearer " + token.access_token } },
    );
    if (!user.sub || !user.email || user.email_verified !== true)
      return failed("google");
    if((await db.one("SELECT blocked FROM members WHERE id=?",user.sub))?.blocked) return failed("blocked");
    const value = random();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO members(id,email) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email",
      ).bind(user.sub, user.email),
      env.DB.prepare("DELETE FROM sessions WHERE expires<=?").bind(Date.now()),
      env.DB.prepare(
        "INSERT INTO sessions(key,member,expires) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM members WHERE id=? AND blocked=0)",
      ).bind(await digest(value), user.sub, Date.now() + 604800000,user.sub),
    ]);
    await db.run(
      "INSERT OR REPLACE INTO devices VALUES(?,?)",
      await digest(value),
      (req.headers.get("User-Agent") || "").slice(0, 220),
    );
    // Kept apart from the profile name: only a suggestion for watch-party rooms.
    const googleName = String(user.name || "").trim().slice(0, 40);
    if (googleName) await db.run("INSERT INTO profile(id,data) VALUES(?,json_object('googleName',?)) ON CONFLICT(id) DO UPDATE SET data=json_set(profile.data,'$.googleName',?)", user.sub, googleName, googleName);
    return redirect(
      next,
      cookie("next","",0),
      cookie("state", "", 0),
      clearTelegramCookie(),
      cookie("okima", value, 604800),
    );
    } catch {return failed("google");}
  }
  if (
    p === "/api/logout" &&
    req.method === "POST" &&
    req.headers.get("Origin") === env.ORIGIN
  ) {
    if (sid)
      await env.DB.prepare("DELETE FROM sessions WHERE key=?")
        .bind(await digest(sid))
        .run();
    return redirect("/", cookie("okima", "", 0), clearTelegramCookie());
  }
  const adminToken = cookies["__Host-okima-owner"];
  if (p === "/api/owner/login" || p === "/api/owner/logout")
    return ownerAction(req, env, db, adminToken, p.endsWith("/logout"));
  const management = p.startsWith("/api/admin/");
  const owner =
    (management || p.startsWith("/api/image/")) &&
    (await isOwner(db, env, adminToken));
  const user = sid
    ? await env.DB.prepare(
        "SELECT email,id FROM members JOIN sessions ON members.id=sessions.member WHERE sessions.key=? AND sessions.expires>? AND blocked=0",
      )
        .bind(await digest(sid), Date.now())
        .first()
    : null;

  const uid = owner ? "owner:local" : (user?.id ?? null),
    // Playback tickets are bound to the session; guests share the "guest" binding.
    key = !uid ? "guest" : sid ? await digest(sid) : "";
  const membership = user
    ? await db.one("SELECT role FROM roles WHERE id=?", user.id)
    : null;
  const role = owner
    ? "owner"
    : membership?.role === "editor"
      ? "editor"
      : user
        ? "member"
        : "guest";
  const admin = owner || role === "editor";
  if (p === "/api/admin/session")
    return json({ admin, role, email: owner ? null : user?.email });
  if (management && !admin) return json({error:"admin_session"}, 403);
  if (p === "/api/admin/drive-manager") return owner ? manageDrive(env,req,drive,driveAsset) : json({},403);
  if (p === "/api/telegram/pair" && post)
    return claimPairCode(req,env,db,user,sid);
  const telegramMe = p === "/api/me" && env.TELEGRAM_BOT_TOKEN && uid
    ? await (async () => {await ensureTelegram(db); return publicAccount(await getTelegramAccount(db,uid));})()
    : null;
  if (
    uid &&
    env.MEMBERS_ONLY === "on" &&
    !owner &&
    !membership &&
    uid !== env.ADMIN_SUB &&
    (await loginRequired(db))
  )
    return p === "/api/me" ? json({ pending: true, telegram: telegramMe }) : json({}, 403);
  if (p === "/api/me")
    return json({
      downloadEnabled: env.DOWNLOAD_ENABLED!=="off",
      guest: !uid && !(await loginRequired(db)),
      email: user?.email,
      telegram: telegramMe,
      telegramEnabled: !!env.TELEGRAM_BOT_TOKEN,
      // A signed-in Telegram-only account can still enter a website link code
      // here (open site). claimPairCode() checks every condition again.
      telegramLinkable: !!telegramMe && !telegramMe.linked && !membership,
      feedbackEnabled: !!uid && feedbackConfigured(env),
      historyKey: uid ? await digest("watch:"+uid) : null,
      role: user ? "member" : "guest",
      admin: false,
      profile: uid
        ? JSON.parse(
            (await db.one("SELECT data FROM profile WHERE id=?", uid))?.data ||
              "{}",
          )
        : null,
    });
  if (!uid && (!guestRoute(p) || (await loginRequired(db))))
    return json({}, 401);
  if (p.startsWith("/api/play/")) return stream(req, env, db, key, p, uid);
  if (p.startsWith("/api/image/")) {
    if (/^(avatar|profile-cover):/.test(p.split("/").pop())) return json({}, 404);
    const img = await db.one(
      "SELECT * FROM images WHERE id=?",
      p.split("/").pop(),
    );
    return img
      ? new Response(new Uint8Array(img.bytes), {
          headers: {
            "Content-Type": img.mime,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private,max-age=3600",
          },
        })
      : json({}, 404);
  }
  if (
    (
      await db.one(
        "INSERT INTO limits VALUES(?,1) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n",
        // Guests are limited per IP, with more room for shared mobile addresses.
        Math.floor(now() / 60000) + ":" + (uid || "guest:" + (req.headers.get("CF-Connecting-IP") || "local")),
      )
    ).n > (uid ? 180 : 600)
  )
    return json({}, 429);

  // Watch parties need a real account: kicking and chat names depend on it.
  if (p.startsWith("/api/party/")) return user ? partyRoute(req, env, db, user.id, key, p) : json({}, 401);
  if (p === "/api/telegram/pair-code" && post) return createPairCode(req,env,db,user);
  if (p === "/api/telegram/notifications" && post) return toggleTelegramNotifications(req,env,db,user);
  if (p === "/api/avatar" || p === "/api/profile-cover") {
    const cover=p==="/api/profile-cover", field=cover?"cover":"avatar",
      imageId=(cover?"profile-cover:":"avatar:")+uid,
      jsonPath="$."+field, limit=cover?500000:250000;
    if (!post) {
      const img = await db.one("SELECT bytes FROM images WHERE id=?", imageId);
      return img
        ? new Response(new Uint8Array(img.bytes), {
            headers: {
              "Content-Type": "image/jpeg",
              "Cache-Control": "private,no-store",
              "X-Content-Type-Options": "nosniff",
            },
          })
        : json({}, 404);
    }
    const mime=req.headers.get("Content-Type");
    if (mime === "application/json") {
      const raw=await readProfileImageBody(req,1000);
      if(!raw)return json({},400);
      let body;
      try{body=JSON.parse(new TextDecoder().decode(raw));}catch{return json({},400);}
      if (body?.remove !== true) return json({}, 400);
      await db.batch([
        db.stmt("DELETE FROM images WHERE id=?", imageId),
        db.stmt("INSERT INTO profile(id,data) VALUES(?, '{}') ON CONFLICT(id) DO UPDATE SET data=json_remove(profile.data,?)",uid,jsonPath),
      ]);
    } else {
      if(mime!=="image/jpeg")return json({},400);
      const a=await readProfileImageBody(req,limit);
      if(!a)return json({},cover?413:400);
      if(a.length<4||a[0]!==255||a[1]!==216||a[a.length-2]!==255||a[a.length-1]!==217)
        return json({},400);
      // A cover is always a bounded 1200×500 JPEG generated by the crop editor.
      if(cover&&!isProfileCover(a))return json({},400);
      await db.batch([
        db.stmt("INSERT OR REPLACE INTO images VALUES(?,?,?)",imageId,"image/jpeg",a.buffer),
        db.stmt("INSERT INTO profile(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=json_set(profile.data,?,?)",
          uid,JSON.stringify({[field]:p}),jsonPath,p),
      ]);
    }
    return json({ ok: true });
  }
  if (p === "/api/admin/image" && post) {
    const mime = req.headers.get("Content-Type"),
      id = uuid();
    if (!["image/jpeg", "image/png", "image/webp"].includes(mime))
      return json({}, 400);
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > 1200000) return json({}, 413);
    await db.run("INSERT INTO images VALUES(?,?,?)", id, mime, bytes);
    return json({ url: "/api/image/" + id });
  }
  if (
    post &&
    (!req.headers.get("Content-Type")?.startsWith("application/json") ||
      Number(req.headers.get("Content-Length")) > 48000)
  )
    return json({}, 400);
  const b = post ? await req.json().catch(() => null) : {};
  if (!b || typeof b !== "object") return json({}, 400);
  const id = String(b.id || q.id || ""),
    ok = () => json({ ok: true }),
    log = () =>
      db.run(
        "INSERT INTO audit VALUES(?,?,?,?)",
        now(),
        uid,
        p,
        id.slice(0, 150),
      );
  if (p === "/api/feedback" && post) return deliverFeedback(env,db,uid,b);
  if (p === "/api/account" && post) {
    if(typeof b.name==="string" && b.name.length>90) return json({error:"name_length"},400);
    if (
      Object.entries(b).some(
        ([k, v]) =>
          ![
            "action",
            "name",
            "avatar",
            "quality",
            "audio",
            "sub",
            "speed",
            "auto",
          ].includes(k) ||
          !(typeof v === "string" || typeof v === "boolean") ||
          String(v).length > 90,
      )
    )
      return json({}, 400);
    if (b.action === "remove" || b.action === "logoutAll") {
      if (b.action === "remove") await ensureStats(db);
      if (b.action === "remove") await closeRoomsOf(env, db, uid);
      await db.run(
        "DELETE FROM devices WHERE k IN (SELECT key FROM sessions WHERE member=?)",
        uid,
      );
      const tables =
        b.action === "remove"
          ? ["sessions", "profile", "roles", "fav", "history", "seen", "downloads", "members"]
          : ["sessions"];
      await db.batch(
        tables.map((t) =>
          db.stmt(
            "DELETE FROM " +
              t +
              " WHERE " +
              (t === "sessions"
                ? "member"
                : ["fav", "history", "seen", "downloads"].includes(t)
                  ? "uid"
                  : "id") +
              "=?",
            uid,
          ),
        ),
      );
      if (b.action === "remove") {
        await db.run("DELETE FROM images WHERE id IN (?,?)", "avatar:" + uid, "profile-cover:" + uid);
        await deleteTelegramAccount(db,uid);
      }
      return ok();
    }
    await db.run(
      "INSERT INTO profile(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=json_patch(profile.data,excluded.data)",
      uid,JSON.stringify(b),
    );
    return ok();
  }
  if (p === "/api/sessions")
    return json(
      (
        await db.all(
          "SELECT key,expires,agent FROM sessions LEFT JOIN devices ON key=k WHERE member=? AND expires>?",
          uid,
          now(),
        )
      ).map((x) => ({
        expires: x.expires,
        agent: x.agent,
        current: x.key === key,
      })),
    );
  if (p === "/api/favorite" && post) {
    if (b.on)
      await db.run("INSERT OR IGNORE INTO fav SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)", uid, id, now(), id);
    else await db.run("DELETE FROM fav WHERE uid=? AND show=?", uid, id);
    return ok();
  }
  const fields = "s.id,s.name,s.meta,s.updated,s.hidden,s.featured";
  const offset = Math.min(100000, Math.max(0, parseInt(q.offset) || 0));
  const visible =
    `s.hidden=0 AND EXISTS(SELECT 1 FROM media m WHERE m.show=s.id AND ${playable(env)})`;
  if (p === "/api/genres" && !post) return json(await genreIndex(db, visible));
  const discovery = p === "/api/search" && post;
  if (p === "/api/list" || p === "/api/admin/list" || discovery) {
    const q = discovery
      ? Object.fromEntries(
          [
            "q",
            "movie",
            "genres",
            "status",
            "year",
            "saved",
            "lang",
            "quality",
            "collection",
            "sort",
          ]
            .filter((k) => typeof b[k] === "string")
            .map((k) => [k, b[k].trim()]),
        )
      : Object.fromEntries(url.searchParams);
    if (
      discovery &&
      (Object.values(q).some((x) => x.length > 320) || (!q.q && !q.genres))
    )
      return json({}, 400);
    const cond = management ? ["1"] : [visible],
      args = [uid];
    if (q.saved) cond.push("f.uid IS NOT NULL");
    if (q.featured) cond.push("s.featured>0");
    if (q.draft) cond.push("s.hidden=1");
    if (q.movie)
      cond.push("json_extract(meta,'$.movie')=" + (q.movie === "1" ? 1 : 0));
    if (q.q && !discovery) {
      cond.push(
        "instr(replace(replace(replace(replace(replace(lower(s.name||s.meta),' ',''),'-',''),'ي','ی'),'ك','ک'),'‌',''),?)>0",
      );
      args.push(norm(q.q));
    }
    if (q.status) {
      const code=canonicalStatus(q.status);
      cond.push("lower(json_extract(meta,'$.status')) IN (SELECT lower(value) FROM json_each(?))");
      args.push(JSON.stringify([code,...(Object.hasOwn(statuses,code)?statuses[code]:[])]));
    }
    if (q.year) {
      cond.push("CAST(json_extract(meta,'$.year') AS TEXT)=?");
      args.push(norm(q.year));
    }
    for (const k of discovery ? ["collection"] : ["genres", "collection"])
      if (q[k]) {
        cond.push(
          "instr(lower(CAST(json_extract(meta,'$." +
            k +
            "') AS TEXT)),lower(?))>0",
        );
        args.push(q[k]);
      }
    if(q.quality || q.lang) {
      const tests=[];
      for(const k of ["quality","lang"]) if(q[k]){
        let value=q[k].trim().toLowerCase().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)%16));
        const group=k==="lang"?[["fa","fas","per","farsi","فارسی"],["ja","jp","jpn","japanese","ژاپنی"],["en","eng","english","انگلیسی"],["ar","ara","arabic","عربی"]].find(a=>a.includes(value)):null;
        const terms=group||(/^\d{3,4}p?$/.test(value)?[value.replace(/p$/,""),value.replace(/p$/,"")+"p"]:[value]);
        let hay="lower(coalesce(m.version,'')||' '||coalesce(m.name,'')||' '||coalesce(pr.version,''))";
        for(const ch of ["_","-",".","[","]","(",")","/","|",","])hay="replace("+hay+",'"+ch+"',' ')";
        tests.push("("+terms.map(()=> "instr(' '||"+hay+"||' ',?)>0").join(" OR ")+")");
        args.push(...terms.map(x=>" "+x+" "));
      }
      cond.push(`EXISTS(SELECT 1 FROM media m LEFT JOIN probes pr ON pr.parent=m.parent AND pr.name=m.name WHERE m.show=s.id AND ${playable(env)} AND ${tests.join(" AND ")})`);
    }
    const sorts = {
      score: "json_extract(meta,'$.score') DESC",
      name: "coalesce(nullif(trim(json_extract(s.meta,'$.title')),''),s.name) COLLATE NOCASE",
      popular: "views DESC",
      latest: "last DESC",
    };
    const sort = Object.hasOwn(sorts, q.sort)
      ? sorts[q.sort]
      : discovery
        ? "last DESC"
        : "s.featured DESC,s.updated DESC";
    if (discovery) {
      const query = q.q || "",
        smart = b.smart === true && !!query;
      const sql =
        `SELECT s.id,s.name,s.meta,(SELECT max(added) FROM media m WHERE m.show=s.id AND ${playable(env)}) last,` +
        (q.sort === "popular"
          ? "(SELECT count(*) FROM history h JOIN media m ON h.media=m.id WHERE m.show=s.id) views,"
          : "") +
        "(SELECT h.pos/max(h.duration,1) FROM history h JOIN media m ON m.id=h.media WHERE m.show=s.id AND h.uid=? ORDER BY stamp DESC LIMIT 1) progress FROM shows s LEFT JOIN fav f ON f.show=s.id AND f.uid=? WHERE " +
        cond.join(" AND ") +
        " ORDER BY " +
        sort +
        ",s.id";
      return json(
        await discover({
          db,
          env,
          // All guests share one AI search quota, which protects the Gemini key.
          uid: uid || "guest",
          query,
          smart,
          cacheId: smart ? await digest(JSON.stringify([uid, query])) : "",
          filter: q,
          sql,
          args: [uid, ...args],
        }),
      );
    }
    // The panel shows how many episodes each title really has: several versions
    // of one episode count once, and unsupported containers are reported apart.
    const counts = management
      ? `(SELECT count(DISTINCT coalesce(m.season,1)||':'||coalesce(m.ep,1)) FROM media m WHERE m.show=s.id AND ${playable(env)}) episode_total,
 (SELECT count(*) FROM media m WHERE m.show=s.id AND m.active=1 AND m.kind='archive') unsupported,`
      : "";
    const rows = await db.all(
      `SELECT ${fields},${counts}f.since,(SELECT max(added) FROM media m WHERE m.show=s.id AND ${playable(env)}) last,
 (SELECT count(*) FROM history h JOIN media m ON h.media=m.id WHERE m.show=s.id) views,
 (SELECT h.pos/max(h.duration,1) FROM history h JOIN media m ON h.media=m.id WHERE m.show=s.id AND h.uid=? ORDER BY stamp DESC LIMIT 1) progress
 FROM shows s LEFT JOIN fav f ON f.show=s.id AND f.uid=? WHERE ${cond.join(" AND ")} ORDER BY ${sort},s.id LIMIT 24 OFFSET ?`,
      uid,
      ...args,
      offset,
    );
    return json(
      rows.map(({ episode_total, ...x }) => ({
        ...x,
        ...JSON.parse(x.meta),
        // Set after the metadata, so a stored field can never replace the count.
        ...(management ? { episodes: episode_total } : {}),
        meta: undefined,
      })),
    );
  }
  if (p === "/api/stats" && !post) {
    await ensureStats(db);
    // One row per episode: several versions of an episode count once.
    const w=`WITH w AS (SELECT m.show,m.season,m.ep,max(max(h.pos,coalesce(v.best,0))) best,max(coalesce(v.done,0) OR h.pos>=h.duration*0.96) done,max(h.stamp) stamp FROM history h JOIN media m ON m.id=h.media LEFT JOIN seen v ON v.uid=h.uid AND v.media=h.media WHERE h.uid=? AND ${playable(env)} GROUP BY m.show,m.season,m.ep) `;
    const totals=await db.one(w+"SELECT coalesce(sum(best),0) seconds,coalesce(sum(done),0) episodes FROM w",uid);
    const shows=await db.all(w+`SELECT s.id,coalesce(json_extract(s.meta,'$.title'),s.name) title,json_extract(s.meta,'$.cover') cover,s.meta meta,(SELECT count(*) FROM (SELECT DISTINCT season,ep FROM media m WHERE m.show=s.id AND ${playable(env)})) total,sum(w.done AND EXISTS(SELECT 1 FROM media a WHERE a.show=w.show AND a.season IS w.season AND a.ep IS w.ep AND  ${playable(env,'a')})) done,max(w.stamp) stamp FROM w JOIN shows s ON s.id=w.show WHERE s.hidden=0 GROUP BY s.id ORDER BY stamp DESC`,uid);
    const d=await db.one("SELECT coalesce(sum(d.n),0) n FROM downloads d JOIN media m ON m.id=d.media WHERE d.uid=?",uid);
    return json({...totals,downloads:d.n,shows:shows.filter(x=>x.total>0).map(withAbout)});
  }
  if (p === "/api/history" && !post) {
    await ensureStats(db);
    const limit = Math.min(50,Math.max(1,parseInt(q.limit)||50));
    const filter=q.view==="progress"?" AND h.duration>0 AND h.pos>0 AND h.pos/h.duration<0.96":
      q.view==="completed"?" AND h.duration>0 AND h.pos/h.duration>=0.96":"";
    const show=q.show ? " AND m.show=?" : "";
    return json((await db.all(
      `SELECT h.*,coalesce(v.done,0) watched,m.show,m.name,m.ep,m.season,m.version,coalesce(json_extract(s.meta,'$.title'),s.name) title,json_extract(s.meta,'$.cover') cover,json_extract(s.meta,'$.banner') banner,s.meta meta FROM history h JOIN media m ON m.id=h.media JOIN shows s ON s.id=m.show LEFT JOIN seen v ON v.uid=h.uid AND v.media=h.media WHERE h.uid=? AND ${playable(env)} AND s.hidden=0`+filter+show+" ORDER BY h.stamp DESC,h.media DESC LIMIT ? OFFSET ?",
      uid,...(q.show?[String(q.show)]:[]),limit,offset)).map(withAbout));
  }
  if (p === "/api/alerts")
    return json(
      await db.all(
        `SELECT m.show,m.season,m.ep,min(m.added) added,json_extract(s.meta,'$.title') title FROM fav f JOIN shows s ON s.id=f.show JOIN media m ON m.show=s.id WHERE f.uid=? AND s.hidden=0 AND ${playable(env)} GROUP BY m.show,m.season,m.ep HAVING min(m.added)>f.since ORDER BY added DESC LIMIT 50`,
        uid,
      ),
    );
  if (p === "/api/show" || p === "/api/admin/show") {
    const s = await db.one(
      "SELECT " + fields + " FROM shows s WHERE s.id=?",
      id,
    );
    if (!s || (s.hidden && !management)) return json({}, 404);
    const entries = await db.all(
      `SELECT m.id,m.name,m.season,m.ep,m.kind,CASE WHEN m.manual=1 THEN m.version ELSE coalesce(pr.version,m.version) END version,m.size,h.pos,h.duration,h.stamp progressStamp,coalesce(c.descr,pr.descr) descr FROM media m LEFT JOIN probes pr ON m.parent=pr.parent AND m.name=pr.name LEFT JOIN history h ON h.media=m.id AND h.uid=? LEFT JOIN media_config c ON c.id=m.id WHERE m.show=? AND m.active=1 AND m.kind IN (${management ? "'video','sub','archive'" : "'video','sub'"}) AND (m.kind<>'video' OR ${playable(env)}) AND (m.root IS NULL OR m.root='' OR m.root IN (SELECT value FROM json_each(?))) ORDER BY m.season,m.ep,m.version`,
      uid,
      id,JSON.stringify(String(env.FOLDER_ID||"").split(",").map(x=>x.trim())),
    );
    return json({
      ...s,
      ...JSON.parse(s.meta),
      meta: undefined,
      entries,
      marks: await db.all("SELECT * FROM marks WHERE show=?", id),
      saved: !!(await db.one(
        "SELECT 1 FROM fav WHERE uid=? AND show=?",
        uid,
        id,
      )),
    });
  }
  if ((p === "/api/ticket" || p === "/api/progress") && post) {
    const m = await db.one(
      "SELECT m.root,m.kind,m.name FROM media m JOIN shows s ON s.id=m.show WHERE m.id=? AND s.hidden=0 AND m.active=1 AND m.kind IN ('video','sub')",
      id,
    );
    if (
      !m ||
      (m.root &&
        !env.FOLDER_ID.split(",")
          .map((x) => x.trim())
          .includes(m.root))
    )
      return json({}, 404);
    if (p === "/api/progress") {
      if (
        m.kind!=="video" ||
        !Number.isFinite(b.pos) ||
        !Number.isFinite(b.duration) ||
        b.pos < 0 ||
        b.duration <= 0 ||
        b.pos > b.duration + 1
      )
        return json({}, 400);
      const currentTime=now();
      // The optional client timestamp makes retries from a disconnected device
      // unable to overwrite a later viewing position from another device.
      if(b.at!=null && (!Number.isFinite(b.at)||b.at<currentTime-7*86400000||b.at>currentTime+300000))
        return json({},400);
      const stamp=b.at==null?currentTime:Math.min(currentTime,Math.trunc(b.at));
      await ensureStats(db).catch(()=>{});
      await db.run(
        "INSERT INTO history(uid,media,pos,duration,stamp) VALUES(?,?,?,?,?) ON CONFLICT(uid,media) DO UPDATE SET pos=excluded.pos,duration=excluded.duration,stamp=excluded.stamp WHERE excluded.stamp>=history.stamp",
        uid,id,Math.min(b.pos,b.duration),b.duration,stamp
      );
      try{await db.run(
        "INSERT INTO seen VALUES(?,?,?,?) ON CONFLICT(uid,media) DO UPDATE SET best=max(best,excluded.best),done=max(done,excluded.done)",
        uid,id,Math.min(b.pos,b.duration),b.pos>=b.duration*0.96?1:0
      );}catch{}
      return ok();
    }
    if(b.download && (env.DOWNLOAD_ENABLED==="off" || m.kind!=="video" || !/\.(mp4|m4v|mov|webm|mkv)$/i.test(m.name)))return json({},403);
    if(b.download&&uid) await ensureStats(db);
    if(typeof b.renew==="string"){
      const result=await db.run("UPDATE tickets SET expires=? WHERE k=? AND media=? AND session=? AND expires>?",now()+14400000,b.renew,id,key,now());
      return result.meta.changes?ok():json({},404);
    }
    const t = uuid();
    await db.run(
      "INSERT INTO tickets SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM media WHERE id=?)",
      t,
      key,
      id,
      now() + 14400000,
      id,
    );
    return json({ url: "/api/play/" + t + "/main" });
  }
  if (management) {
    if (p === "/api/admin/sync-status" && !post)
      return json(await scanStatus(env, db));
    if (p === "/api/admin/stats")
      return json({
        sync: await scanStatus(env, db),
        stats: await db.one(
          "SELECT count(*) files,COALESCE(sum(size),0) bytes,(SELECT count(*) FROM shows) shows,(SELECT count(*) FROM members) users,(SELECT count(*) FROM history) plays,(SELECT count(*) FROM jobs) pending FROM media WHERE active=1",
        ),
        jobs: await db.all(
          "SELECT id,substr(task,1,4) task,tries,error,due FROM jobs ORDER BY tries DESC,id LIMIT 50",
        ),
        logs: await db.all("SELECT * FROM audit ORDER BY stamp DESC LIMIT 30"),
        duplicates: await db.all(
          "SELECT min(name) name,count(*) n FROM media WHERE hash IS NOT NULL AND active=1 AND kind='video' GROUP BY hash HAVING count(*)>1 LIMIT 30",
        ),
      });
    if (p === "/api/admin/telegram" && owner && !post) return json({...await telegramAdminStatus(env,db),feedbackConfigured:feedbackConfigured(env)});
    if (p === "/api/admin/feedback-test" && post) return owner && b.confirm===true ? deliverFeedback(env,db,uid,b,true) : json({},403);
    if (p === "/api/admin/users" && owner) {
      if(env.TELEGRAM_BOT_TOKEN) {
        await ensureTelegram(db);
        return json(await db.all("SELECT m.*,r.role,t.tg_id telegram_id,t.name telegram_name,t.username telegram_username FROM members m LEFT JOIN roles r ON r.id=m.id LEFT JOIN telegram_accounts t ON t.member=m.id ORDER BY CASE WHEN r.role IS NULL AND m.blocked=0 THEN 0 ELSE 1 END,m.email LIMIT 500 OFFSET ?",offset));
      }
      return json(await db.all("SELECT m.*,r.role FROM members m LEFT JOIN roles r ON r.id=m.id ORDER BY email LIMIT 500 OFFSET ?",offset));
    }
    if (p === "/api/admin/search" && q.q) {
      try {
        return json(await searchMetadata(env, q.q));
      } catch (e) {
        console.warn("Metadata lookup:", String(e));
        return json({ error: "Metadata providers unavailable" }, 503);
      }
    }
    if (p === "/api/admin/search-details" && q.title)
      return json(await searchDetails(env, q));
    if (p === "/api/admin/access") {
      if (!owner) return json({}, 403);
      if (post) {
        if (typeof b.requireLogin !== "boolean") return json({}, 400);
        await saveLoginRequired(db, b.requireLogin);
        await db.run("INSERT INTO audit VALUES(?,?,?,?)", now(), uid, p, b.requireLogin ? "on" : "off");
      }
      return json({
        requireLogin: await loginRequired(db),
        approval: env.MEMBERS_ONLY === "on",
      });
    }
    if (!post) return json({}, 404);
    if (p === "/api/admin/auto-sync") {
      if (!env.DRIVE_REFRESH) return json({});
      const meter = metered(db);
      let result = {}, error = "";
      try {
        result = await watchDrive(env, meter);
        await drainQueue(env, meter, (Number(env.SYNC_BUDGET) || 45) - 12, 6000);
      } catch (e) {
        error = String(e.message).slice(0, 120);
      }
      return json({ ...result, error });
    }
    if (p !== "/api/admin/sync-step") await log();
    if (p === "/api/admin/telegram/setup") {
      if(!owner) return json({},403);
      if(b.confirm!==true) return json({},400);
      return setupTelegram(env,db);
    }
    if (p === "/api/admin/user" && (!owner || id === env.ADMIN_SUB))
      return json({}, 403);
    if (p === "/api/admin/user" && owner && id !== env.ADMIN_SUB) {
      // Any row in roles means "approved", so only an explicit role may write
      // one. Blocking or unblocking a pending user leaves them pending.
      const newRole = !b.blocked && ["member", "editor"].includes(b.role) ? b.role : null;
      await db.batch([
        db.stmt("UPDATE members SET blocked=? WHERE id=?", +!!b.blocked, id),
        ...(newRole
          ? [db.stmt("INSERT OR REPLACE INTO roles VALUES(?,?)", id, newRole)]
          : []),
        // Approval can take effect in an already-open Mini App. Revoke blocked
        // sessions; membership roles are re-read on every authorized request.
        ...(b.blocked ? [
          db.stmt("DELETE FROM tickets WHERE session IN (SELECT key FROM sessions WHERE member=?)",id),
          db.stmt("DELETE FROM sessions WHERE member=?", id)
        ] : []),
      ]);
      if (b.blocked) await closeRoomsOf(env, db, id);
      return ok();
    }
    if (p === "/api/admin/delete-show") {
      if (!owner) return json({}, 403);
      if (!id || id.length > 150 || b.confirm !== true) return json({}, 400);
      if (!(await removeShow(db, id))) return json({}, 404);
      return ok();
    }
    if (p === "/api/admin/sync") {
      await start(env, db, true);
      return json({ok: true, ...(await scanStatus(env, db))});
    }
    if (p === "/api/admin/sync-step") {
      await tick(env, db, true);
      return json(await scanStatus(env, db));
    }
    if (p === "/api/admin/retry") {
      // Only reset failed jobs; do not steal a job another invocation is running.
      const reset = await db.run("UPDATE jobs SET due=0,tries=0,error='' WHERE id=? AND error<>''", id);
      if (reset.meta.changes) await tick(env, db, false, id);
      return json({ok:true, ...(await scanStatus(env, db))});
    }
    if (
      p === "/api/admin/bulk" &&
      Array.isArray(b.ids) &&
      b.ids.length &&
      b.ids.length <= 24
    ) {
      await db.batch(
        b.ids.map((x) =>
          db.stmt("UPDATE shows SET hidden=? WHERE id=?", +!!b.hidden, x),
        ),
      );
      return ok();
    }
    if (p === "/api/admin/save") {
      const meta = { manual: true };
      for (const k of [
        "title",
        "desc",
        "year",
        "score",
        "status",
        "studio",
        "genres",
        "aliases",
        "movie",
        "aniId",
        "count",
        "banner",
        "cover",
        "collection",
        "related",
        "info",
      ])
        if (b[k] != null) meta[k] = b[k];
      if (
        Object.entries(meta).some(
          ([k, v]) =>
            typeof v === "object" &&
            (!["aliases", "genres", "related"].includes(k) ||
              !Array.isArray(v) ||
              v.some((x) => typeof x !== "string")),
        )
      )
        return json({error: "ساختار اطلاعات عنوان معتبر نیست."}, 400);
      if (
        typeof meta.title !== "string" ||
        !meta.title.trim() ||
        meta.title.length > 200 ||
        [meta.cover, meta.banner].some(
          (x) => x && !art(x) && !/^\/api\/image\/[a-f0-9-]+$/.test(x),
        )
      )
        return json({error: "عنوان یا آدرس پوستر و بنر معتبر نیست."}, 400);
      if (!(await db.one("SELECT id FROM shows WHERE id=?", id))) return json({error: "عنوان پیدا نشد."}, 404);
      await db.run(
        "UPDATE shows SET meta=?,hidden=?,featured=?,updated=? WHERE id=?",
        JSON.stringify(meta),
        +!!b.hidden,
        +!!b.featured,
        now(),
        id,
      );
      await db.run("DELETE FROM jobs WHERE task=?", "meta:" + id);
      return ok();
    }
    if (
      p === "/api/admin/media" &&
      Number.isFinite(b.ep) && b.ep>=0 && Number.isInteger(b.season) && b.season>=0
    ) {
      const media=await db.one("SELECT show,kind,season,ep FROM media WHERE id=?",id);
      if(!media)return json({},404);
      const ops=[
        db.stmt("UPDATE media SET season=?,ep=?,version=?,manual=1 WHERE id=?",b.season,b.ep,String(b.version||"").slice(0,180),id),
        db.stmt("INSERT OR REPLACE INTO media_config SELECT ?,? WHERE EXISTS(SELECT 1 FROM media WHERE id=?)",id,String(b.descr||"").slice(0,2000),id)
      ];
      if(media.kind==="video" && b.saveMarks){
        const times=[b.start,b.stop,b.ending].map(x=>Number(x||0));
        if(times.some(x=>!Number.isFinite(x)||x<0)||times[0]>times[1])return json({},400);
        if((media.season!==b.season||media.ep!==b.ep)&&await db.one("SELECT 1 FROM marks WHERE show=? AND season=? AND ep=?",media.show,b.season,b.ep))return json({error:"marks_conflict"},409);
        ops.push(db.stmt("INSERT OR REPLACE INTO marks SELECT show,season,ep,?,?,? FROM media WHERE id=?",...times,id));
        ops.push(db.stmt("DELETE FROM marks WHERE show=? AND season=? AND ep=? AND NOT EXISTS(SELECT 1 FROM media WHERE show=? AND season=? AND ep=? AND kind='video')",media.show,media.season,media.ep,media.show,media.season,media.ep));
      }
      const result=await db.batch(ops);
      return result[0].meta.changes?ok():json({},404);
    }
    if (p === "/api/admin/marks") {
      if(!await db.one("SELECT 1 FROM shows WHERE id=?",id))return json({},404);
      await db.run(
        "INSERT OR REPLACE INTO marks SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)",
        id,
        b.season,
        b.ep,
        +b.start || 0,
        +b.stop || 0,
        +b.ending || 0,
        id,
      );
      return ok();
    }
    if (p === "/api/admin/translate" && !env.AI) return json({}, 503);
    if (p === "/api/admin/translate" && env.AI) {
      const lines = [];
      // One request at a time, keeping the paragraphs of the description.
      for (const pieces of textPieces(String(b.text || "").slice(0, 3000))) {
        const translated = [];
        for (const text of pieces) {
          const x = await env.AI.run("@cf/meta/m2m100-1.2b", {
            text,
            source_lang: "en",
            target_lang: "fa",
          });
          translated.push(x.translated_text);
        }
        lines.push(translated.join(" "));
      }
      return json({ text: lines.join("\n") });
    }
  }
  return json({}, 404);
}
import { database, start, tick, uuid, norm, now, enqueue, removeShow, scanStatus, autoSync, drainQueue, metered, watchDrive } from "./sync.mjs";
import { stream } from "./stream.mjs";
// The statistics tables are created on first use, so upgrading needs no manual SQL step.
const statsReady = new WeakSet();
async function ensureStats(db) {
  if (statsReady.has(db.binding)) return;
  try {
    await db.one("SELECT (SELECT 1 FROM seen LIMIT 1),(SELECT 1 FROM downloads LIMIT 1)");
  } catch {
    await db.run("CREATE TABLE IF NOT EXISTS seen(uid TEXT,media TEXT,best REAL,done INTEGER,PRIMARY KEY(uid,media))");
    await db.run("CREATE TABLE IF NOT EXISTS downloads(uid TEXT,media TEXT,n INTEGER,stamp INTEGER,PRIMARY KEY(uid,media))");
    await db.run("INSERT OR IGNORE INTO seen SELECT uid,media,pos,pos>=duration*0.96 FROM history");
  }
  statsReady.add(db.binding);
}
/** The few title details the account page shows, without the whole metadata blob. */
function withAbout({ meta, ...row }) {
  let m = {};
  try { m = JSON.parse(meta || "{}"); } catch {}
  const { year, score, studio, genres, status, count, movie } = m;
  return { ...row, about: { year, score, studio, genres, status, count, movie, desc: String(m.desc || "").slice(0, 240) } };
}

export default {
  async fetch(req, env) {
    try {
      return await route(req, env);
    } catch (e) {
      console.error(
        "Okima",
        new URL(req.url).pathname.split("/").slice(0, 3).join("/"),
        e.name,
      );
      return json({ error: "Service unavailable" }, 502);
    }
  },
  async scheduled(evt, env) {
    const db = metered(database(env));
    await db.batch([
      db.stmt("DELETE FROM devices WHERE k NOT IN (SELECT key FROM sessions)"),
      db.stmt("DELETE FROM tickets WHERE expires<?", now()),
      db.stmt(
        "DELETE FROM limits WHERE k<?",
        String(Math.floor(now() / 60000) - 5),
      ),
      db.stmt("DELETE FROM sessions WHERE expires<?", now()),
      db.stmt("DELETE FROM admin_sessions WHERE expires<?", now()),
      db.stmt("DELETE FROM audit WHERE stamp<?", now() - 90 * 86400000),
    ]);
    await cleanupParties(db);
    // Existing cron also delivers optional favorites notifications; independent
    // of Drive sync and limited to a small batch to respect Worker quotas.
    if (env.TELEGRAM_BOT_TOKEN) {
      const minute=new Date(evt.scheduledTime||now()).getUTCMinutes();
      try{
        await notifyTelegram(env,db);
        if(minute===30) await telegramMaintenance(env,db);
      }catch{console.warn("Telegram scheduled work delayed");}
    }
    // Drive sync runs last: it takes whatever is left of this run's limits.
    if (env.DRIVE_REFRESH) {
      if (new Date(evt.scheduledTime || now()).getUTCMinutes() % 3 === 0)
        await autoSync(env, db);
      // With the panel closed, Drive changes are picked up once a minute.
      else try { await watchDrive(env, db); } catch { console.warn("Drive watch delayed"); }
      // D1 allows 50 statements a run on Workers Free and 1000 on Paid.
      await drainQueue(env, db, Number(env.SYNC_BUDGET) || 45);
    }
  },
};
