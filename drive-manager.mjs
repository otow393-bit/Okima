const folderType = "application/vnd.google-apps.folder";
const fields =
  "id,name,mimeType,size,parents,trashed,capabilities(canAddChildren,canMoveItemWithinDrive,canRename)";
const valid = (id) =>
  typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id);
export async function manageDrive(env, req, drive) {
  const json = (v, s = 200) =>
    Response.json(v, { status: s, headers: { "Cache-Control": "no-store" } });
  const call = async (path, method = "GET", body) => {
    const r = await drive(env, path, {}, true, method, body);
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      if (
        r.status === 403 &&
        /insufficient|scope|permission/i.test(e.error?.message || "")
      )
        throw Error(
          "مجوز کافی نیست. دسترسی ویرایش در گوگل و مجوز مدیریت درایو را بررسی کنید.",
        );
      throw Error(e.error?.message || `Drive ${r.status}`);
    }
    return r.json();
  };
  const meta = (id) =>
    call(
      "/" +
        encodeURIComponent(id) +
        "?" +
        new URLSearchParams({ fields, supportsAllDrives: "true" }),
    );
  try {
    const q = new URL(req.url).searchParams;
    if (req.method === "GET") {
      const parent = q.get("parent") || "root";
      if (!valid(parent)) return json({ error: "Invalid folder" }, 400);
      const p = await meta(parent);
      if (p.trashed || p.mimeType !== folderType) throw Error("Invalid folder");
      const args = new URLSearchParams({
        q: `'${p.id}' in parents and trashed = false`,
        fields: `nextPageToken,files(${fields})`,
        pageSize: "100",
        orderBy: "folder,name_natural",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      if (q.get("page")) args.set("pageToken", q.get("page"));
      return json({ folder: p, ...(await call("?" + args)) });
    }
    const b = await req.json();
    if (b.confirm !== true)
      return json({ error: "Confirmation required" }, 400);
    if (b.action === "mkdir") {
      if (
        !valid(b.parent) ||
        typeof b.name !== "string" ||
        !b.name.trim() ||
        b.name.length > 200
      )
        throw Error("Invalid folder name");
      return json(
        await call("?supportsAllDrives=true&fields=id,name", "POST", {
          name: b.name.trim(),
          mimeType: folderType,
          parents: [b.parent],
        }),
      );
    }
    if (!valid(b.id)) throw Error("Invalid file");
    const f = await meta(b.id);
    if (f.trashed || !f.parents?.length) throw Error("File unavailable");
    if (b.action === "rename") {
      if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 200)
        throw Error("Invalid name");
      return json(
        await call(
          "/" + f.id + "?supportsAllDrives=true&fields=id,name",
          "PATCH",
          { name: b.name.trim() },
        ),
      );
    }
    if (b.action !== "move" || !valid(b.destination) || !valid(b.source))
      throw Error("Invalid operation");
    if (!f.parents.includes(b.source))
      throw Error("Source changed; refresh the list");
    const dest = await meta(b.destination);
    if (
      dest.trashed ||
      dest.mimeType !== folderType ||
      dest.capabilities?.canAddChildren === false
    )
      throw Error("Destination is not writable");
    if (f.id === dest.id) throw Error("Cannot move folder into itself");
    if (f.parents.includes(dest.id)) return json({ id: f.id, unchanged: true });
    if (f.mimeType === folderType) {
      let a = dest;
      const seen = new Set();
      while (a) {
        if (a.id === f.id || seen.has(a.id))
          throw Error("Invalid destination hierarchy");
        seen.add(a.id);
        if (seen.size > 30) throw Error("Folder hierarchy too deep");
        a = a.parents?.[0] ? await meta(a.parents[0]) : null;
      }
    }
    return json(
      await call(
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
      ),
    );
  } catch (e) {
    return json({ error: String(e.message || e).slice(0, 400) }, 400);
  }
}
