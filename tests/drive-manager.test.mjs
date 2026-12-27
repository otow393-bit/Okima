import { test } from "node:test";
import assert from "node:assert/strict";
import { manageDrive } from "../drive-manager.mjs";
import {
  duplicateIds,
  episodeOf,
  episodeReport,
  formatSize,
  parseFolderLink,
  renamePlan,
  previewKind,
  decodeText,
} from "../drive-tools.mjs";

const folder = "application/vnd.google-apps.folder";
function mock(extra = {}) {
  const calls = [];
  const drive = async (e, path, h, r, method, body) => {
    calls.push({ path, method, body });
    const id = path.split("?")[0].slice(1).split("/")[0];
    if (method === "PATCH") return Response.json({ id, parents: ["dest"] });
    if (path.startsWith("?")) return Response.json({ id: "new", files: [] });
    const isFile = id.startsWith("file");
    return Response.json({
      id: id === "root" ? "source" : id,
      name: id,
      mimeType: isFile ? "video/mp4" : folder,
      parents: isFile || id === "lib" ? ["source"] : [],
      capabilities: { canAddChildren: true },
      ...extra[id],
    });
  };
  return { calls, drive };
}
const url = "https://example.com/api/admin/drive-manager";
const post = (b) => new Request(url, { method: "POST", body: JSON.stringify({ confirm: true, ...b }) });
const get = (q = "") => new Request(url + q);
const writes = (calls) => calls.filter((c) => c.method !== "GET");

test("move uses parent patch without downloading", async () => {
  const { calls, drive } = mock();
  const r = await manageDrive({}, post({ action: "move", id: "file", source: "source", destination: "dest" }), drive);
  assert.equal(r.status, 200);
  assert.match(calls.at(-1).path, /addParents=dest&removeParents=source/);
  assert.equal(calls.at(-1).method, "PATCH");
});
test("reject unconfirmed and stale source", async () => {
  const { calls, drive } = mock();
  assert.equal((await manageDrive({}, post({ action: "move", confirm: false }), drive)).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await manageDrive({}, post({ action: "move", id: "file", source: "wrong", destination: "dest" }), drive)).status, 400);
  assert.equal(writes(calls).length, 0);
});
test("list folder uses actual root id and returns the path", async () => {
  const { calls, drive } = mock();
  const r = await manageDrive({}, get(), drive);
  assert.equal(r.status, 200);
  assert.match(decodeURIComponent(calls.at(-1).path), /source/);
  assert.deepEqual((await r.json()).path, [{ id: "source", name: "root" }]);
});
test("search escapes quotes", async () => {
  const { calls, drive } = mock();
  await manageDrive({}, get("?view=search&q=" + encodeURIComponent("a' or trashed=true")), drive);
  const q = new URLSearchParams(calls.at(-1).path.slice(1)).get("q");
  assert.equal(q, "name contains 'a\\' or trashed=true' and trashed = false");
});
test("trash, restore and copy", async () => {
  const a = mock();
  assert.equal((await manageDrive({}, post({ action: "trash", id: "file" }), a.drive)).status, 200);
  assert.deepEqual(a.calls.at(-1).body, { trashed: true });
  const b = mock({ file: { trashed: true } });
  await manageDrive({}, post({ action: "restore", id: "file" }), b.drive);
  assert.deepEqual(b.calls.at(-1).body, { trashed: false });
  const c = mock();
  await manageDrive({}, post({ action: "copy", id: "file", destination: "dest" }), c.drive);
  assert.match(c.calls.at(-1).path, /^\/file\/copy\?/);
  assert.deepEqual(c.calls.at(-1).body.parents, ["dest"]);
});
test("library roots cannot be trashed or moved", async () => {
  const { calls, drive } = mock();
  const env = { FOLDER_ID: "lib" };
  assert.equal((await manageDrive(env, post({ action: "trash", id: "lib" }), drive)).status, 400);
  assert.equal((await manageDrive(env, post({ action: "move", id: "lib", source: "source", destination: "dest" }), drive)).status, 400);
  assert.equal(writes(calls).length, 0);
});
test("upload chunks only go to Google's upload endpoint", async () => {
  const chunk = (session) =>
    new Request(url + "?upload=chunk&start=0&total=3", {
      method: "POST",
      headers: { "X-Upload-Session": session },
      body: "abc",
    });
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (u, o) => {
    sent.push([String(u), o]);
    return Response.json({ id: "new" });
  };
  try {
    for (const bad of [
      "https://evil.example/upload/drive/v3/files?upload_id=1",
      "https://www.googleapis.com/drive/v3/files?upload_id=1",
      "",
    ])
      assert.equal((await manageDrive({}, chunk(bad), mock().drive)).status, 400);
    assert.equal(sent.length, 0);
    const r = await manageDrive({}, chunk("https://www.googleapis.com/upload/drive/v3/files?upload_id=1"), mock().drive);
    assert.equal((await r.json()).done, true);
    assert.equal(sent[0][1].headers["Content-Range"], "bytes 0-2/3");
  } finally {
    globalThis.fetch = real;
  }
});
test("episode detection and gaps", () => {
  assert.equal(episodeOf("Show S01E07 1080p.mkv"), 7);
  assert.equal(episodeOf("Show - 12 [1080p].mkv"), 12);
  assert.equal(episodeOf("قسمت ۳.mp4"), 3);
  assert.equal(episodeOf("Movie 1080p.mp4"), null);
  const files = [1, 2, 4].map((n) => ({ name: `E0${n}.mkv`, mimeType: "video/x-matroska" }));
  assert.deepEqual(episodeReport(files).missing, [3]);
});
test("batch rename pairs videos with subtitles", () => {
  const files = ["b.mkv", "a.mkv", "a.fa.srt"].map((name) => ({ name, mimeType: "" }));
  const names = renamePlan(files, { mode: "number", template: "Show E{n}", start: 1, pad: 2 }).map((p) => p.name);
  assert.deepEqual(names.sort(), ["Show E01.fa.srt", "Show E01.mkv", "Show E02.mkv"]);
});
test("small helpers", () => {
  assert.equal(formatSize(1536), "1.5 KB");
  assert.equal(formatSize(undefined), "—");
  assert.equal(parseFolderLink("https://drive.google.com/drive/u/0/folders/abc_12?usp=sharing"), "abc_12");
  assert.equal(duplicateIds([{ id: "1", md5Checksum: "x" }, { id: "2", md5Checksum: "x" }, { id: "3" }]).size, 2);
});

const media = (files) => {
  const calls = [];
  const drive = async (e, path, headers) => {
    calls.push({ path, headers });
    const id = path.split("?")[0].slice(1);
    if (path.includes("alt=media"))
      return new Response("abc", {
        status: headers.Range ? 206 : 200,
        headers: headers.Range ? { "Content-Range": "bytes 0-2/9" } : {},
      });
    return Response.json({ id, parents: ["p"], ...files[id] });
  };
  return { calls, drive };
};
test("preview never renders active content on the site's origin", async () => {
  const { drive } = media({
    page: { name: "x.html", mimeType: "text/html" },
    vector: { name: "x.svg", mimeType: "image/svg+xml" },
    sub: { name: "x.fa.srt", mimeType: "text/html" },
    clip: { name: "فیلم (1).mp4", mimeType: "video/mp4" },
    doc: { name: "doc", mimeType: "application/vnd.google-apps.document" },
  });
  const open = (id, extra = "") => manageDrive({}, get(`?view=content&id=${id}${extra}`), drive);
  for (const id of ["page", "vector"]) {
    const r = await open(id);
    assert.equal(r.headers.get("Content-Type"), "application/octet-stream");
    assert.match(r.headers.get("Content-Disposition"), /^attachment/);
  }
  const sub = await open("sub");
  assert.equal(sub.headers.get("Content-Type"), "text/plain; charset=utf-8");
  assert.match(sub.headers.get("Content-Security-Policy"), /sandbox/);
  assert.equal(sub.headers.get("X-Content-Type-Options"), "nosniff");
  const clip = await open("clip");
  assert.match(clip.headers.get("Content-Disposition"), /^inline; filename\*=UTF-8''%D9/);
  assert.match((await open("clip", "&download=1")).headers.get("Content-Disposition"), /^attachment/);
  assert.equal((await open("doc")).status, 400);
});
test("video seeking forwards only well-formed ranges", async () => {
  const { calls, drive } = media({ clip: { name: "a.mp4", mimeType: "video/mp4" } });
  const ask = (Range) =>
    manageDrive({}, new Request(url + "?view=content&id=clip", { headers: { Range } }), drive);
  const r = await ask("bytes=0-2");
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("Content-Range"), "bytes 0-2/9");
  await ask("items=1");
  assert.deepEqual(calls.at(-1).headers, {});
});
test("thumbnails are only fetched from Google's image host", async () => {
  let link = "https://lh3.googleusercontent.com/abc=s220";
  const fetched = [];
  const drive = async () => Response.json({ thumbnailLink: link });
  const asset = async (e, u) => {
    fetched.push(u);
    return new Response("img", { headers: { "Content-Type": "image/jpeg" } });
  };
  const ask = () => manageDrive({}, get("?view=thumb&id=file&size=large"), drive, asset);
  assert.equal((await ask()).status, 200);
  assert.equal(fetched[0], "https://lh3.googleusercontent.com/abc=s1280");
  for (link of ["https://evil.example/a", "http://lh3.googleusercontent.com/a", undefined])
    assert.equal((await ask()).status, 404);
  assert.equal(fetched.length, 1);
});
test("star, new views and renaming a shared item without parents", async () => {
  const a = mock();
  await manageDrive({}, post({ action: "star", id: "file", value: true }), a.drive);
  assert.deepEqual(a.calls.at(-1).body, { starred: true });
  for (const [view, expected] of [["starred", "starred = true"], ["shared", "sharedWithMe = true"], ["large", "'me' in owners"]]) {
    const b = mock();
    assert.equal((await manageDrive({}, get("?view=" + view), b.drive)).status, 200);
    assert.ok(new URLSearchParams(b.calls.at(-1).path.slice(1)).get("q").includes(expected));
  }
  const c = mock({ file: { parents: [], shared: true } });
  assert.equal((await manageDrive({}, post({ action: "rename", id: "file", name: "new.mp4" }), c.drive)).status, 200);
});
test("viewer helpers: preview kind and Persian subtitle encoding", () => {
  assert.equal(previewKind({ name: "a.mkv", mimeType: "video/x-matroska" }), "video");
  assert.equal(previewKind({ name: "a.svg", mimeType: "image/svg+xml" }), "");
  assert.equal(decodeText(new Uint8Array([0xd3, 0xe1, 0xc7, 0xe3])), "سلام");
  assert.equal(decodeText(new TextEncoder().encode("سلام")), "سلام");
});
