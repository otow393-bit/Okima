import React, { useState, useEffect, useRef } from "react";
import "./drive-manager.css";
type Item = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  parents?: string[];
};
type Listing = { folder: Item; files: Item[]; nextPageToken?: string };
const isFolder = (f: Item) =>
  f.mimeType === "application/vnd.google-apps.folder";
async function request(parent: string, page = "", body?: object) {
  const r = await fetch(
    "/api/admin/drive-manager?" + new URLSearchParams({ parent, page }),
    {
      credentials: "same-origin",
      signal: AbortSignal.timeout(30000),
      ...(body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, confirm: true }),
          }
        : {}),
    },
  );
  const data = await r.json();
  if (data.error === "admin_session")
    window.dispatchEvent(new Event("admin-expired"));
  if (!r.ok) throw Error(data.error || "دسترسی به درایو ممکن نیست");
  return data;
}
async function all(parent: string): Promise<Listing> {
  let a: Listing = await request(parent),
    next = a.nextPageToken;
  while (next) {
    const b: Listing = await request(parent, next);
    a.files.push(...b.files);
    next = b.nextPageToken;
  }
  return a;
}
export default function DriveManager() {
  const [src, S] = useState<Listing | null>(null),
    [dst, D] = useState<Listing | null>(null),
    [filter, F] = useState(""),
    [selected, C] = useState<string[]>([]),
    [busy, B] = useState(false),
    [msg, M] = useState(""),
    [progress, P] = useState([0, 0]),
    [errors, E] = useState<string[]>([]),
    [jump, J] = useState("");
  const lock = useRef(false);
  async function open(id: string, dest = false) {
    if (lock.current) return;
    lock.current = true;
    B(true);
    M("");
    try {
      const a = await all(id);
      if (dest) D(a);
      else {
        S(a);
        if (!dst) D(a);
        C([]);
        F("");
      }
    } catch (e) {
      M(String(e));
    } finally {
      lock.current = false;
      B(false);
    }
  }
  useEffect(() => {
    void (async () => {
      lock.current = true;
      B(true);
      try {
        const a = await all("root");
        S(a);
        D(a);
      } catch (e) {
        M(String(e));
      } finally {
        lock.current = false;
        B(false);
      }
    })();
  }, []);
  const visible = (src?.files || []).filter((f) =>
    f.name.toLowerCase().includes(filter.toLowerCase()),
  );
  const chosen = (src?.files || []).filter((f) => selected.includes(f.id));
  async function move(flat = false) {
    if (!src || !dst || lock.current || !chosen.length) return;
    lock.current = true;
    B(true);
    E([]);
    M("");
    P([0, 0]);
    try {
      let jobs: { f: Item; source: string }[] = [];
      if (flat) {
        for (const f of chosen) {
          if (isFolder(f)) {
            const a = await all(f.id);
            jobs.push(
              ...a.files
                .filter((x) => !isFolder(x))
                .map((x) => ({ f: x, source: a.folder.id })),
            );
          } else jobs.push({ f, source: src.folder.id });
        }
      } else jobs = chosen.map((f) => ({ f, source: src.folder.id }));
      jobs = jobs.filter((j) => j.source !== dst.folder.id);
      if (!jobs.length) {
        M("فایلی برای انتقال وجود ندارد");
        return;
      }
      if (
        !window.confirm(
          `انتقال ${jobs.length} مورد به «${dst.folder.name}»؟${flat ? " فقط فایل‌های مستقیم پوشه‌ها؛ زیرپوشه‌ها باقی می‌مانند." : ""}`,
        )
      )
        return;
      let done = 0,
        fail: string[] = [];
      P([0, jobs.length]);
      for (const j of jobs) {
        try {
          await request("", "", {
            action: "move",
            id: j.f.id,
            source: j.source,
            destination: dst.folder.id,
          });
        } catch (e) {
          fail.push(j.f.name + " — " + String(e));
        }
        P([++done, jobs.length]);
        E([...fail]);
      }
      M(
        `${done - fail.length} موفق، ${fail.length} ناموفق. پس از انتقال کتابخانه را همگام‌سازی کنید.`,
      );
      S(await all(src.folder.id));
      D(await all(dst.folder.id));
      C([]);
    } catch (e) {
      M(String(e));
    } finally {
      lock.current = false;
      B(false);
    }
  }
  async function change(action: string, f?: Item) {
    if (lock.current || !dst) return;
    const name = window.prompt(
      action === "mkdir" ? "نام پوشه جدید" : "نام جدید",
      f?.name || "",
    );
    if (!name?.trim()) return;
    lock.current = true;
    B(true);
    try {
      await request("", "", { action, name, id: f?.id, parent: dst.folder.id });
      if (src) S(await all(src.folder.id));
      D(await all(dst.folder.id));
      M("انجام شد");
    } catch (e) {
      M(String(e));
    } finally {
      lock.current = false;
      B(false);
    }
  }
  return (
    <section className="dm admin-panel" dir="rtl">
      <header>
        <div>
          <small>OKIMA / DRIVE OPERATIONS</small>
          <h2>مدیریت فایل‌های گوگل درایو</h2>
          <p>انتقال مستقیم، بدون دانلود و آپلود مجدد</p>
        </div>
        <button disabled={busy} onClick={() => open(src?.folder.id || "root")}>
          بازخوانی
        </button>
      </header>
      <div className="dm-jump">
        <input
          value={jump}
          onChange={(e) => J(e.target.value)}
          placeholder="شناسه یا لینک پوشه گوگل درایو"
        />
        <button
          disabled={busy || !jump}
          onClick={() =>
            open(jump.match(/folders\/([\w-]+)/)?.[1] || jump.trim())
          }
        >
          مبدأ
        </button>
        <button
          disabled={busy || !jump}
          onClick={() =>
            open(jump.match(/folders\/([\w-]+)/)?.[1] || jump.trim(), true)
          }
        >
          مقصد
        </button>
      </div>
      <div className="dm-grid">
        <div className="dm-pane">
          <h3>مبدأ · {src?.folder.name || "…"}</h3>
          <button
            disabled={busy}
            onClick={() => open(src?.folder.parents?.[0] || "root")}
          >
            ↑ پوشه بالاتر
          </button>
          <input
            placeholder="فیلتر نام فایل…"
            value={filter}
            onChange={(e) => F(e.target.value)}
          />
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={
                visible.length > 0 &&
                visible.every((f) => selected.includes(f.id))
              }
              onChange={(e) =>
                C(
                  e.target.checked
                    ? [...new Set([...selected, ...visible.map((f) => f.id)])]
                    : selected.filter(
                        (id) => !visible.some((f) => f.id === id),
                      ),
                )
              }
            />{" "}
            انتخاب همه نتایج ({visible.length})
          </label>
          <div className="dm-list">
            {visible.map((f) => (
              <div className="dm-row" key={f.id}>
                <input
                  aria-label={f.name}
                  type="checkbox"
                  disabled={busy}
                  checked={selected.includes(f.id)}
                  onChange={(e) =>
                    C(
                      e.target.checked
                        ? [...selected, f.id]
                        : selected.filter((x) => x !== f.id),
                    )
                  }
                />
                <button
                  disabled={busy || !isFolder(f)}
                  onClick={() => open(f.id)}
                  title={f.name}
                >
                  {isFolder(f) ? "📁" : "▤"} {f.name}
                </button>
                <button disabled={busy} onClick={() => change("rename", f)}>
                  ✎
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="dm-pane">
          <h3>مقصد · {dst?.folder.name || "…"}</h3>
          <div className="dm-actions">
            <button
              disabled={busy}
              onClick={() => open(dst?.folder.parents?.[0] || "root", true)}
            >
              ↑ پوشه بالاتر
            </button>
            <button disabled={busy || !dst} onClick={() => change("mkdir")}>
              + پوشه جدید
            </button>
          </div>
          <div className="dm-list">
            {dst?.files.filter(isFolder).map((f) => (
              <button
                key={f.id}
                disabled={busy}
                onClick={() => open(f.id, true)}
              >
                📁 {f.name}
              </button>
            ))}
          </div>
        </div>
      </div>
      <footer>
        <strong>{selected.length} مورد انتخاب شده</strong>
        <button
          className="primary"
          disabled={
            busy || !chosen.length || !dst || src?.folder.id === dst.folder.id
          }
          onClick={() => move()}
        >
          انتقال به مقصد
        </button>
        <button
          disabled={busy || !chosen.length || !dst}
          onClick={() => move(true)}
        >
          انتقال محتویات (Flatten)
        </button>
      </footer>
      {busy && <p role="status">در حال پردازش…</p>}
      {progress[1] > 0 && (
        <>
          <progress max={progress[1]} value={progress[0]} />
          <small>
            {progress[0]} / {progress[1]}
          </small>
        </>
      )}
      {msg && <p role="status">{msg}</p>}
      {errors.length > 0 && (
        <details open>
          <summary>خطاهای انتقال ({errors.length})</summary>
          {errors.map((e, i) => (
            <p key={i} dir="auto">
              {e}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}
