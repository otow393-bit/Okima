import { drive, now } from "./sync.mjs";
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
export async function stream(req, env, db, key, p) {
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
      !m.name.endsWith(".m3u8") ||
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
    const name = String(m.name).replace(/[\r\n]/g, "_");
    headers.set("Content-Disposition", "attachment; filename=\"video."+ext+"\"; filename*=UTF-8''"+encodeURIComponent(name).replace(/['()*]/g,c=>"%"+c.charCodeAt(0).toString(16)));
    headers.set("Content-Type", "application/octet-stream");
  }
  if (convert)
    return new Response(
      ext === "m3u8"
        ? playlist(await res.text())
        : subtitles(await res.text(), ext),
      { headers },
    );
  for (const h of ["content-range", "content-length", "accept-ranges"])
    if (res.headers.has(h)) headers.set(h, res.headers.get(h));
  return new Response(res.body, { status: res.status, headers });
}
