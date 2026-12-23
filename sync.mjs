import { clean } from "./anime.mjs";
import { enrich } from "./metadata.mjs";
import catalog from "./catalog.json" with { type: "json" };
export const uuid = () => crypto.randomUUID();
export const now = () => Date.now();
export function database(env) {
  const stmt = (s, ...v) => env.DB.prepare(s).bind(...v);
  return {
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
export function parse(name, dir = "") {
  let ext = name.split(".").pop().toLowerCase(),
    base = name.slice(0, -ext.length - 1);
  base = base.replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16));
  dir = dir.replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16));

  let ep =
    base.match(
      /(?:\b(?:s\d+)?e(?:p(?:isode)?)?[ ._-]*|قسمت\s*)(\d{1,4})(?!\d)/i,
    )?.[1] || base.match(/^(?:.*?\s-\s)?(\d{1,3})(?:\D|$)/)?.[1];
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
export async function drive(env, path, headers = {}) {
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
    headers: { ...headers, Authorization: "Bearer " + cached.token },
  });
  if (res.status === 401) cached = null;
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
export async function start(env, db) {
  for (let root of env.FOLDER_ID.split(",").map((x) => x.trim())) {
    if (!/^[\w-]{5,150}$/.test(root) || root.includes("REPLACE"))
      throw Error("FOLDER_ID");
    if (
      !(await db.one(
        "SELECT id FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=?",
        root,
      ))
    )
      await enqueue(db, "scan:" + root, {
        root,
        parent: root,
        dir: "",
        stamp: now(),
      });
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
  if (!r.ok) throw Error("Drive " + r.status);
  const page = await r.json(),
    ops = [];
  for (let f of page.files) {
    let folder = f.mimeType === "application/vnd.google-apps.folder",
      info = parse(f.name, d.dir);
    if (d.show && f.name.endsWith(".okima.json") && +f.size < 8192) {
      await enqueue(db, "probe:" + f.id, {
        parent: d.parent,
        drive: f.id,
        name: f.name.replace(/\.okima\.json$/, ".m3u8"),
      });
      continue;
    }
    if (!folder && info.kind === "ignore") continue;
    let show = d.show;
    if (!show) {
      if (!folder && info.kind !== "video") continue;
      let old = await db.one("SELECT id FROM shows WHERE source=?", f.id);
      show = old?.id || uuid();
      let name = identify(f.name),
        seed = Object.hasOwn(catalog, name) ? catalog[name] : {};
      if (old)
        await db.run(
          "UPDATE shows SET name=? WHERE id=? AND name<>?",
          name,
          show,
          name,
        );
      if (!old) {
        let prior = await db.one(
          "SELECT payload FROM titles WHERE drive_id=?",
          f.id,
        );
        let meta = {
          title: name,
          movie: !folder,
          ...seed,
          ...JSON.parse(prior?.payload || "{}"),
        };
        await db.run(
          "INSERT INTO shows(id,source,name,meta,updated,hidden) VALUES(?,?,?,?,?,?) ON CONFLICT(source) DO UPDATE SET name=excluded.name",
          show,
          f.id,
          name,
          JSON.stringify(meta),
          now(),
          env.AUTO_PUBLISH === "on" ? +!!meta.hidden : 1,
        );
        
      }
    }
    if (!d.show && env.AUTO_IMPORT !== "off") {
      const row = await db.one("SELECT meta FROM shows WHERE id=?", show);
      const m = JSON.parse(row?.meta || "{}");
      if (!m.manual && (!m.automatic || (env.GEMINI_API_KEY && !m.metadataLocalized)))
        await enqueue(db, "meta:" + show, { show, name: identify(f.name) });
    }
    if (folder) {
      if (
        d.partial &&
        !d.show &&
        (await db.one("SELECT 1 FROM dirs WHERE id=?", f.id))
      )
        continue;
      const data = {
        ...d,
        show,
        parent: f.id,
        dir: d.dir + "/" + f.name,
        token: null,
      };
      ops.push(
        db.stmt(
          "INSERT OR REPLACE INTO dirs VALUES(?,?,?,?)",
          f.id,
          d.root,
          show,
          data.dir,
        ),
      );
      ops.push(
        db.stmt(
          "INSERT OR IGNORE INTO jobs(task,data) VALUES(?,?)",
          "scan:" + f.id,
          JSON.stringify(data),
        ),
      );
    } else {
      ops.push(
        db.stmt(
          `INSERT INTO media(id,drive,root,show,parent,name,season,ep,version,kind,size,hash,seen,added) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(drive) DO UPDATE SET root=excluded.root,show=excluded.show,parent=excluded.parent,name=excluded.name,size=excluded.size,hash=excluded.hash,kind=excluded.kind,seen=excluded.seen,active=1,season=CASE WHEN manual THEN season ELSE excluded.season END,ep=CASE WHEN manual THEN ep ELSE excluded.ep END,version=CASE WHEN manual THEN version ELSE excluded.version END`,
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
        ),
      );
    }
  }
  for (let i = 0; i < ops.length; i += 30) await db.batch(ops.slice(i, i + 30));
  if (page.nextPageToken) return { ...d, token: page.nextPageToken };
}
export async function tick(env, db) {
  const job = await db.one(
    "SELECT * FROM jobs WHERE due<=? AND tries<6 ORDER BY due,id LIMIT 1",
    now(),
  );
  if (!job) return false;
  const lock = now() + 120000;
  if (
    !(
      await db.run(
        "UPDATE jobs SET due=? WHERE id=? AND due=?",
        lock,
        job.id,
        job.due,
      )
    ).meta.changes
  )
    return false;
  const d = JSON.parse(job.data);
  try {
    if (job.task.startsWith("scan:")) {
      if (
        !env.FOLDER_ID.split(",")
          .map((x) => x.trim())
          .includes(d.root)
      ) {
        await db.run("DELETE FROM jobs WHERE id=?", job.id);
        return true;
      }
      if (d.partial && d.show) {
        const row = await db.one("SELECT source FROM shows WHERE id=?", d.show);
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
          "UPDATE jobs SET data=?,tries=0,error=?,due=0 WHERE id=?",
          JSON.stringify(more),
          "",
          job.id,
        );
        return true;
      }
      if (
        !d.partial &&
        !(await db.one(
          "SELECT id FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=? AND id<>? AND json_extract(data,'$.partial') IS NULL",
          d.root,
          job.id,
        ))
      )
        await db.run(
          "UPDATE media SET active=0 WHERE root=? AND seen<?",
          d.root,
          d.stamp,
        );
    } else if (job.task.startsWith("probe:")) {
      const res = await drive(
        env,
        "/" + d.drive + "?alt=media&supportsAllDrives=true",
      );
      if (!res.ok) throw Error("Probe " + res.status);
      const x = await res.json();
      await db.run(
        "INSERT OR REPLACE INTO probes VALUES(?,?,?,?)",
        d.parent,
        d.name,
        String(x.descr).slice(0, 500),
        String(x.version).slice(0, 140),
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
            "UPDATE jobs SET due=?,tries=0,error=? WHERE id=?",
            now() + 86400000,
            "",
            job.id,
          );
          return true;
        }
      }
    }
    await db.run("DELETE FROM jobs WHERE id=?", job.id);
  } catch (e) {
    await db.run(
      "UPDATE jobs SET tries=tries+1,due=?,error=? WHERE id=?",
      now() + 60000 * 2 ** job.tries,
      String(e.message).slice(0, 120),
      job.id,
    );
  }
  return true;
}
