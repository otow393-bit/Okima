import { clean } from "./anime.mjs";
import { enrich } from "./metadata.mjs";
import catalog from "./catalog.json" with { type: "json" };
export const uuid = () => crypto.randomUUID();
export const now = () => Date.now();
export function database(env) {
  const stmt = (s, ...v) => env.DB.prepare(s).bind(...v);
  return {
    binding: env.DB,
    stmt,
    run: (...a) => stmt(...a).run(),
    one: (...a) => stmt(...a).first(),
    all: async (...a) => (await stmt(...a).all()).results,
    batch: (a) => env.DB.batch(a),
  };
}
export function norm(s) {
  return s
    .toLowerCase()
    .replaceAll("ي", "ی")
    .replaceAll("ك", "ک")
    .replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16))
    .replace(/[^\p{L}\p{N}]/gu, "");
}
export function identify(name) {
  return (
    clean(name)
      .replace(
        /\b(?:s\d{1,3}(?:e\d+)?|season\s*\d+|box\s*\d+|ep\s*\d+|x26[45]|dual audio|10bit|4k|bdremux)\b.*/i,
        "",
      )
      .replace(/\s+-\s+\d+.*$/, "")
      .trim() || name
  );
}
const showKey = (name) => norm(identify(name));
const sameWork = (a, b) =>
  (!a.aniId || !b.aniId || a.aniId === b.aniId) &&
  (a.movie === undefined || b.movie === undefined || !!a.movie === !!b.movie);

// Folds shows that are the same anime (re-uploaded folder, one folder per
// season, loose episode files) into one. Nothing on Drive is touched.
export async function mergeDuplicates(db) {
  const rows = await db.all(
    "SELECT id,name,meta,hidden,featured,(SELECT count(*) FROM media WHERE show=shows.id AND active=1) files FROM shows",
  );
  const rank = (r) => [!r.hidden, !!r.info.manual, r.files > 0, !!r.info.cover, r.files].map(Number);
  for (const r of rows) r.info = JSON.parse(r.meta || "{}");
  rows.sort((a, b) => {
    const x = rank(a), y = rank(b), i = x.findIndex((v, n) => v !== y[n]);
    return i < 0 ? 0 : y[i] - x[i];
  });
  const kept = new Map();
  let merged = 0;
  for (const r of rows) {
    const key = showKey(r.name);
    if (!key) continue;
    const list = kept.get(key) || kept.set(key, []).get(key);
    const main = list.find((m) => sameWork(m.info, r.info));
    if (!main) { list.push(r); continue; }
    await db.batch([
      db.stmt("UPDATE media SET show=? WHERE show=?", main.id, r.id),
      db.stmt("UPDATE dirs SET show=? WHERE show=?", main.id, r.id),
      db.stmt("INSERT OR IGNORE INTO fav(uid,show,since) SELECT uid,?,since FROM fav WHERE show=?", main.id, r.id),
      db.stmt("UPDATE OR IGNORE marks SET show=? WHERE show=?", main.id, r.id),
      db.stmt("DELETE FROM fav WHERE show=?", r.id),
      db.stmt("DELETE FROM marks WHERE show=?", r.id),
      db.stmt("DELETE FROM jobs WHERE task=?", "meta:" + r.id),
      db.stmt("DELETE FROM shows WHERE id=?", r.id),
    ]);
    // Bounded per run to stay within Worker limits; the next sync continues.
    if (++merged >= 5) break;
  }
  return merged;
}

// Fast path: newly uploaded files in a known anime folder are attached right
// away instead of waiting for the full scan to reach that folder.
export async function addNewFiles(env, db) {
  const p = new URLSearchParams({
    q: "createdTime > '" + new Date(now() - 6 * 3600000).toISOString() + "' and trashed=false and mimeType != 'application/vnd.google-apps.folder'",
    fields: "files(id,name,size,md5Checksum,parents)",
    orderBy: "createdTime desc",
    pageSize: "100",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const r = await drive(env, "?" + p);
  if (!r.ok) throw Error("Drive " + r.status);
  const files = ((await r.json()).files || []).filter((f) => f.parents?.[0]).slice(0, 100);
  if (!files.length) return 0;
  const marks = (a) => a.map(() => "?").join(",");
  const known = new Set((await db.all(`SELECT drive FROM media WHERE drive IN (${marks(files)})`, ...files.map((f) => f.id))).map((x) => x.drive));
  const parents = [...new Set(files.map((f) => f.parents[0]))].slice(0, 90);
  const dirs = new Map((await db.all(`SELECT * FROM dirs WHERE id IN (${marks(parents)})`, ...parents)).map((x) => [x.id, x]));
  const roots = String(env.FOLDER_ID || "").split(",").map((x) => x.trim());
  const ops = [];
  for (const f of files) {
    const [parent, root, show, path] = Object.values(dirs.get(f.parents[0]) || {});
    if (known.has(f.id) || !show || !roots.includes(root)) continue;
    const info = parse(f.name, path);
    if (info.kind !== "video" && info.kind !== "sub") continue;
    ops.push(db.stmt(
      "INSERT OR IGNORE INTO media(id,drive,root,show,parent,name,season,ep,version,kind,size,hash,seen,added) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)",
      uuid(), f.id, root, show, parent, f.name, info.season, info.ep, info.version, info.kind,
      +f.size || 0, f.md5Checksum || null, now(), now(), show,
    ));
  }
  if (ops.length) await db.batch(ops.slice(0, 30));
  return ops.length;
}
export function parse(name, dir = "") {
  let ext = name.split(".").pop().toLowerCase(),
    base = name.slice(0, -ext.length - 1);
  base = base.replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16));
  dir = dir.replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16));

  let ep =
    base.match(
      /(?:\b(?:s\d+)?e(?:p(?:isode)?)?[ ._-]*|قسمت\s*)(\d{1,4})(?!\d)/i,
    )?.[1] || base.match(/^(?:.*?\s-\s)?(\d{1,3})(?:\D|$)/)?.[1] ||
    base.replace(/\[[^\]]*\]|\([^)]*\)|\b(?:\d{3,4}p|x26[45]|10bit)\b/gi, "").match(/[ _.-](\d{1,3})(?:v\d)?[ _.-]*$/)?.[1];
  const season = +(
    (base + "/" + dir).match(
      /(?:\bs(?:eason)?[ ._-]*|فصل\s*)(\d{1,3})/i,
    )?.[1] || 1
  );
  const kind = ["mp4", "webm", "mov", "mkv", "m4v", "m3u8"].includes(ext)
    ? "video"
    : ["ass", "srt", "vtt"].includes(ext)
      ? "sub"
      : ["m2ts", "iso", "avi"].includes(ext)
        ? "archive"
        : ["ts", "m4s"].includes(ext)
          ? "part"
          : "ignore";
  return {
    kind,
    season,
    ep: +ep || 1,
    version:
      [
        ...(dir + " " + base).matchAll(
          /\b(?:\d{3,4}p|4K|HEVC|x26[45]|remux|BluRay|WEB-DL|JP|EN|FA|AR|dual|dub|AV1|10bit)\b/gi,
        ),
      ]
        .map((x) => x[0])
        .join(" ") || ext.toUpperCase(),
  };
}
let cached;
export async function drive(env, path, headers = {}, retry = true, method = "GET", body) {
  if (!cached || cached.end < now() || cached.key !== env.DRIVE_REFRESH) {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: env.GOOGLE_ID,
        client_secret: env.GOOGLE_SECRET,
        refresh_token: env.DRIVE_REFRESH,
        grant_type: "refresh_token",
      }),
    });
    if (!r.ok) throw Error("OAuth " + r.status);
    const t = await r.json();
    cached = {
      key: env.DRIVE_REFRESH,
      end: now() + (t.expires_in - 100) * 1000,
      token: t.access_token,
    };
  }
  const res = await fetch("https://www.googleapis.com/drive/v3/files" + path, {
    method,
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    headers: { ...headers, ...(body === undefined ? {} : {"Content-Type":"application/json"}), Authorization: "Bearer " + cached.token },
  });
  if (res.status === 401) {
    cached = null;
    if (retry) {
      await res.body?.cancel();
      return drive(env, path, headers, false, method, body);
    }
  }
  return res;
}
export async function enqueue(db, task, data, due = 0) {
  await db.run(
    "INSERT OR IGNORE INTO jobs(task,data,due) VALUES(?,?,?)",
    task,
    JSON.stringify(data),
    due,
  );
}
// Additive migration: existing D1 deployments need no manual schema command.
export async function ensureRemovalTable(db) {
  await db.run("CREATE TABLE IF NOT EXISTS removed_sources(source TEXT PRIMARY KEY, removed INTEGER NOT NULL)");
}

export async function removeShow(db, id) {
  await ensureRemovalTable(db);
  const row = await db.one("SELECT id,source FROM shows WHERE id=?", id);
  if (!row) return false;
  // D1 batch is atomic. The source ID stays excluded on every future Drive scan.
  await db.batch([
    db.stmt("INSERT OR IGNORE INTO removed_sources SELECT source,? FROM shows WHERE id=? AND source IS NOT NULL AND source<>''", now(), id),
    db.stmt("INSERT OR IGNORE INTO removed_sources SELECT id,? FROM dirs WHERE show=?", now(), id),
    db.stmt("INSERT OR IGNORE INTO removed_sources SELECT drive,? FROM media WHERE show=?", now(), id),
    db.stmt("DELETE FROM jobs WHERE json_extract(data,'$.show')=? OR json_extract(data,'$.parent') IN (SELECT id FROM dirs WHERE show=?) OR json_extract(data,'$.drive') IN (SELECT drive FROM media WHERE show=?) OR task=?", id, id, id, "meta:" + id),
    db.stmt("DELETE FROM tickets WHERE media IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM history WHERE media IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM media_config WHERE id IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM probes WHERE parent IN (SELECT id FROM dirs WHERE show=?)", id),
    db.stmt("DELETE FROM fav WHERE show=?", id),
    db.stmt("DELETE FROM marks WHERE show=?", id),
    db.stmt("DELETE FROM titles WHERE drive_id=(SELECT source FROM shows WHERE id=?) OR drive_id IN (SELECT drive FROM media WHERE show=?)", id, id),
    db.stmt("DELETE FROM lookups WHERE drive_id=(SELECT source FROM shows WHERE id=?) OR drive_id IN (SELECT drive FROM media WHERE show=?)", id, id),
    db.stmt("DELETE FROM images WHERE id IN (SELECT substr(json_extract(meta,'$.cover'),12) FROM shows WHERE id=? AND json_extract(meta,'$.cover') LIKE '/api/image/%' UNION SELECT substr(json_extract(meta,'$.banner'),12) FROM shows WHERE id=? AND json_extract(meta,'$.banner') LIKE '/api/image/%') AND NOT EXISTS(SELECT 1 FROM shows s WHERE s.id<>? AND instr(s.meta,'/api/image/'||images.id)>0)", id, id, id),
    db.stmt("DELETE FROM media WHERE show=?", id),
    db.stmt("DELETE FROM dirs WHERE show=?", id),
    db.stmt("DELETE FROM shows WHERE id=?", id),
  ]);
  return true;
}

export async function scanStatus(env, db) {
  const roots = String(env.FOLDER_ID || "").split(",").map(x => x.trim()).filter(Boolean);
  const args = roots.length ? roots : ["-"];
  const at = now();
  const row = await db.one(
    `SELECT count(*) total,
       coalesce(sum(CASE WHEN tries<6 THEN 1 ELSE 0 END),0) pending,
       coalesce(sum(CASE WHEN tries>=6 THEN 1 ELSE 0 END),0) failed,
       coalesce(sum(CASE WHEN tries<6 AND due<=? THEN 1 ELSE 0 END),0) ready,
       coalesce(sum(CASE WHEN tries<6 AND due>? AND error='' THEN 1 ELSE 0 END),0) running,
       min(CASE WHEN tries<6 THEN due END) nextDue
     FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root') IN (${args.map(() => "?").join(",")})`,
    at, at, ...args,
  );
  return {...row, lastError: (await db.one(
    `SELECT error FROM jobs WHERE task LIKE 'scan:%' AND error<>'' AND json_extract(data,'$.root') IN (${args.map(() => "?").join(",")}) ORDER BY tries DESC,id LIMIT 1`,
    ...args,
  ))?.error || ""};
}

export async function start(env, db, manual = false) {
  const roots = [...new Set(String(env.FOLDER_ID || "").split(",").map(x => x.trim()))];
  if (roots.some(root => !/^[\w-]{5,150}$/.test(root) || root.includes("REPLACE")))
    throw Error("FOLDER_ID");
  await ensureRemovalTable(db);
  if (!(await db.one("SELECT 1 FROM jobs WHERE task LIKE 'scan:%'"))) await mergeDuplicates(db);
  for (const root of roots) {
    // A failed job used to block this root forever. Restart exhausted pages
    // from their first page, preserving the generation stamp and deletion safety.
    await db.run(
      "UPDATE jobs SET tries=0,due=0,error='',data=json_remove(data,'$.token','$.tokenReset') WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=? AND tries>=6 AND (?=1 OR due<=?)",
      root, +manual, now(),
    );
    // Atomic deduplication across manual clicks and the hourly cron.
    await db.run(
      "INSERT OR IGNORE INTO jobs(task,data,due) SELECT ?,?,0 WHERE NOT EXISTS(SELECT 1 FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=?)",
      "scan:" + root, JSON.stringify({root, parent: root, dir: "", stamp: now()}), root,
    );
  }
}
async function scan(env, db, d) {
  const p = new URLSearchParams({
    q: "'" + d.parent + "' in parents and trashed=false",
    fields: "nextPageToken,files(id,name,mimeType,size,md5Checksum)",
    pageSize: d.show ? "18" : "5",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  if (d.token) p.set("pageToken", d.token);
  const r = await drive(env, "?" + p);
  if (!r.ok) {
    if (r.status === 400 && d.token && !d.tokenReset) return {...d, token: null, tokenReset: true};
    throw Error("Drive " + r.status);
  }
  const page = await r.json(),
    ops = [];
  if (!Array.isArray(page.files)) throw Error("Invalid Drive response");
  if (d.show && !(await db.one("SELECT 1 FROM shows WHERE id=?", d.show))) return;
  const uniqueFiles = new Map(page.files.filter(f => f?.id).map(f => [f.id, f]));
  for (let f of uniqueFiles.values()) {
    let folder = f.mimeType === "application/vnd.google-apps.folder",
      info = parse(f.name, d.dir);
    if (d.show && f.name.endsWith(".okima.json") && +f.size < 8192) {
      ops.push(db.stmt("INSERT OR IGNORE INTO jobs(task,data) SELECT ?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)",
        "probe:" + f.id, JSON.stringify({
          show: d.show, parent: d.parent, drive: f.id,
          name: f.name.replace(/\.okima\.json$/, ".m3u8"),
        }), d.show));
      continue;
    }
    if (!folder && info.kind === "ignore") continue;
    let show = d.show;
    if (!show) {
      if (!folder && info.kind !== "video") continue;
      const old = await db.one(
        "SELECT (SELECT id FROM shows WHERE source=?) id,(SELECT name FROM shows WHERE source=?) name,(SELECT meta FROM shows WHERE source=?) meta,EXISTS(SELECT 1 FROM removed_sources WHERE source=?) removed",
        f.id, f.id, f.id, f.id,
      );
      if (old.removed) continue;
      const name = identify(f.name);
      let meta;
      // Already linked to a show (merged folder or file), or same anime by name.
      let linked = old.id ? null : await db.one(
        "SELECT id,meta FROM shows WHERE id=COALESCE((SELECT show FROM dirs WHERE id=?),(SELECT show FROM media WHERE drive=?))",
        f.id, f.id,
      );
      if (!old.id && !linked) {
        const key = showKey(f.name);
        linked = (await db.all("SELECT id,name,meta FROM shows"))
          // An unnumbered loose file next to a series is a separate movie.
          .find((x) => showKey(x.name) === key && (folder || /\d/.test(f.name.replace(/\.\w+$/, "")) || JSON.parse(x.meta || "{}").movie));
      }
      if (linked) {
        show = linked.id;
        meta = JSON.parse(linked.meta || "{}");
      } else if (old.id) {
        show = old.id;
        meta = JSON.parse(old.meta || "{}");
        if (old.name !== name)
          await db.run("UPDATE shows SET name=? WHERE id=?", name, show);
      } else {
        const seed = Object.hasOwn(catalog, name) ? catalog[name] : {};
        const prior = await db.one("SELECT payload FROM titles WHERE drive_id=?", f.id);
        meta = { title: name, movie: !folder, ...seed, ...JSON.parse(prior?.payload || "{}") };
        // The exclusion is checked again inside the write, so deletion while
        // this page is in flight cannot recreate the show.
        const row = await db.one(
          "INSERT INTO shows(id,source,name,meta,updated,hidden) SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM removed_sources WHERE source=?) ON CONFLICT(source) DO UPDATE SET name=excluded.name RETURNING id,meta",
          uuid(), f.id, name, JSON.stringify(meta), now(),
          env.AUTO_PUBLISH === "on" ? +!!meta.hidden : 1, f.id,
        );
        if (!row) continue;
        show = row.id;
        meta = JSON.parse(row.meta || "{}");
      }
      if (env.AUTO_IMPORT !== "off" && !meta.manual && (!meta.automatic || (env.GEMINI_API_KEY && !meta.metadataLocalized)))
        ops.push(db.stmt("INSERT OR IGNORE INTO jobs(task,data) SELECT ?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)",
          "meta:" + show, JSON.stringify({show, name}), show));
    }
    if (folder) {
      const data = {
        ...d,
        show,
        parent: f.id,
        dir: d.dir + "/" + f.name,
        token: null,
      };
      ops.push(
        db.stmt(
          "INSERT OR REPLACE INTO dirs SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)",
          f.id,
          d.root,
          show,
          data.dir,
          show,
        ),
      );
      ops.push(
        db.stmt(
          "INSERT OR IGNORE INTO jobs(task,data) SELECT ?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)",
          "scan:" + f.id,
          JSON.stringify(data),
          show,
        ),
      );
    } else {
      ops.push(
        db.stmt(
          `INSERT INTO media(id,drive,root,show,parent,name,season,ep,version,kind,size,hash,seen,added) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shows WHERE id=?)
 ON CONFLICT(drive) DO UPDATE SET root=excluded.root,show=excluded.show,parent=excluded.parent,name=excluded.name,size=excluded.size,hash=excluded.hash,kind=excluded.kind,seen=max(coalesce(seen,0),excluded.seen),active=1,season=CASE WHEN manual THEN season ELSE excluded.season END,ep=CASE WHEN manual THEN ep ELSE excluded.ep END,version=CASE WHEN manual THEN version ELSE excluded.version END`,
          uuid(),
          f.id,
          d.root,
          show,
          d.parent,
          f.name,
          info.season,
          info.ep,
          info.version,
          info.kind,
          +f.size || 0,
          f.md5Checksum || null,
          d.stamp,
          now(),
          show,
        ),
      );
    }
  }
  for (let i = 0; i < ops.length; i += 30) await db.batch(ops.slice(i, i + 30));
  if (page.nextPageToken) return { ...d, token: page.nextPageToken };
}
export async function tick(env, db, scansOnly = false, onlyId = null) {
  const job = await db.one(
    "SELECT * FROM jobs WHERE due<=? AND tries<6" +
      (scansOnly ? " AND task LIKE 'scan:%'" : "") +
      (onlyId !== null ? " AND id=?" : "") +
      " ORDER BY CASE WHEN task LIKE 'scan:%' THEN 0 ELSE 1 END,due,id LIMIT 1",
    now(), ...(onlyId !== null ? [onlyId] : []),
  );
  if (!job) return false;
  const lock = now() + 120000;
  if (
    !(
      await db.run(
        "UPDATE jobs SET due=?,error='' WHERE id=? AND due=? AND tries<6",
        lock,
        job.id,
        job.due,
      )
    ).meta.changes
  )
    return false;
  try {
    const d = JSON.parse(job.data);
    if (job.task.startsWith("scan:")) {
      await ensureRemovalTable(db);
      if (
        !env.FOLDER_ID.split(",")
          .map((x) => x.trim())
          .includes(d.root)
      ) {
        await db.run("DELETE FROM jobs WHERE id=? AND due=?", job.id, lock);
        return true;
      }
      const row = d.show ? await db.one("SELECT source FROM shows WHERE id=?", d.show) : null;
      if (d.show && !row) {
        await db.run("DELETE FROM jobs WHERE id=? AND due=?", job.id, lock);
        return true;
      }
      if (d.partial && d.show) {
        const check = await drive(
          env,
          "/" + row.source + "?fields=parents,trashed&supportsAllDrives=true",
        );
        if (!check.ok) throw Error("Folder unavailable");
        const f = await check.json();
        if (f.trashed || !f.parents?.includes(d.root))
          throw Error("Folder moved");
      }
      const more = await scan(env, db, d);
      if (more) {
        await db.run(
          "UPDATE jobs SET data=?,tries=0,error=?,due=0 WHERE id=? AND due=?",
          JSON.stringify(more),
          "",
          job.id,
          lock,
        );
        return true;
      }
      // Complete the generation and remove this job in one transaction.
      // Exhausted or retrying jobs still block deactivation; never mark files
      // missing when a folder scan did not finish.
      const done = [];
      if (!d.partial) done.push(db.stmt(
        "UPDATE media SET active=0 WHERE root=? AND seen<? AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND due=?) AND NOT EXISTS(SELECT 1 FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=? AND id<>? AND coalesce(json_extract(data,'$.partial'),0)=0)",
        d.root, d.stamp, job.id, lock, d.root, job.id,
      ));
      done.push(db.stmt("DELETE FROM jobs WHERE id=? AND due=?", job.id, lock));
      await db.batch(done);
      return true;
    } else if (job.task.startsWith("probe:")) {
      const res = await drive(
        env,
        "/" + d.drive + "?alt=media&supportsAllDrives=true",
      );
      if (!res.ok) throw Error("Probe " + res.status);
      const x = await res.json();
      await db.run(
        "INSERT OR REPLACE INTO probes SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM dirs WHERE id=?)",
        d.parent,
        d.name,
        String(x.descr).slice(0, 500),
        String(x.version).slice(0, 140),
        d.parent,
      );
    } else {
      const row = await db.one("SELECT meta FROM shows WHERE id=?", d.show);
      const meta = JSON.parse(row?.meta || "{}");
      if (row && !meta.manual && env.AUTO_IMPORT !== "off") {
        const value = await enrich(env, d.name, meta);
        await db.run(
          "UPDATE shows SET meta=?,updated=? WHERE id=? AND meta=?",
          JSON.stringify(value),
          now(),
          d.show,
          row.meta,
        );
        if (value.status === "RELEASING") {
          await db.run(
            "UPDATE jobs SET due=?,tries=0,error=? WHERE id=? AND due=?",
            now() + 86400000,
            "",
            job.id,
            lock,
          );
          return true;
        }
      }
    }
    await db.run("DELETE FROM jobs WHERE id=? AND due=?", job.id, lock);
  } catch (e) {
    await db.run(
      "UPDATE jobs SET tries=tries+1,due=?,error=? WHERE id=? AND due=?",
      now() + 60000 * 2 ** job.tries,
      String(e.message).slice(0, 120),
      job.id,
      lock,
    );
  }
  return true;
}
