import {roots as driveRoots} from "./library-rules.mjs";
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
// Counts D1 statements, so a cron run can stop before the per-run limit.
export function metered(db) {
  const meter = { used: 0 };
  const count = (name) => (...args) => (meter.used++, db[name](...args));
  return {
    ...db,
    meter,
    run: count("run"),
    one: count("one"),
    all: count("all"),
    batch: (ops) => ((meter.used += ops.length), db.batch(ops)),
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
      .replace(/\b\d{1,2}(?:st|nd|rd|th)\s+season\b.*/i, "")
      .replace(/[\s-]*(?:فصل|قسمت)\s*[\d۰-۹]+.*$/, "")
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
    // Never discard editorial data or merge drafts into published content.
    if (!main.source || !r.source || main.hidden !== r.hidden || main.info.manual || r.info.manual ||
        main.meta !== r.meta || r.featured || !r.info.aniId ||
        await db.one("SELECT 1 FROM marks WHERE show=? LIMIT 1",r.id)) continue;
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

// A folder that only groups movies: every item inside it is its own title.
export const isMovieFolder = (name) =>
  /^(?:(?:انیمه ?)?(?:فیلم(?: ?ها)?(?: ?ی)? ?)?سینمایی(?: ?ها)?|فیلم(?: ?ها)?|(?:anime )?(?:movies?|films?))$/i
    .test(String(name).replace(/[_.\u200c-]+/g, " ").replace(/\s+/g, " ").trim());
const MOVIE_WORD = /(?:\bmovie\b|\bfilm\b|gekij|劇場|سینمایی|(?:^|[\s_.])فیلم(?=[\s_.]|$))/i;
const EPISODE_MARK = /(?:\bs\d{1,2}[ ._-]?e\d{1,3}\b|\b(?:e|ep|episode)[ ._-]?\d{1,4}\b|قسمت\s*[\d۰-۹]+| - (?!(?:19|20)\d\d)\d{1,4}(?:v\d)?(?=\s*(?:[\[(.]|$))|\[\d{2,3}\])/i;
const stem = (name) =>
  clean(name.replace(/\.(?:m3u8|m4v)$/i, ""))
    .replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16))
    .replace(/\b(?:480p|4k|x26[45]|10bit|dub(?:bed)?|sub(?:bed)?|softsub|hardsub|dual(?: audio)?|fa|farsi|per|en|eng|ja|jp|jpn)\b|دوبله|زیرنویس|فارسی|\(?\b(?:19|20)\d\d\b\)?/gi, " ")
    .replace(/[\s-]+/g, " ").trim();
// true: a movie, false: a series, null: not enough evidence to change anything.
export function movieVerdict(folder, files, hasSubfolders = false) {
  if (!files.length) return null;
  if ([folder, ...files].some((f) => EPISODE_MARK.test(f))) return false;
  const keyword = MOVIE_WORD.test(folder) || files.some((f) => MOVIE_WORD.test(f));
  if (new Set(files.map((f) => norm(stem(f)))).size > 1) return false;
  if (hasSubfolders) return keyword || null;
  // "Naruto 01" is an episode; the 3 of "Toy Story 3" belongs to the title.
  const found = stem(files[0]).match(/(?:^| )(\d{1,3})$|^(0\d{1,2}) /);
  const n = found?.[1] || found?.[2];
  return keyword || !n || norm(folder).includes(n) ? true : null;
}
async function classify(db, show, folder) {
  const rows = await db.all("SELECT name,season,ep FROM media WHERE show=? AND active=1 AND kind='video' AND name NOT GLOB '*_variant*' LIMIT 200", show);
  // Several episode numbers (for example one HLS folder each) are never one movie.
  if (new Set(rows.map((x) => x.season + ":" + x.ep)).size > 1 && !MOVIE_WORD.test(folder)) return;
  const files = rows.map((x) => x.name);
  const sub = await db.one("SELECT 1 FROM dirs WHERE show=? AND dir LIKE '/%/%' AND lower(dir) NOT GLOB '*sub*' AND lower(dir) NOT GLOB '*font*' AND dir NOT LIKE '%زیرنویس%' LIMIT 1", show);
  const movie = movieVerdict(folder, files, !!sub);
  if (movie === null) return;
  // A title edited in the panel keeps the owner's choice.
  const changed = await db.run("UPDATE shows SET meta=json_set(meta,'$.movie',json(?)) WHERE id=? AND coalesce(json_extract(meta,'$.manual'),0)=0 AND coalesce(json_extract(meta,'$.movie'),0)<>?", String(movie), show, +movie);
  if (movie && changed.meta.changes)
    await db.run("UPDATE media SET season=1,ep=1 WHERE show=? AND coalesce(manual,0)=0", show);
}
const ensureMovieDirs = (db) => db.run("CREATE TABLE IF NOT EXISTS movie_dirs(id TEXT PRIMARY KEY, root TEXT)");
// Remembers a movie folder and drops the single "series" made from it earlier.
// Media rows stay (watch history) and are re-attached by the next folder page.
async function registerMovieDir(db, id, root) {
  await ensureMovieDirs(db);
  await db.run("INSERT OR REPLACE INTO movie_dirs VALUES(?,?)", id, root);
  const old = await db.one("SELECT id FROM shows WHERE source=? AND coalesce(json_extract(meta,'$.manual'),0)=0", id);
  if (old) await db.batch(["dirs", "fav"].map((t) => db.stmt(`DELETE FROM ${t} WHERE show=?`, old.id)).concat(db.stmt("DELETE FROM shows WHERE id=?", old.id)));
}

// Finds or creates the show for a folder or video directly inside a root
// folder. A published show with the same name wins over a draft.
async function registerEntry(env, db, f, folder, inMovies = false) {
  const old = await db.one(
    "SELECT (SELECT id FROM shows WHERE source=?) id,(SELECT name FROM shows WHERE source=?) name,(SELECT meta FROM shows WHERE source=?) meta,EXISTS(SELECT 1 FROM removed_sources WHERE source=?) removed",
    f.id, f.id, f.id, f.id,
  );
  if (old.removed) return null;
  const name = identify(f.name);
  let show, meta;
  // Already linked to a show (merged folder or file), or same anime by name.
  let linked = old.id ? null : await db.one(
    "SELECT id,meta FROM shows WHERE id=COALESCE((SELECT show FROM dirs WHERE id=?),(SELECT show FROM media WHERE drive=?))",
    f.id, f.id,
  );
  if (!old.id && !linked) {
    const key = showKey(f.name);
    linked = (await db.all("SELECT id,name,meta FROM shows ORDER BY hidden"))
      // An unnumbered loose file next to a series is a separate movie.
      .find((x) => showKey(x.name) === key && (inMovies ? JSON.parse(x.meta || "{}").movie : folder || /\d/.test(f.name.replace(/\.\w+$/, "")) || JSON.parse(x.meta || "{}").movie));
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
    meta = { title: name, movie: inMovies || (folder ? MOVIE_WORD.test(f.name) : !EPISODE_MARK.test(f.name)), ...seed, ...JSON.parse(prior?.payload || "{}") };
    // The exclusion is checked again inside the write, so deletion while
    // this page is in flight cannot recreate the show.
    const row = await db.one(
      "INSERT INTO shows(id,source,name,meta,updated,hidden) SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM removed_sources WHERE source=?) ON CONFLICT(source) DO UPDATE SET name=excluded.name RETURNING id,meta",
      uuid(), f.id, name, JSON.stringify(meta), now(),
      env.AUTO_PUBLISH === "on" ? +!!meta.hidden : 1, f.id,
    );
    if (!row) return null;
    show = row.id;
    meta = JSON.parse(row.meta || "{}");
  }
  const needsMeta = env.AUTO_IMPORT !== "off" && !meta.manual && (!meta.automatic || (env.GEMINI_API_KEY && !meta.metadataLocalized));
  return { show, name, needsMeta, movie: !!meta.movie };
}

const FOLDER = "application/vnd.google-apps.folder";
// Fast path: recently uploaded files and folders are attached right away
// instead of waiting for the full scan to reach them. Returns new video count.
export async function addNewFiles(env, db) {
  const since = new Date(now() - 6 * 3600000).toISOString();
  const found = [];
  let token;
  for (let n = 0; n < 3; n++) {
    const p = new URLSearchParams({
      q: "createdTime > '" + since + "' and trashed=false",
      fields: "nextPageToken,files(id,name,mimeType,size,md5Checksum,parents)",
      orderBy: "createdTime desc",
      pageSize: "1000",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (token) p.set("pageToken", token);
    const r = await drive(env, "?" + p);
    if (!r.ok) throw Error("Drive " + r.status);
    const page = await r.json();
    found.push(...(page.files || []).filter((f) => f.id && f.parents?.[0]));
    if (!(token = page.nextPageToken)) break;
  }
  if (!found.length) return 0;
  await ensureDirScan(db);
  await ensureRemovalTable(db);
  const roots = driveRoots(env);
  await ensureMovieDirs(db);
  const movieDirs = new Map((await db.all("SELECT id,root FROM movie_dirs")).map((x) => [x.id, x.root]));
  const ids = JSON.stringify([...new Set(found.flatMap((f) => [f.id, f.parents[0]]))]);
  const dirs = new Map((await db.all("SELECT id,root,show,dir FROM dirs WHERE id IN (SELECT value FROM json_each(?)) AND EXISTS(SELECT 1 FROM dir_scan g WHERE g.id=dirs.id AND g.root=dirs.root)", ids)).map((x) => [x.id, x]));
  const known = new Set((await db.all("SELECT drive FROM media WHERE drive IN (SELECT value FROM json_each(?))", ids)).map((x) => x.drive));

  // New folders: season folders of a known anime, and new anime under a root.
  const newDirs = [], metaJobs = [];
  let folders = found.filter((f) => f.mimeType === FOLDER && !dirs.has(f.id));
  let registered = 0;
  for (let progress = true; progress; ) {
    progress = false;
    for (const f of folders) {
      if (dirs.has(f.id)) continue;
      const parent = dirs.get(f.parents[0]);
      let row;
      const top = movieDirs.get(f.parents[0]);
      if (isMovieFolder(f.name)) continue; // the full scan handles movie folders
      if (parent) row = { id: f.id, root: parent.root, show: parent.show, dir: parent.dir + "/" + f.name };
      else if ((top || roots.includes(f.parents[0])) && registered < 3) {
        registered++;
        const entry = await registerEntry(env, db, f, true, !!top);
        if (entry) {
          row = { id: f.id, root: top || f.parents[0], show: entry.show, dir: "/" + f.name };
          if (entry.needsMeta) metaJobs.push(entry);
        }
      }
      if (!row) continue;
      dirs.set(f.id, row);
      newDirs.push([row.id, row.root, row.show, row.dir]);
      progress = true;
    }
  }

  const media = [];
  for (const f of found) {
    if (f.mimeType === FOLDER || known.has(f.id)) continue;
    const parent = f.parents[0];
    let dir = dirs.get(parent);
    const top = movieDirs.get(parent);
    let movie = false;
    if (!dir && (top || roots.includes(parent)) && registered < 3 && parse(f.name).kind === "video") {
      registered++;
      const entry = await registerEntry(env, db, f, false, !!top);
      if (entry) {
        dir = { root: top || parent, show: entry.show, dir: "" };
        movie = entry.movie;
        if (entry.needsMeta) metaJobs.push(entry);
      }
    }
    if (!dir?.show || !roots.includes(dir.root)) continue;
    const info = parse(f.name, dir.dir);
    if (!["video", "sub", "part"].includes(info.kind)) continue;
    media.push([uuid(), f.id, dir.show, f.name, movie ? 1 : info.season, movie ? 1 : info.ep, info.version, info.kind,
      +f.size || 0, f.md5Checksum || null, dir.root, parent]);
  }
  if (newDirs.length) {
    await db.run(
      `INSERT OR IGNORE INTO dirs(id,root,show,dir) SELECT ${[0, 1, 2, 3].map(field).join(",")} FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM shows WHERE id=${field(2)})`,
      JSON.stringify(newDirs),
    );
    await db.run("INSERT OR IGNORE INTO dir_scan SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?)",now(),JSON.stringify(newDirs));
  }
  if (media.length)
    await db.run(
      `INSERT OR IGNORE INTO media(id,drive,show,name,season,ep,version,kind,size,hash,root,parent,seen,added) SELECT ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(field).join(",")},?,? FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM shows WHERE id=${field(2)})`,
      now(), now(), JSON.stringify(media),
    );
  for (const m of metaJobs) await enqueue(db, "meta:" + m.show, { show: m.show, name: m.name });
  return media.filter((x) => x[7] === "video").length;
}

export async function autoStatus(db) {
  try {
    return JSON.parse((await db.one("SELECT value FROM app_settings WHERE k='auto_sync'"))?.value || "null");
  } catch {
    return null;
  }
}
// A finished full pass rests this long before the next one. Without the rest,
// the faster queue would re-read the whole library around the clock.
const FULL_SCAN_REST = 30 * 60000;
// The unattended 3-minute update. "at" is the last successful check.
export async function autoSync(env, db) {
  let added = 0, error = "";
  const failed = (e) => { error = String(e?.message || e).slice(0, 120); };
  await db.run("CREATE TABLE IF NOT EXISTS app_settings(k TEXT PRIMARY KEY, value TEXT NOT NULL)");
  try { added = await addNewFiles(env, db); } catch (e) { failed(e); }
  try {
    const last = +(await db.one("SELECT value FROM app_settings WHERE k='full_scan'"))?.value || 0;
    const busy = await db.one("SELECT 1 FROM jobs WHERE task LIKE 'scan:%' LIMIT 1");
    // A large HLS upload holds more files than the quick check reads, so new
    // videos start a full pass at once.
    if (busy || added || now() - last >= FULL_SCAN_REST) {
      await start(env, db);
      await db.run("INSERT OR REPLACE INTO app_settings VALUES('full_scan',?)", String(now()));
    }
  } catch (e) { failed(e); }
  const prior = error ? await autoStatus(db) : null;
  await db.run(
    "INSERT OR REPLACE INTO app_settings VALUES('auto_sync',?)",
    JSON.stringify({ at: error ? prior?.at || 0 : now(), added, error }),
  );
  return added;
}
// Cheap check of Google Drive's change feed; safe to call every few seconds.
export async function watchDrive(env, db) {
  await db.run("CREATE TABLE IF NOT EXISTS app_settings(k TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const saved = Object.fromEntries((await db.all("SELECT k,value FROM app_settings WHERE k IN ('changes_token','rescan','full_scan')")).map((x) => [x.k, x.value]));
  const set = (k, v) => db.run("INSERT OR REPLACE INTO app_settings VALUES(?,?)", k, String(v));
  const call = async (path) => {
    const r = await drive(env, "/../changes" + path);
    if (!r.ok) throw Error("Drive changes " + r.status);
    return r.json();
  };
  let token = saved.changes_token, dirty = +saved.rescan || 0, added = 0, changed = 0;
  if (!token) {
    token = (await call("/startPageToken?supportsAllDrives=true")).startPageToken;
    if (!token) return { added, changed };
    await set("changes_token", token);
    dirty = 1;
  } else {
    const page = await call("?" + new URLSearchParams({
      pageToken: token, pageSize: "200", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
      fields: "nextPageToken,newStartPageToken,changes(fileId,removed,file(trashed,parents))",
    }));
    const changes = (page.changes || []).filter((c) => c.fileId);
    if (changes.length) {
      await ensureDirScan(db);
      await ensureMovieDirs(db);
      const ids = JSON.stringify(changes.flatMap((c) => [c.fileId, ...(c.file?.parents || [])]));
      const list = "(SELECT value FROM json_each(?1))";
      const known = new Set([...driveRoots(env), ...(await db.all(
        `SELECT id FROM dirs WHERE id IN ${list} UNION SELECT drive FROM media WHERE drive IN ${list} UNION SELECT source FROM shows WHERE source IN ${list} UNION SELECT id FROM movie_dirs WHERE id IN ${list}`, ids,
      )).map((x) => x.id)]);
      const ours = changes.filter((c) => known.has(c.fileId) || c.file?.parents?.some((p) => known.has(p)));
      changed = ours.length;
      const gone = ours.filter((c) => c.removed || c.file?.trashed).map((c) => c.fileId);
      if (gone.length) await db.run("UPDATE media SET active=0 WHERE active=1 AND drive IN (SELECT value FROM json_each(?))", JSON.stringify(gone));
      if (changed) { added = await addNewFiles(env, db); dirty = 1; }
    }
    const next = page.nextPageToken || page.newStartPageToken;
    if (next && next !== token) await set("changes_token", next);
  }
  // Moves and renames need a full pass, at most one per minute.
  if (dirty && now() - (+saved.full_scan || 0) >= 60000 && !(await db.one("SELECT 1 FROM jobs WHERE task LIKE 'scan:%' LIMIT 1"))) {
    await start(env, db);
    await set("full_scan", now());
    dirty = 0;
  }
  if (dirty !== (+saved.rescan || 0)) await set("rescan", dirty);
  return { added, changed };
}
const ORDINALS = ["", "اول", "دوم", "سوم", "چهارم", "پنجم", "ششم", "هفتم", "هشتم", "نهم", "دهم", "یازدهم", "دوازدهم",
  "سیزدهم", "چهاردهم", "پانزدهم", "شانزدهم", "هفدهم", "هجدهم", "نوزدهم", "بیستم"];
// Release details whose digits are never an episode number.
const TECH = /\[[\da-f]{8}\]|\([\da-f]{8}\)|\b(?:\d{3,4}[pi]|\d{3,4}x\d{3,4}|[24]k|[xh][ .]?26[45]|(?:8|10|12)[ -]?bits?|(?:aac|e?ac3|ddp?|dts|flac|opus|truehd)[ .-]?\d\.\d|[257]\.1|2\.0|hevc|avc|av1|aac|flac|bluray|b[dr]rip|web(?:-?dl|rip)?|hdtv|dvdrip|remux)\b/gi;
// "Show 05.fa.srt", "Show 05 Dubbed.mp4"
const LANGUAGE = /(?:[ ._-]+(?:fa|fas|per|farsi|en|eng|ar|ara|ja|jp|jpn|dual|(?:soft|hard)?sub(?:bed)?|dub(?:bed)?))+$/i;
const YEAR = "(?!(?:19|20)\\d\\d(?!\\d))";
const EPISODE = /(?:\b(?:s\d+[ .-]*)?e(?:p(?:isodes?)?)?[ .-]*|(?:قسمت|الحلقة|حلقة)[ .:#-]*)(\d{1,4})(?!\d)/i;
const LEADING = new RegExp("^(?:.*?\\s-\\s+)?#?" + YEAR + "(\\d{1,4})(?:v\\d+)?(?![\\da-z])", "i");
const TRAILING = new RegExp("[ .#-]" + YEAR + "(\\d{1,4})(?:\\.\\d)?(?:v\\d+)?[ .-]*(?:end|final)?[ .-]*$", "i");
const SEASONS = [
  /\b(\d{1,2})(?:st|nd|rd|th)[ .-]+season\b/i,
  /(?<!\bfinal[ .-])\bseason(?:[ .]*|-)(\d{1,3})(?!\d)/i,
  /(?<!['’`])\bs[ .-]?(\d{1,3})(?!\d)/i,
  /(?:فصل|الموسم|موسم)[ .:#-]*(\d{1,3})(?!\d)/i,
];
// A folder holding several seasons or episodes says nothing about one file.
const SPAN = /(?:\b(?:s|seasons?|e|ep|episodes?)|فصل|قسمت)[ .]?\d{1,4}(?:\s*[-~&+]\s*(?:s|e|ep|season|episode)[ .]?\d|[-~]\d|\s+(?:to|تا|و)\s+)/i;
const readable = (s) =>
  s
    .replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16))
    .replaceAll("ي", "ی")
    .replace(/[_\u200c]/g, " ")
    .replace(/[–—]/g, "-")
    .replace(/(فصل|قسمت)([ :-]*)(\p{L}+)/gu, (all, word, gap, n) =>
      ORDINALS.indexOf(n) > 0 ? word + " " + ORDINALS.indexOf(n) : all)
    .replace(TECH, "|");
const firstMatch = (patterns, s) => {
  for (const p of patterns) {
    const n = s.match(p)?.[1];
    if (n !== undefined) return +n;
  }
};
// An episode number that carries no "E", "Episode" or "قسمت" marker.
function bareEpisode(text, show) {
  let s = text.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").trim();
  // Digits in the title itself ("86", "Mob Psycho 100") are not episodes.
  if (/\p{L}/u.test(show) && s.length > show.length && s.toLowerCase().startsWith(show.toLowerCase()) && !/^[\p{L}\d]/u.test(s.slice(show.length)))
    s = s.slice(show.length);
  for (const p of SEASONS) s = s.replace(p, " ");
  const tidy = (x) => x.replace(/^[\s.|-]+/, "").replace(/\s+/g, " ").trim();
  for (const part of [tidy(s.replaceAll("|", " ")), tidy(s.split("|")[0])]) {
    const n = part.match(LEADING)?.[1] ?? (" " + part).match(TRAILING)?.[1];
    if (n !== undefined) return +n;
  }
  const n = text.match(new RegExp("[\\[(]" + YEAR + "(\\d{1,4})(?:v\\d+)?[\\])]"))?.[1];
  if (n !== undefined) return +n;
}
// HLS uploads keep one folder per episode, and the playlist inside has a name
// such as "index" or "1080p" that says nothing about the episode.
const PLAYLIST = /^(?:index|master|playlist|prog index|video|main|stream|output)?$/i;
// "Part 2" or "Cour 2" numbers a block of episodes, not one episode.
const BLOCK = /\b(?:part|cour|ova|movie|film)[ .-]*\d{1,2}[ |.-]*$/i;
function playlistEpisode(text, folders) {
  if (!PLAYLIST.test(text.replace(/[|.-]/g, " ").replace(/\s+/g, " ").trim())) return;
  // The first folder is the title itself ("Mob Psycho 100"), so it is skipped;
  // quality folders such as "1080p" or "hls" are passed over.
  const own = folders.slice(1).reverse().find((f) => f.replace(/hls|[|\s.-]/gi, ""));
  if (!own || SPAN.test(own) || BLOCK.test(own)) return;
  const title = folders[0].replace(/\[[^\]]*\]|\([^)]*\)/g, " ").split("|")[0].trim();
  return firstMatch([EPISODE], own) ?? bareEpisode(own.replace(/[ .-]*hls[ .-]*$/i, ""), title);
}
function numbers(base, dir) {
  const text = readable(base.replace(LANGUAGE, ""));
  const folders = dir.split("/").filter(Boolean).map(readable);
  // The closest folder wins over the title folder above it.
  const near = [...folders].reverse().filter((x) => !SPAN.test(x));
  const cross = text.match(/\b(\d{1,2})x(\d{2,3})\b/i);
  let season = cross ? +cross[1] : firstMatch(SEASONS, text);
  for (const f of near) season ??= firstMatch(SEASONS, f);
  const ep =
    firstMatch([EPISODE], text) ??
    (cross ? +cross[2] : undefined) ??
    bareEpisode(text, (folders[0] || "").replace(/\[[^\]]*\]|\([^)]*\)/g, " ").split("|")[0].trim()) ??
    playlistEpisode(text, folders) ??
    near.map((f) => firstMatch([EPISODE, /^\s*(\d{1,3})\s*$/], f)).find((n) => n !== undefined);
  const special=base.match(/(?:^|[\s_-]|e|ep|قسمت\s*)(\d{1,4}\.\d{1,2})(?=$|[\s_\[(-])/i);
  return { season: season ?? 1, ep: special && +special[1].split(".")[0]===ep ? +special[1] : ep ?? 1 };
}
export function parse(name, dir = "") {
  let ext = name.split(".").pop().toLowerCase(),
    base = name.slice(0, -ext.length - 1);
  base = base.replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16));
  dir = dir.replace(/[۰-۹٠-٩]/g, (x) => String(x.charCodeAt(0) % 16));
  const kind = ["mp4", "webm", "mov", "mkv", "m4v", "m3u8"].includes(ext)
    ? "video"
    : ["ass", "srt", "vtt"].includes(ext)
      ? "sub"
      : ["m2ts", "iso", "avi"].includes(ext)
        ? "archive"
        : ["ts", "m4s"].includes(ext)
          ? "part"
          : "ignore";
  // Segments are found by file name only; skip the work for hundreds of them.
  if (kind === "part") return { kind, season: 1, ep: 1, version: ext.toUpperCase() };
  const { season, ep } = numbers(base, dir);
  return {
    kind,
    season,
    ep,
    version:
      [
        ...(dir + " " + base).replaceAll("_"," ").matchAll(
          /\b(?:\d{3,4}p|4K|HEVC|x26[45]|remux|BluRay|WEB-DL|JP|EN|FA|AR|dual|dub|AV1|10bit)\b/gi,
        ),
      ]
        .map((x) => x[0])
        .join(" ") || ext.toUpperCase(),
  };
}
let cached;
// Thumbnails live on googleusercontent.com and may need the same access token.
export async function driveAsset(env, url) {
  const target = new URL(url);
  if (target.protocol !== "https:" || !target.hostname.endsWith(".googleusercontent.com"))
    throw Error("asset host");
  await accessToken(env);
  return fetch(target, { headers: { Authorization: "Bearer " + cached.token } });
}
async function accessToken(env) {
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
}
export async function drive(env, path, headers = {}, retry = true, method = "GET", body) {
  await accessToken(env);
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
  await ensureDirScan(db);
  const row = await db.one("SELECT id,source FROM shows WHERE id=?", id);
  if (!row) return false;
  await db.run("CREATE TABLE IF NOT EXISTS seen(uid TEXT,media TEXT,best REAL,done INTEGER,PRIMARY KEY(uid,media))");
  await db.run("CREATE TABLE IF NOT EXISTS downloads(uid TEXT,media TEXT,n INTEGER,stamp INTEGER,PRIMARY KEY(uid,media))");
  // D1 batch is atomic. The source ID stays excluded on every future Drive scan.
  await db.batch([
    db.stmt("INSERT OR IGNORE INTO removed_sources SELECT source,? FROM shows WHERE id=? AND source IS NOT NULL AND source<>''", now(), id),
    db.stmt("INSERT OR IGNORE INTO removed_sources SELECT id,? FROM dirs WHERE show=?", now(), id),
    db.stmt("INSERT OR IGNORE INTO removed_sources SELECT drive,? FROM media WHERE show=?", now(), id),
    db.stmt("DELETE FROM jobs WHERE json_extract(data,'$.show')=? OR json_extract(data,'$.parent') IN (SELECT id FROM dirs WHERE show=?) OR json_extract(data,'$.drive') IN (SELECT drive FROM media WHERE show=?) OR task=?", id, id, id, "meta:" + id),
    db.stmt("DELETE FROM tickets WHERE media IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM seen WHERE media IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM downloads WHERE media IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM history WHERE media IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM media_config WHERE id IN (SELECT id FROM media WHERE show=?)", id),
    db.stmt("DELETE FROM probes WHERE parent IN (SELECT id FROM dirs WHERE show=?)", id),
    db.stmt("DELETE FROM fav WHERE show=?", id),
    db.stmt("DELETE FROM marks WHERE show=?", id),
    db.stmt("DELETE FROM titles WHERE drive_id=(SELECT source FROM shows WHERE id=?) OR drive_id IN (SELECT drive FROM media WHERE show=?)", id, id),
    db.stmt("DELETE FROM lookups WHERE drive_id=(SELECT source FROM shows WHERE id=?) OR drive_id IN (SELECT drive FROM media WHERE show=?)", id, id),
    db.stmt("DELETE FROM images WHERE id IN (SELECT substr(json_extract(meta,'$.cover'),12) FROM shows WHERE id=? AND json_extract(meta,'$.cover') LIKE '/api/image/%' UNION SELECT substr(json_extract(meta,'$.banner'),12) FROM shows WHERE id=? AND json_extract(meta,'$.banner') LIKE '/api/image/%') AND NOT EXISTS(SELECT 1 FROM shows s WHERE s.id<>? AND instr(s.meta,'/api/image/'||images.id)>0)", id, id, id),
    db.stmt("DELETE FROM media WHERE show=?", id),
    db.stmt("DELETE FROM dir_scan WHERE id IN (SELECT id FROM dirs WHERE show=?)", id),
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
  return {...row, auto: await autoStatus(db), lastError: (await db.one(
    `SELECT error FROM jobs WHERE task LIKE 'scan:%' AND error<>'' AND json_extract(data,'$.root') IN (${args.map(() => "?").join(",")}) ORDER BY tries DESC,id LIMIT 1`,
    ...args,
  ))?.error || ""};
}

async function ensureDirScan(db){
  await db.run("CREATE TABLE IF NOT EXISTS dir_scan(id TEXT PRIMARY KEY, root TEXT, stamp INTEGER)");
}
export async function start(env, db, manual = false) {
  const roots = driveRoots(env);
  if (!roots.length || roots.some(root => !/^[\w-]{5,150}$/.test(root) || root.includes("REPLACE")))
    throw Error("FOLDER_ID");
  await ensureRemovalTable(db);
  await ensureDirScan(db);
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
// One HLS episode is hundreds of segment files. Segments are only looked up by
// name, so an unchanged one is re-marked weekly instead of on every scan.
const PART_REFRESH = 7 * 86400000;
const field = (n) => `json_extract(j.value,'$[${n}]')`;
// Stores a whole Drive page with a fixed number of statements, whatever its size.
async function savePage(db, d, { dirs, jobs, media }) {
  const ops = [];
  if (dirs.length)
    ops.push(db.stmt(
      `INSERT OR REPLACE INTO dirs SELECT ${field(0)},?,${field(1)},${field(2)} FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM shows WHERE id=${field(1)})`,
      d.root, JSON.stringify(dirs),
    ));
  if (dirs.length && !d.partial)
    ops.push(db.stmt("INSERT OR REPLACE INTO dir_scan SELECT json_extract(value,'$[0]'),?,? FROM json_each(?)",d.root,d.stamp,JSON.stringify(dirs)));
  if (jobs.length)
    ops.push(db.stmt(
      `INSERT OR IGNORE INTO jobs(task,data) SELECT ${field(0)},${field(1)} FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM shows WHERE id=${field(2)})`,
      JSON.stringify(jobs),
    ));
  let saved = -1;
  const ids = JSON.stringify(media.map((x) => x[1]));
  if (media.length) {
    ops.push(db.stmt(
      "UPDATE media SET seen=? WHERE drive IN (SELECT value FROM json_each(?)) AND coalesce(seen,0)<?-CASE WHEN kind='part' THEN ? ELSE 0 END",
      d.stamp, ids, d.stamp, PART_REFRESH,
    ));
    saved = ops.push(db.stmt(
      `INSERT INTO media(id,drive,show,name,season,ep,version,kind,size,hash,root,parent,seen,added) SELECT ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(field).join(",")},?,?,?,? FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM shows WHERE id=${field(2)})
 ON CONFLICT(drive) DO UPDATE SET root=excluded.root,show=excluded.show,parent=excluded.parent,name=excluded.name,size=excluded.size,hash=excluded.hash,kind=excluded.kind,seen=max(coalesce(seen,0),excluded.seen),active=1,season=CASE WHEN manual THEN season ELSE excluded.season END,ep=CASE WHEN manual THEN ep ELSE excluded.ep END,version=CASE WHEN manual THEN version ELSE excluded.version END
 WHERE active IS NOT 1 OR root IS NOT excluded.root OR show IS NOT excluded.show OR parent IS NOT excluded.parent OR name IS NOT excluded.name OR size IS NOT excluded.size OR hash IS NOT excluded.hash OR kind IS NOT excluded.kind OR (excluded.kind<>'part' AND NOT coalesce(manual,0) AND (season IS NOT excluded.season OR ep IS NOT excluded.ep OR version IS NOT excluded.version))`,
      d.root, d.parent, d.stamp, now(), JSON.stringify(media),
    )) - 1;
  }
  if (!ops.length) return;
  const done = await db.batch(ops);
  // A re-uploaded segment replaces the old file of the same name right away.
  if (saved >= 0 && done[saved].meta.changes && media.some((x) => x[7] === "part"))
    await db.run(
      "UPDATE media SET active=0 WHERE parent=? AND kind='part' AND active=1 AND seen<? AND drive NOT IN (SELECT value FROM json_each(?)) AND EXISTS(SELECT 1 FROM media n WHERE n.parent=media.parent AND n.name=media.name AND n.active=1 AND n.seen>media.seen)",
      d.parent, d.stamp, ids,
    );
}
async function scan(env, db, d) {
  const p = new URLSearchParams({
    q: "'" + d.parent + "' in parents and trashed=false",
    fields: "nextPageToken,files(id,name,mimeType,size,md5Checksum)",
    pageSize: d.show ? "1000" : "5",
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
    rows = { dirs: [], jobs: [], media: [] };
  if (!Array.isArray(page.files)) throw Error("Invalid Drive response");
  const current = d.show ? await db.one("SELECT json_extract(meta,'$.movie') movie FROM shows WHERE id=?", d.show) : null;
  if (d.show && !current) return;
  const uniqueFiles = new Map(page.files.filter(f => f?.id).map(f => [f.id, f]));
  for (let f of uniqueFiles.values()) {
    let folder = f.mimeType === "application/vnd.google-apps.folder",
      info = parse(f.name, d.dir);
    if (d.show && f.name.endsWith(".okima.json") && +f.size < 8192) {
      rows.jobs.push(["probe:" + f.id, JSON.stringify({
          show: d.show, parent: d.parent, drive: f.id,
          name: f.name.replace(/\.okima\.json$/, ".m3u8"),
        }), d.show]);
      continue;
    }
    if (!folder && info.kind === "ignore") continue;
    if (folder && isMovieFolder(f.name)) {
      await registerMovieDir(db, f.id, d.root);
      await enqueue(db, "scan:" + f.id, { root: d.root, parent: f.id, dir: "", stamp: d.stamp, movies: true });
      continue;
    }
    let show = d.show, movie = !!current?.movie;
    if (!show) {
      if (!folder && info.kind !== "video") continue;
      const entry = await registerEntry(env, db, f, folder, !!d.movies);
      if (!entry) continue;
      show = entry.show;
      movie = entry.movie;
      if (entry.needsMeta)
        rows.jobs.push(["meta:" + show, JSON.stringify({show, name: entry.name}), show]);
    }
    if (folder) {
      const data = {
        ...d,
        show,
        movies: undefined,
        parent: f.id,
        dir: d.dir + "/" + f.name,
        token: null,
      };
      rows.dirs.push([f.id, show, data.dir]);
      rows.jobs.push(["scan:" + f.id, JSON.stringify(data), show]);
    } else {
      rows.media.push([
        uuid(), f.id, show, f.name, movie ? 1 : info.season, movie ? 1 : info.ep, info.version,
        info.kind, +f.size || 0, f.md5Checksum || null,
      ]);
    }
  }
  await savePage(db, d, rows);
  if (page.nextPageToken) return { ...d, token: page.nextPageToken };
  if (d.show && rows.media.length && /^\/[^/]+$/.test(d.dir)) await classify(db, d.show, d.dir.slice(1));
}
export async function tick(env, db, scansOnly = false, onlyId = null, othersOnly = false, driveOnly = false) {
  const job = await db.one(
    "SELECT * FROM jobs WHERE due<=? AND tries<6" +
      (scansOnly ? " AND task LIKE 'scan:%'" : "") +
      (othersOnly ? " AND task NOT LIKE 'scan:%'" : "") +
      (driveOnly ? " AND task NOT LIKE 'meta:%'" : "") +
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
      if (!d.partial) await ensureDirScan(db);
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
        // Until the last folder is done the bound is -1, so no media row is read.
        "UPDATE media SET active=0 WHERE root=? AND seen<(CASE WHEN EXISTS(SELECT 1 FROM jobs WHERE id=? AND due=?) AND NOT EXISTS(SELECT 1 FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=? AND id<>? AND coalesce(json_extract(data,'$.partial'),0)=0) THEN ? ELSE -1 END) AND active=1 AND (kind IS NOT 'part' OR seen<?)",
        d.root, job.id, lock, d.root, job.id, d.stamp, d.stamp - PART_REFRESH,
      ));
      if(!d.partial) done.push(db.stmt(
        "DELETE FROM dir_scan WHERE root=? AND stamp<? AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND due=?) AND NOT EXISTS(SELECT 1 FROM jobs WHERE task LIKE 'scan:%' AND json_extract(data,'$.root')=? AND id<>? AND coalesce(json_extract(data,'$.partial'),0)=0)",
        d.root,d.stamp,job.id,lock,d.root,job.id));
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
    return "failed";
  }
  return true;
}
// One cron run works through many queued pages. HLS libraries queue at least one
// page per episode folder, so a single page per minute took hours.
const PAGE_COST = 12; // D1 statements one scan page can use
export async function drainQueue(env, db, budget, ms = 45000) {
  const until = now() + ms;
  const room = () => db.meter.used + PAGE_COST <= budget && now() < until;
  // One page always runs, even when other cron work used up the budget.
  await tick(env, db);
  // Scans sort first; give one metadata or label job its turn beside them.
  if (room()) await tick(env, db, false, null, true);
  // Then scan pages and labels. Metadata stays at one a run for provider limits.
  let failures = 0, result;
  while (failures < 3 && room() && (result = await tick(env, db, false, null, false, true)))
    if (result === "failed") failures++;
}
