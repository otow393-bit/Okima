import { drive, now } from "./sync.mjs";
// Response.text() always assumes UTF-8, which irreversibly destroys Persian
// windows-1256 and UTF-16 subtitle files. Detect the charset from the bytes.
export function decodeSubtitle(buffer) {
  const b = new Uint8Array(buffer);
  const as = (encoding) => new TextDecoder(encoding).decode(b);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return as("utf-8");
  if (b[0] === 0xff && b[1] === 0xfe) return as("utf-16le");
  if (b[0] === 0xfe && b[1] === 0xff) return as("utf-16be");
  // UTF-16 without a BOM: ASCII characters leave a zero in every other byte.
  let even = 0,
    odd = 0;
  const n = Math.min(b.length, 4096);
  for (let i = 0; i < n; i++)
    if (b[i] === 0) i % 2 ? odd++ : even++;
  if (odd > n / 8 && odd > even * 3) return as("utf-16le");
  if (even > n / 8 && even > odd * 3) return as("utf-16be");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {}
  // A UTF-8 file with a few damaged bytes must not be reread as windows-1256.
  const lossy = as("utf-8");
  let good = 0,
    bad = 0;
  for (const c of lossy)
    if (c === "\uFFFD") bad++;
    else if (c > "\x7f") good++;
  return good > bad * 10 ? lossy : as("windows-1256");
}
export function subtitles(text, ext) {
  const fmt = (t) =>
    t
      .trim()
      .replace(/^(\d):/, "0$1:")
      .replace(/,(\d{3})/, ".$1")
      .replace(/\.(\d\d)$/, ".$10");
  if (ext === "vtt") return text;
  if (ext === "ass")
    return (
      "WEBVTT\n\n" +
      text
        .split(/\r?\n/)
        .filter((x) => x.startsWith("Dialogue:"))
        .map((l) => {
          const a = l.split(",");
          return (
            fmt(a[1]) +
            " --> " +
            fmt(a[2]) +
            "\n" +
            a
              .slice(9)
              .join(",")
              .replace(/\{[^}]*\}/g, "")
              .replace(/\\N/g, "\n")
          );
        })
        .join("\n\n")
    );
  return "WEBVTT\n\n" + text.replace(/(\d\d:\d\d:\d\d),(\d{3})/g, "$1.$2");
}
export function playlist(s) {
  if (!s.trimStart().startsWith("#EXTM3U")) throw Error("Playlist");
  for (const l of s.split(/\r?\n/)) {
    if (!l.trim()) continue;
    const legal = (x) => /^[\w.-]+\.(m3u8|ts|m4s|vtt)$/i.test(x);
    if (l.startsWith("#")) {
      for (const m of l.matchAll(/URI="([^"]+)"/g))
        if (!legal(m[1])) throw Error("Invalid path");
    } else if (!legal(l)) throw Error("Invalid path");
  }
  return s;
}
export async function stream(req, env, db, key, p, uid) {
  const [, , , ticket, file] = p.split("/");
  let m = await db.one(
    "SELECT m.* FROM tickets t JOIN media m ON m.id=t.media JOIN shows s ON s.id=m.show WHERE t.k=? AND t.session=? AND t.expires>? AND s.hidden=0 AND m.active=1",
    ticket,
    key,
    now(),
  );
  if (
    !m ||
    (m.root &&
      !env.FOLDER_ID.split(",")
        .map((x) => x.trim())
        .includes(m.root))
  )
    return new Response(null, { status: 403 });
  if (file !== "main") {
    if (
      !m.name.toLowerCase().endsWith(".m3u8") ||
      !/^[\w.-]+\.(ts|m4s|m3u8|vtt)$/i.test(file)
    )
      return new Response(null, { status: 404 });
    m = await db.one(
      "SELECT * FROM media WHERE parent=? AND show=? AND active=1 AND name=?",
      m.parent,
      m.show,
      file,
    );
    if (!m) return new Response(null, { status: 404 });
  }
  const ext = m.name.toLowerCase().split(".").pop(),
    convert = ["ass", "srt", "vtt", "m3u8"].includes(ext);
  if (convert && m.size > 3000000) return new Response(null, { status: 413 });
  const download = new URL(req.url).searchParams.get("download") === "1";
  if (download && (env.DOWNLOAD_ENABLED === "off" || file !== "main" || m.kind !== "video" || !["mp4","m4v","mov","webm","mkv"].includes(ext))) return new Response(null,{status:403});
  const range = req.headers.get("Range");
  const res = await drive(
    env,
    "/" + encodeURIComponent(m.drive) + "?alt=media&supportsAllDrives=true",
    range && !convert ? { Range: range } : {},
  );
  if (!res.ok)
    return new Response(null, { status: res.status === 416 ? 416 : 502 });
  const headers = new Headers({
    "Cache-Control": "private,no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Content-Type":
      {
        mp4: "video/mp4",
        m4v: "video/mp4",
        mov: "video/quicktime",
        webm: "video/webm",
        mkv: "video/x-matroska",
        m3u8: "application/vnd.apple.mpegurl",
        ts: "video/mp2t",
        m4s: "video/iso.segment",
      }[ext] || "text/vtt; charset=utf-8",
  });
  if (download) {
    // Count a successful transfer start once across range requests.
    if(uid && res.body) try {
      await db.run("CREATE TABLE IF NOT EXISTS download_starts(ticket TEXT PRIMARY KEY,expires INTEGER)");
      await db.batch([
        db.stmt("INSERT INTO downloads SELECT ?,?,1,? WHERE NOT EXISTS(SELECT 1 FROM download_starts WHERE ticket=?) AND EXISTS(SELECT 1 FROM media WHERE id=?) ON CONFLICT(uid,media) DO UPDATE SET n=n+1,stamp=excluded.stamp",uid,m.id,now(),ticket,m.id),
        db.stmt("INSERT OR IGNORE INTO download_starts VALUES(?,?)",ticket,now()+14400000),
        db.stmt("DELETE FROM download_starts WHERE expires<?",now())
      ]);
    } catch {console.warn("Download statistics unavailable");}
    const name = String(m.name).replace(/[\r\n]/g, "_");
    headers.set("Content-Disposition", "attachment; filename=\"video."+ext+"\"; filename*=UTF-8''"+encodeURIComponent(name).replace(/['()*]/g,c=>"%"+c.charCodeAt(0).toString(16)));
    headers.set("Content-Type", "application/octet-stream");
  }
  if (convert)
    return new Response(
      ext === "m3u8"
        ? playlist(await res.text())
        : subtitles(decodeSubtitle(await res.arrayBuffer()), ext),
      { headers },
    );
  for (const h of ["content-range", "content-length", "accept-ranges"])
    if (res.headers.has(h)) headers.set(h, res.headers.get(h));
  return new Response(res.body, { status: res.status, headers });
}
