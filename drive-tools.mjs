// Pure helpers for the Drive manager (no DOM, covered by tests).
export const FOLDER = "application/vnd.google-apps.folder";

export function kindOf(f) {
  if (f.mimeType === FOLDER) return "folder";
  const name = f.name.toLowerCase();
  if (/\.(srt|ass|ssa|vtt|sub)$/.test(name)) return "subtitle";
  if (f.mimeType?.startsWith("video/") || /\.(mkv|mp4|webm|avi|mov|m4v|ts)$/.test(name))
    return "video";
  if (f.mimeType?.startsWith("image/")) return "image";
  if (f.mimeType?.startsWith("audio/")) return "audio";
  if (/\.(zip|rar|7z|tar|gz)$/.test(name)) return "archive";
  return "file";
}

export function formatSize(bytes) {
  if (bytes === undefined || bytes === null || bytes === "") return "—";
  let n = Number(bytes);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i && n < 100 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

const latin = (s) =>
  s.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));

export function episodeOf(name) {
  const s = latin(String(name));
  const match =
    s.match(/s\d{1,2}[\s._-]*e(\d{1,4})/i) ||
    s.match(/(?:^|[\s._\-[(])(?:episode|ep|e)[\s._]*(\d{1,4})(?![\dp])/i) ||
    s.match(/قسمت[\s._-]*(\d{1,4})/) ||
    s.match(/ - (\d{1,4})(?![\dp])/) ||
    s.match(/^(\d{1,3})(?=\.[a-z0-9]+$)/i);
  return match ? Number(match[1]) : null;
}

// Missing episode numbers between the first and last video in one folder.
export function episodeReport(files) {
  const found = new Set();
  for (const f of files) {
    if (kindOf(f) !== "video") continue;
    const n = episodeOf(f.name);
    if (n !== null) found.add(n);
  }
  if (found.size < 2) return null;
  const first = Math.min(...found);
  const last = Math.max(...found);
  if (last - first > 2000) return null;
  const missing = [];
  for (let n = first; n <= last; n++) if (!found.has(n)) missing.push(n);
  return { first, last, count: found.size, missing };
}

// Files with identical content inside the loaded list.
export function duplicateIds(files) {
  const groups = new Map();
  for (const f of files) {
    if (!f.md5Checksum) continue;
    groups.set(f.md5Checksum, [...(groups.get(f.md5Checksum) || []), f.id]);
  }
  return new Set([...groups.values()].filter((g) => g.length > 1).flat());
}

export function splitName(name, folder = false) {
  // Keeps language suffixes such as ".fa.srt" together with the extension.
  const match = folder
    ? null
    : name.match(/^(.+?)((?:\.(?:fa|en|ar|fas|per|eng|ara))?\.(?:srt|ass|ssa|vtt|sub)|\.[a-z0-9]{1,5})$/i);
  return match ? [match[1], match[2]] : [name, ""];
}

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export const compareNames = (a, b) => natural.compare(a, b);

/**
 * Returns [{ file, name }] for a batch rename.
 * modes: replace {find, replace} · affix {prefix, suffix}
 *        number {template, start, pad}; template tokens: {n} counter, {ep} detected episode.
 * A video and its subtitle with the same base name get the same number.
 */
export function renamePlan(files, options) {
  const sorted = [...files].sort((a, b) => compareNames(a.name, b.name));
  const pad = (n) => String(n).padStart(Number(options.pad) || 1, "0");
  const numbers = new Map();
  let next = Number(options.start ?? 1) || 0;
  return sorted.map((file) => {
    const [base, ext] = splitName(file.name, file.mimeType === FOLDER);
    let name = file.name;
    if (options.mode === "replace") {
      if (options.find)
        name = base.split(options.find).join(options.replace || "") + ext;
    } else if (options.mode === "affix") {
      name = (options.prefix || "") + base + (options.suffix || "") + ext;
    } else if (options.template) {
      if (!numbers.has(base)) numbers.set(base, next++);
      const episode = episodeOf(file.name);
      name =
        options.template
          .replaceAll("{n}", pad(numbers.get(base)))
          .replaceAll("{ep}", pad(episode ?? numbers.get(base))) + ext;
    }
    return { file, name: name.trim() };
  });
}

export function parseFolderLink(text) {
  const s = String(text).trim();
  return (
    s.match(/drive\.google\.com\/.*folders\/([\w-]+)/)?.[1] ||
    s.match(/drive\.google\.com\/open\?id=([\w-]+)/)?.[1] ||
    null
  );
}

// How the built-in viewer can show a file ("" = no preview).
export function previewKind(f) {
  if (f.mimeType?.startsWith("application/vnd.google-apps.")) return "";
  const kind = kindOf(f);
  if (kind === "video" || kind === "audio" || kind === "subtitle") return kind;
  if (/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(f.mimeType || "")) return "image";
  return /\.(txt|nfo)$/i.test(f.name) ? "subtitle" : "";
}

// Many Persian subtitles are still saved as Windows-1256.
export function decodeText(bytes) {
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  // A cut-off last character must not switch the whole file to another charset.
  if ((utf8.match(/\uFFFD/g) || []).length < 3) return utf8;
  return new TextDecoder("windows-1256").decode(bytes);
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const s = Math.ceil(seconds);
  if (s < 60) return `${s.toLocaleString("fa-IR")} ثانیه`;
  if (s < 3600) return `${Math.ceil(s / 60).toLocaleString("fa-IR")} دقیقه`;
  return `${(s / 3600).toLocaleString("fa-IR", { maximumFractionDigits: 1 })} ساعت`;
}
