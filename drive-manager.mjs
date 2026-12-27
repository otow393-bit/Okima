// Owner-only Google Drive file manager API (/api/admin/drive-manager).
// The Worker checks the owner session and the Origin header before calling this.
const FOLDER = "application/vnd.google-apps.folder";
export const CHUNK = 8 * 1024 * 1024;
const FIELDS =
  "id,name,mimeType,size,parents,trashed,modifiedTime,md5Checksum,webViewLink," +
  "starred,shared,hasThumbnail,shortcutDetails(targetId,targetMimeType)," +
  "capabilities(canAddChildren,canRename,canMoveItemWithinDrive,canTrash,canCopy,canDownload)";
// Only these types may be displayed on the site's own origin. Anything else
// (HTML, SVG, ...) could run script with the owner's session, so it downloads.
const INLINE = /^(video|audio)\/[\w.+-]+$|^image\/(png|jpeg|gif|webp|avif|bmp)$/;
const TEXT_FILE = /\.(srt|ass|ssa|vtt|sub|txt|nfo)$/i;
const valid = (id) =>
  typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id);
const validName = (name) =>
  typeof name === "string" &&
  !!name.trim() &&
  name.length <= 200 &&
  !/[\u0000-\u001f]/.test(name);
const libraryRoots = (env) =>
  String(env.FOLDER_ID || "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => valid(x) && !x.includes("REPLACE"));
// Drive query strings use backslash escaping inside single quotes.
const quote = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");

class Fail extends Error {
  constructor(message, status = 400, code = "") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function driveError(r) {
  const e = await r.json().catch(() => ({}));
  const text = e.error?.message || "";
  const reason = e.error?.errors?.[0]?.reason || "";
  if (r.status === 429 || /rateLimit/i.test(reason))
    return new Fail("گوگل موقتاً درخواست‌ها را محدود کرده است.", 429, "rate");
  if (/storageQuota/i.test(reason))
    return new Fail("فضای گوگل درایو پر است.", 400, "quota");
  if (r.status === 403 && /insufficient|scope|permission/i.test(text + reason))
    return new Fail(
      "مجوز کافی نیست. دسترسی ویرایش در گوگل و مجوز مدیریت درایو را بررسی کنید.",
      403,
      "scope",
    );
  if (r.status === 404)
    return new Fail("فایل یا پوشه پیدا نشد.", 404, "missing");
  return new Fail(text || `Drive ${r.status}`);
}

export async function manageDrive(env, req, drive, asset) {
  const json = (v, s = 200) =>
    Response.json(v, { status: s, headers: { "Cache-Control": "no-store" } });

  const call = async (path, method = "GET", body) => {
    const r = await drive(env, path, {}, true, method, body);
    if (!r.ok) throw await driveError(r);
    return r.json();
  };
  const one = (id, query = "") =>
    "/" + encodeURIComponent(id) + query + "?" + new URLSearchParams({
      fields: FIELDS,
      supportsAllDrives: "true",
    });
  const meta = (id) => call(one(id));
  const writableFolder = async (id) => {
    if (!valid(id)) throw new Fail("پوشهٔ مقصد نامعتبر است.");
    const d = await meta(id);
    if (
      d.trashed ||
      d.mimeType !== FOLDER ||
      d.capabilities?.canAddChildren === false
    )
      throw new Fail("در پوشهٔ مقصد اجازهٔ نوشتن ندارید.");
    return d;
  };

  // Marks items that the Okima library already uses. Best effort only.
  const markLibrary = async (files) => {
    const roots = new Set(libraryRoots(env));
    const used = new Set();
    if (env.DB && files.length) {
      const ids = JSON.stringify(files.map((f) => f.id));
      for (const sql of [
        "SELECT source id FROM shows WHERE source IN (SELECT value FROM json_each(?))",
        "SELECT id FROM dirs WHERE id IN (SELECT value FROM json_each(?))",
        "SELECT drive id FROM media WHERE active=1 AND drive IN (SELECT value FROM json_each(?))",
      ]) {
        try {
          const r = await env.DB.prepare(sql).bind(ids).all();
          for (const row of r.results || []) used.add(row.id);
        } catch {
          // A table may not exist before the first library scan.
        }
      }
    }
    return files.map((f) => ({
      ...f,
      ...(used.has(f.id) ? { inLibrary: true } : {}),
      ...(roots.has(f.id) ? { libraryRoot: true } : {}),
    }));
  };

  const breadcrumbs = async (folder) => {
    const path = [{ id: folder.id, name: folder.name }];
    const seen = new Set([folder.id]);
    let parent = folder.parents?.[0];
    while (parent && !seen.has(parent) && path.length < 20) {
      seen.add(parent);
      let p;
      try {
        p = await meta(parent);
      } catch {
        break; // Shared folders can hide their ancestors.
      }
      path.unshift({ id: p.id, name: p.name });
      parent = p.parents?.[0];
    }
    return path;
  };

  async function info() {
    // drive() prefixes ".../drive/v3/files"; "/../about" resolves to the about endpoint.
    const about = await call(
      "/../about?fields=storageQuota,user(displayName,emailAddress)",
    ).catch(() => ({}));
    const roots = [];
    for (const id of libraryRoots(env).slice(0, 20)) {
      try {
        const f = await meta(id);
        roots.push({ id: f.id, name: f.name });
      } catch {
        roots.push({ id, name: "پوشهٔ در دسترس نیست" });
      }
    }
    return { roots, quota: about.storageQuota, user: about.user };
  }

  // Thumbnails are relayed because the site's CSP only allows its own images.
  async function thumbnail(q) {
    const id = q.get("id");
    if (!valid(id)) throw new Fail("شناسهٔ فایل نامعتبر است.");
    const f = await call(
      "/" + id + "?" + new URLSearchParams({ fields: "thumbnailLink", supportsAllDrives: "true" }),
    );
    let link;
    try {
      link = new URL(f.thumbnailLink);
    } catch {
      throw new Fail("تصویر بندانگشتی ندارد.", 404, "missing");
    }
    if (!asset || link.protocol !== "https:" || !link.hostname.endsWith(".googleusercontent.com"))
      throw new Fail("تصویر بندانگشتی ندارد.", 404, "missing");
    const size = q.get("size") === "large" ? "=s1280" : "=s240";
    const r = await asset(env, link.href.replace(/=s\d+[\w-]*$/, size));
    const type = r.headers.get("Content-Type") || "";
    if (!r.ok || !INLINE.test(type)) throw new Fail("تصویر بندانگشتی ندارد.", 404, "missing");
    return new Response(r.body, {
      headers: {
        "Content-Type": type,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Streams a file for preview or download. Range requests keep video seekable.
  async function content(q) {
    const id = q.get("id");
    if (!valid(id)) throw new Fail("شناسهٔ فایل نامعتبر است.");
    const f = await meta(id);
    if (f.mimeType?.startsWith("application/vnd.google-apps."))
      throw new Fail("اسناد گوگل را از خود گوگل باز کنید.");
    if (f.capabilities?.canDownload === false) throw new Fail("دانلود این فایل مجاز نیست.", 403);
    const range = req.headers.get("Range");
    const r = await drive(
      env,
      "/" + id + "?alt=media&supportsAllDrives=true",
      range && /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {},
    );
    if (!r.ok && r.status !== 416) throw await driveError(r);
    const text = TEXT_FILE.test(f.name);
    const download = q.get("download") === "1" || !(text || INLINE.test(f.mimeType));
    const headers = new Headers({
      "Content-Type": text
        ? "text/plain; charset=utf-8"
        : INLINE.test(f.mimeType)
          ? f.mimeType
          : "application/octet-stream",
      "Content-Disposition":
        (download ? "attachment" : "inline") +
        "; filename*=UTF-8''" +
        encodeURIComponent(f.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16)),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "bytes",
    });
    if (!download) headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    for (const name of ["Content-Length", "Content-Range"])
      if (r.headers.get(name)) headers.set(name, r.headers.get(name));
    return new Response(r.body, { status: r.status, headers });
  }

  async function list(q) {
    const view = q.get("view") || "folder";
    if (view === "info") return info();
    const page = q.get("page");
    const args = new URLSearchParams({
      fields: `nextPageToken,files(${FIELDS})`,
      pageSize: "200",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (page) args.set("pageToken", page);
    const out = {};

    if (view === "folder") {
      const parent = q.get("parent") || "root";
      if (!valid(parent)) throw new Fail("شناسهٔ پوشه نامعتبر است.");
      const folder = await meta(parent);
      if (folder.trashed || folder.mimeType !== FOLDER)
        throw new Fail("این شناسه یک پوشهٔ فعال نیست.");
      out.folder = folder;
      if (!page) out.path = await breadcrumbs(folder);
      args.set("q", `'${quote(folder.id)}' in parents and trashed = false`);
      args.set("orderBy", "folder,name_natural");
    } else if (view === "search") {
      const term = (q.get("q") || "").trim().slice(0, 100);
      if (!term) throw new Fail("عبارت جست‌وجو خالی است.");
      args.set("q", `name contains '${quote(term)}' and trashed = false`);
    } else if (view === "recent") {
      args.set("q", `mimeType != '${FOLDER}' and trashed = false`);
      args.set("orderBy", "modifiedTime desc");
    } else if (view === "starred") {
      args.set("q", "starred = true and trashed = false");
      args.set("orderBy", "folder,name_natural");
    } else if (view === "shared") {
      args.set("q", "sharedWithMe = true and trashed = false");
    } else if (view === "large") {
      // Only files that count against this account's storage.
      args.set("q", `'me' in owners and mimeType != '${FOLDER}' and trashed = false`);
      args.set("orderBy", "quotaBytesUsed desc");
    } else if (view === "trash") {
      args.set("q", "trashed = true");
      args.set("orderBy", "modifiedTime desc");
    } else throw new Fail("نمای نامعتبر است.");

    const result = await call("?" + args);
    return {
      ...out,
      files: await markLibrary(result.files || []),
      nextPageToken: result.nextPageToken,
    };
  }

  // Uploads are relayed in small chunks, so the browser never needs a Google
  // token and the site's Content-Security-Policy stays unchanged.
  async function relayChunk() {
    let session;
    try {
      session = new URL(req.headers.get("X-Upload-Session") || "");
    } catch {
      throw new Fail("نشست آپلود نامعتبر است.");
    }
    if (
      session.origin !== "https://www.googleapis.com" ||
      session.pathname !== "/upload/drive/v3/files" ||
      !session.searchParams.get("upload_id")
    )
      throw new Fail("نشست آپلود نامعتبر است.");
    const q = new URL(req.url).searchParams;
    const start = Number(q.get("start"));
    const total = Number(q.get("total"));
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(total) ||
      start < 0 ||
      total < 0 ||
      bytes.length > CHUNK ||
      start + bytes.length > total
    )
      throw new Fail("تکهٔ آپلود نامعتبر است.");
    // An empty body with "bytes */total" asks Google how much it already has.
    const range = bytes.length
      ? `bytes ${start}-${start + bytes.length - 1}/${total}`
      : `bytes */${total}`;
    const r = await fetch(session, {
      method: "PUT",
      headers: { "Content-Range": range },
      body: bytes,
      redirect: "manual",
    });
    if (r.status === 308) {
      const last = r.headers.get("Range")?.match(/-(\d+)$/)?.[1];
      return { done: false, received: last ? Number(last) + 1 : 0 };
    }
    if (!r.ok) throw await driveError(r);
    return { done: true, received: total, file: await r.json() };
  }

  async function act(b) {
    if (b.confirm !== true) throw new Fail("Confirmation required");

    if (b.action === "mkdir") {
      if (!validName(b.name)) throw new Fail("نام پوشه نامعتبر است.");
      if (!valid(b.parent)) throw new Fail("پوشهٔ مقصد نامعتبر است.");
      // Google itself rejects folders the account cannot write to.
      return call("?supportsAllDrives=true&fields=id,name", "POST", {
        name: b.name.trim(),
        mimeType: FOLDER,
        parents: [b.parent],
      });
    }

    if (b.action === "upload-start") {
      if (!validName(b.name)) throw new Fail("نام فایل نامعتبر است.");
      if (!Number.isSafeInteger(b.size) || b.size <= 0)
        throw new Fail("فایل خالی را نمی‌توان آپلود کرد.");
      await writableFolder(b.parent);
      const type = /^[\w.+-]+\/[\w.+-]+$/.test(b.mimeType)
        ? b.mimeType
        : "application/octet-stream";
      const r = await drive(
        env,
        "/../../../upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name",
        {
          "X-Upload-Content-Type": type,
          "X-Upload-Content-Length": String(b.size),
        },
        true,
        "POST",
        { name: b.name.trim(), parents: [b.parent] },
      );
      if (!r.ok) throw await driveError(r);
      const session = r.headers.get("Location");
      if (!session) throw new Fail("گوگل نشست آپلود نساخت.");
      return { session, chunk: CHUNK };
    }

    if (!valid(b.id)) throw new Fail("شناسهٔ فایل نامعتبر است.");
    const f = await meta(b.id);
    // "My Drive" itself has no parent; shared items may not either, but those
    // can still be renamed or starred.
    if (!f.parents?.length && (b.action === "trash" || b.action === "move") && !f.shared)
      throw new Fail("این مورد قابل تغییر نیست.");
    const isRoot = libraryRoots(env).includes(f.id);
    const patch = (body) => call(one(f.id), "PATCH", body);

    if (b.action === "star") return patch({ starred: b.value === true });
    if (b.action === "restore") {
      if (!f.trashed) return { id: f.id, unchanged: true };
      return patch({ trashed: false });
    }
    if (f.trashed) throw new Fail("این فایل در سطل زباله است.");

    if (b.action === "rename") {
      if (!validName(b.name)) throw new Fail("نام جدید نامعتبر است.");
      return patch({ name: b.name.trim() });
    }
    if (b.action === "trash") {
      if (isRoot)
        throw new Fail("پوشهٔ اصلی کتابخانه را نمی‌توان حذف کرد.");
      return patch({ trashed: true });
    }
    if (b.action === "copy") {
      if (f.mimeType === FOLDER)
        throw new Fail("گوگل درایو کپی مستقیم پوشه را پشتیبانی نمی‌کند.");
      const dest = await writableFolder(b.destination);
      return call(one(f.id, "/copy"), "POST", {
        name: f.name,
        parents: [dest.id],
      });
    }
    if (b.action !== "move" || !valid(b.destination) || !valid(b.source))
      throw new Fail("عملیات نامعتبر است.");
    if (isRoot)
      throw new Fail("پوشهٔ اصلی کتابخانه را نمی‌توان جابه‌جا کرد.");
    if (!f.parents?.includes(b.source))
      throw new Fail("مبدأ تغییر کرده است؛ فهرست را بازخوانی کنید.");
    const dest = await writableFolder(b.destination);
    if (f.id === dest.id) throw new Fail("پوشه را نمی‌توان داخل خودش برد.");
    if (f.parents.includes(dest.id)) return { id: f.id, unchanged: true };
    if (f.mimeType === FOLDER) {
      let a = dest;
      const seen = new Set();
      while (a) {
        if (a.id === f.id || seen.has(a.id))
          throw new Fail("مقصد داخل همین پوشه قرار دارد.");
        seen.add(a.id);
        if (seen.size > 30) throw new Fail("ساختار پوشه‌ها بیش از حد عمیق است.");
        a = a.parents?.[0] ? await meta(a.parents[0]) : null;
      }
    }
    return call(
      "/" +
        f.id +
        "?" +
        new URLSearchParams({
          addParents: dest.id,
          removeParents: b.source,
          supportsAllDrives: "true",
          fields: "id,name,parents",
        }),
      "PATCH",
      {},
    );
  }

  try {
    const q = new URL(req.url).searchParams;
    if (req.method === "GET") {
      if (q.get("view") === "thumb") return await thumbnail(q);
      if (q.get("view") === "content") return await content(q);
      return json(await list(q));
    }
    if (req.method !== "POST") return json({ error: "Method" }, 405);
    if (q.get("upload") === "chunk") return json(await relayChunk());
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") throw new Fail("درخواست نامعتبر است.");
    return json(await act(body));
  } catch (e) {
    return json(
      {
        error: String(e.message || e).slice(0, 400),
        ...(e.code ? { code: e.code } : {}),
      },
      e.status || 400,
    );
  }
}
