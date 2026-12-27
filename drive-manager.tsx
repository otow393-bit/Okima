import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  compareNames,
  duplicateIds,
  episodeOf,
  episodeReport,
  formatSize,
  decodeText,
  formatDuration,
  kindOf,
  parseFolderLink,
  previewKind,
  renamePlan,
} from "./drive-tools.mjs";
import "./drive-manager.css";

type Item = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  parents?: string[];
  modifiedTime?: string;
  md5Checksum?: string;
  webViewLink?: string;
  inLibrary?: boolean;
  libraryRoot?: boolean;
  starred?: boolean;
  hasThumbnail?: boolean;
  shortcutDetails?: { targetId: string; targetMimeType: string };
  capabilities?: Record<string, boolean>;
};
type Crumb = { id: string; name: string };
type View = "folder" | "search" | "recent" | "starred" | "shared" | "large" | "trash";
type Nav = { view: View; id: string; q: string };
type Listing = {
  folder?: Item;
  path: Crumb[];
  files: Item[];
  next?: string;
  loading: boolean;
  error: string;
};
type Info = {
  roots: Crumb[];
  quota?: { limit?: string; usage?: string; usageInDriveTrash?: string };
  user?: { emailAddress?: string; displayName?: string };
};
type Job = {
  label: string;
  run: (progress: (f: number) => void) => Promise<unknown>;
  undo?: Job;
  size?: number;
};
type Task = {
  title: string;
  total: number;
  done: number;
  part: number;
  current: string;
  running: boolean;
  cancelled: boolean;
  speed: number;
  left: number;
  failed: { job: Job; message: string }[];
};
type Dialog =
  | { type: "picker"; mode: "move" | "copy" | "flat"; items: Item[] }
  | { type: "name"; title: string; initial: string; action: string; submit: (v: string) => void }
  | { type: "confirm"; title: string; text: string; action: string; danger?: boolean; submit: () => void }
  | { type: "bulk"; items: Item[] }
  | { type: "details"; item: Item }
  | { type: "preview"; item: Item };
type Toast = { text: string; bad?: boolean; undo?: () => void };

const API = "/api/admin/drive-manager";
const MAX_ITEMS = 5000;
const VIEWS: [View, string, string][] = [
  ["folder", "drive", "درایو من"],
  ["recent", "clock", "اخیر"],
  ["starred", "star", "ستاره‌دار"],
  ["shared", "people", "اشتراکی"],
  ["large", "chart", "حجیم‌ترین"],
  ["trash", "trash", "سطل زباله"],
];
// These views keep the order Google returns unless another sort is picked.
const SERVER_ORDER: View[] = ["recent", "shared", "large", "trash"];
const fa = (n: number) => n.toLocaleString("fa-IR");
const thumbUrl = (f: Item, large = false) =>
  `${API}?view=thumb&id=${f.id}&v=${encodeURIComponent(f.modifiedTime || "")}${large ? "&size=large" : ""}`;
const contentUrl = (f: Item, download = false) =>
  `${API}?view=content&id=${f.id}${download ? "&download=1" : ""}`;
const canDownload = (f: Item) =>
  !f.mimeType.startsWith("application/vnd.google-apps.") && f.capabilities?.canDownload !== false;
function readLocation(): Nav | null {
  const p = new URLSearchParams(location.search);
  const view = p.get("view") as View | null;
  if (view === "search" && p.get("q")) return { view, id: "root", q: p.get("q")! };
  if (view && VIEWS.some(([v]) => v === view && v !== "folder")) return { view, id: "root", q: "" };
  const id = p.get("folder");
  return id ? { view: "folder", id, q: "" } : null;
}
const EMPTY: Listing = { path: [], files: [], loading: true, error: "" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorText = (e: unknown) =>
  e instanceof Error
    ? e.name === "TimeoutError"
      ? "پاسخی نرسید؛ پیش از تکرار، پوشه را بازخوانی کنید."
      : e.message
    : String(e);

async function send(url: string, init: RequestInit = {}, timeout = 30000): Promise<any> {
  const read = !init.method || init.method === "GET";
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch(url, {
        credentials: "same-origin",
        ...init,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (read && attempt < 2) {
        await wait(800 * (attempt + 1));
        continue;
      }
      throw e instanceof TypeError ? Error("اتصال برقرار نشد؛ اینترنت را بررسی کنید.") : e;
    }
    const data = await r.json().catch(() => ({}));
    if (data.error === "admin_session")
      window.dispatchEvent(new Event("admin-expired"));
    if (r.ok) return data;
    // Only rate limits are safe to repeat: Google rejected the request.
    if (read && r.status >= 502 && attempt < 2) {
      await wait(800 * (attempt + 1));
      continue;
    }
    if (r.status === 429 && attempt < 3) {
      await wait(1500 * 2 ** attempt);
      continue;
    }
    throw Error(
      data.error === "admin_session"
        ? "نشست مدیریت منقضی شده است."
        : data.error || "دسترسی به درایو ممکن نیست",
    );
  }
}
const get = (params: Record<string, string>) =>
  send(API + "?" + new URLSearchParams(params));
const post = (body: object) =>
  send(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, confirm: true }),
  });
async function listFolder(id: string) {
  const first = await get({ view: "folder", parent: id });
  let next: string | undefined = first.nextPageToken;
  while (next && first.files.length < MAX_ITEMS) {
    const more = await get({ view: "folder", parent: id, page: next });
    first.files.push(...more.files);
    next = more.nextPageToken;
  }
  return first as { folder: Item; path: Crumb[]; files: Item[] };
}

const ICONS: Record<string, string> = {
  folder: "M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  video: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm6 4v6l5-3z",
  subtitle: "M3 6h18v12H3zM7 14h4m2 0h4M7 11h2m2 0h6",
  image: "M4 4h16v16H4zM4 17l5-5 4 4 3-3 4 4M15.5 8.5h.01",
  audio: "M9 18V6l11-2v12M9 18a3 2 0 1 1-6 0 3 2 0 0 1 6 0zm11-2a3 2 0 1 1-6 0 3 2 0 0 1 6 0z",
  archive: "M5 3h14v18H5zM11 3v3h2v3h-2v3h2v3h-2",
  file: "M6 3h8l5 5v13H6zM14 3v5h5",
  drive: "M8 4h8l6 10-4 7H6l-4-7zM8 4l6 10h8M16 4l-6 10-4 7M2 14h12",
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm5-2 5 5",
  upload: "M12 16V4m0 0-5 5m5-5 5 5M4 20h16",
  plus: "M12 5v14M5 12h14",
  refresh: "M20 11a8 8 0 1 0-2 6m2 2v-6h-6",
  sync: "M4 8h13l-3-3m6 11H7l3 3",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  more: "M12 5h.01M12 12h.01M12 19h.01",
  move: "M3 6h6l2 2h10v11H3zM8 14h8m-3-3 3 3-3 3",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  restore: "M4 4v6h6M5 10a8 8 0 1 1-1 5",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  info: "M12 11v6M12 7h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
  close: "M6 6l12 12M18 6 6 18",
  flat: "M4 4h7v5H4zM7 9v8h6M10 13h3M15 11h5v4h-5zM15 16h5v4h-5z",
  star: "M12 3l2.7 5.6 6.1.8-4.5 4.2 1.2 6L12 16.7 6.5 19.600l1.2-6-4.5-4.2 6.1-.8z",
  people: "M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c.6-4 3-6 6.500-6s5.900 2 6.500 6M16 5a3 3 0 0 1 0 6M18 14c2 .8 3.200 2.800 3.500 5",
  chart: "M5 20V10M12 20V4M19 20v-7",
  download: "M12 4v12m0 0-5-5m5 5 5-5M4 20h16",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.500 7-10 7-10-7-10-7zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  back: "M9 6l6 6-6 6",
  prev: "M9 6l6 6-6 6",
  next: "M15 6l-6 6 6 6",
  check: "M5 12.500l4.500 4.500L19 7",
  select: "M4 5h16v14H4zM8 12l3 3 5-6",
  sort: "M7 4v16m0 0-3-3m3 3 3-3M17 20V4m0 0-3 3m3-3 3 3",
  shortcut: "M14 5l6 6-6 6M20 11h-9a6 6 0 0 0-6 6v2",
};
function Icon({ name }: { name: string }) {
  return (
    <svg className="dm-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name] || ICONS.file} />
    </svg>
  );
}
// Thumbnail with the type icon underneath, so a failed image never leaves a hole.
function Thumb({ item }: { item: Item }) {
  const [broken, setBroken] = useState(false);
  const type = kindOf(item);
  return (
    <span className={"dm-type dm-type-" + type}>
      <Icon name={item.shortcutDetails ? "shortcut" : type} />
      {item.hasThumbnail && !broken && (
        <img src={thumbUrl(item)} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
      )}
      {item.starred && <i className="dm-star-mark"><Icon name="star" /></i>}
    </span>
  );
}

function TextPreview({ item }: { item: Item }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const stop = new AbortController();
    setText(null);
    setError("");
    fetch(contentUrl(item), {
      credentials: "same-origin",
      signal: stop.signal,
      headers: { Range: "bytes=0-262143" },
    })
      .then(async (r) => {
        if (!r.ok) throw Error("خواندن فایل ممکن نشد.");
        setText(decodeText(new Uint8Array(await r.arrayBuffer())) as string);
      })
      .catch((e) => stop.signal.aborted || setError(errorText(e)));
    return () => stop.abort();
  }, [item.id]);
  if (error) return <p className="dm-error">{error}</p>;
  if (text === null) return <div className="dm-spinner" />;
  return <pre className="dm-text" dir="auto">{text}</pre>;
}

function Preview({ item, items, onShow, onClose, onInfo }: {
  item: Item;
  items: Item[];
  onShow: (item: Item) => void;
  onClose: () => void;
  onInfo: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const kind = previewKind(item) as string;
  const index = items.findIndex((f) => f.id === item.id);
  const step = (by: number) => items[index + by] && onShow(items[index + by]);
  useEffect(() => setFailed(false), [item.id]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "VIDEO") return;
      if (e.key === "ArrowLeft") step(1);
      if (e.key === "ArrowRight") step(-1);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  return (
    <Modal title={item.name} wide onClose={onClose}>
      <div className="dm-stage" key={item.id}>
        {failed ? (
          <div className="dm-empty">
            <Icon name={kindOf(item)} />
            <strong>مرورگر نمی‌تواند این فرمت را نمایش دهد</strong>
            <span className="dm-muted">آن را دانلود کنید یا در گوگل درایو باز کنید (مثلاً بیشتر فایل‌های MKV).</span>
          </div>
        ) : kind === "video" ? (
          <video src={contentUrl(item)} poster={item.hasThumbnail ? thumbUrl(item, true) : undefined} controls playsInline preload="metadata" onError={() => setFailed(true)} />
        ) : kind === "audio" ? (
          <audio src={contentUrl(item)} controls preload="metadata" onError={() => setFailed(true)} />
        ) : kind === "image" ? (
          <img src={contentUrl(item)} alt={item.name} onError={() => setFailed(true)} />
        ) : (
          <TextPreview item={item} />
        )}
      </div>
      <div className="dm-pager">
        <button className="dm-square" aria-label="قبلی" disabled={index <= 0} onClick={() => step(-1)}><Icon name="prev" /></button>
        <span className="dm-muted">
          {index >= 0 ? `${fa(index + 1)} از ${fa(items.length)}` : ""} · <bdi dir="ltr">{formatSize(item.size)}</bdi>
        </span>
        <button className="dm-square" aria-label="بعدی" disabled={index < 0 || index >= items.length - 1} onClick={() => step(1)}><Icon name="next" /></button>
      </div>
      <div className="dm-modal-actions">
        <button onClick={onInfo}><Icon name="info" />جزئیات</button>
        {item.webViewLink && (
          <a className="dm-button" href={item.webViewLink} target="_blank" rel="noreferrer"><Icon name="external" />گوگل</a>
        )}
        {canDownload(item) && (
          <a className="dm-button dm-primary" href={contentUrl(item, true)} download={item.name}><Icon name="download" />دانلود</a>
        )}
      </div>
    </Modal>
  );
}

const date = (v?: string) =>
  v
    ? new Date(v).toLocaleDateString("fa-IR", { year: "numeric", month: "short", day: "numeric" })
    : "—";
const KIND_LABEL: Record<string, string> = {
  folder: "پوشه",
  video: "ویدئو",
  subtitle: "زیرنویس",
  image: "تصویر",
  audio: "صدا",
  archive: "فشرده",
  file: "فایل",
};

function Modal({ title, wide, onClose, children }: {
  title: string;
  wide?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    const scroll = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = scroll;
      before?.focus?.();
    };
  }, []);
  return createPortal(
    <div
      className="dm dm-overlay"
      dir="rtl"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Keep the page shortcut from also clearing the selection.
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className={"dm-modal" + (wide ? " dm-wide" : "")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={box}
      >
        <div className="dm-modal-head">
          <h3 dir="auto">{title}</h3>
          <button className="dm-ghost dm-square" aria-label="بستن" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function NameForm({ initial, action, submit, onClose }: {
  initial: string;
  action: string;
  submit: (v: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) submit(value.trim());
      }}
    >
      <input
        autoFocus
        dir="auto"
        maxLength={200}
        aria-label="نام"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => {
          const dot = initial.lastIndexOf(".");
          e.target.setSelectionRange(0, dot > 0 ? dot : initial.length);
        }}
      />
      <div className="dm-modal-actions">
        <button type="button" onClick={onClose}>انصراف</button>
        <button className="dm-primary" disabled={!value.trim() || value.trim() === initial}>
          {action}
        </button>
      </div>
    </form>
  );
}

function FolderPicker({ mode, items, start, roots, onPick, onClose }: {
  mode: "move" | "copy" | "flat";
  items: Item[];
  start: string;
  roots: Crumb[];
  onPick: (folder: Item) => void;
  onClose: () => void;
}) {
  const [id, setId] = useState(start);
  const [data, setData] = useState<Awaited<ReturnType<typeof listFolder>> | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    setData(null);
    setError("");
    listFolder(id).then(
      (d) => live && setData(d),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [id, version]);
  const moving = new Set(items.map((i) => i.id));
  const folders = data?.files.filter((f) => kindOf(f) === "folder") || [];
  const writable = data && data.folder.capabilities?.canAddChildren !== false;
  const sameAsSource = mode === "move" && data && items.every((i) => i.parents?.includes(data.folder.id));
  async function create() {
    if (!creating.trim() || !data) return;
    try {
      const made = await post({ action: "mkdir", name: creating.trim(), parent: data.folder.id });
      setCreating("");
      setId(made.id);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    }
  }
  return (
    <Modal
      title={mode === "copy" ? "کپی به…" : mode === "flat" ? "انتقال محتویات به…" : "انتقال به…"}
      onClose={onClose}
    >
      <div className="dm-chips">
        <button onClick={() => setId("root")}>درایو من</button>
        {roots.map((r) => (
          <button key={r.id} onClick={() => setId(r.id)}>{r.name}</button>
        ))}
      </div>
      <div className="dm-crumbs">
        {data?.path.map((c, i) => (
          <React.Fragment key={c.id}>
            {i > 0 && <span>‹</span>}
            <button onClick={() => setId(c.id)}>{c.name}</button>
          </React.Fragment>
        ))}
      </div>
      <div className="dm-picker">
        {!data && !error && <div className="dm-spinner" />}
        {folders.map((f) => (
          <button key={f.id} disabled={moving.has(f.id)} onClick={() => setId(f.id)}>
            <Icon name="folder" />
            <span dir="auto">{f.name}</span>
          </button>
        ))}
        {data && !folders.length && <p className="dm-muted">زیرپوشه‌ای وجود ندارد.</p>}
      </div>
      {error && <p className="dm-error">{error}</p>}
      {mode === "flat" && (
        <p className="dm-muted">فقط فایل‌های مستقیم پوشه‌ها منتقل می‌شوند؛ زیرپوشه‌ها باقی می‌مانند.</p>
      )}
      <div className="dm-inline">
        <input
          placeholder="نام پوشهٔ جدید در اینجا"
          value={creating}
          onChange={(e) => setCreating(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void create()}
        />
        <button disabled={!creating.trim() || !writable} onClick={() => void create()}>
          ساخت
        </button>
      </div>
      <div className="dm-modal-actions">
        <button onClick={onClose}>انصراف</button>
        <button
          className="dm-primary"
          disabled={!writable || !!sameAsSource}
          onClick={() => data && onPick(data.folder)}
        >
          {mode === "copy" ? "کپی" : "انتقال"} {items.length.toLocaleString("fa-IR")} مورد به اینجا
        </button>
      </div>
    </Modal>
  );
}

function BulkRename({ items, onApply, onClose }: {
  items: Item[];
  onApply: (plan: { file: Item; name: string }[]) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState("number");
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [template, setTemplate] = useState("Title - E{ep}");
  const [start, setStart] = useState(1);
  const [pad, setPad] = useState(2);
  const plan = renamePlan(items, { mode, find, replace, prefix, suffix, template, start, pad }) as {
    file: Item;
    name: string;
  }[];
  const changes = plan.filter((p) => p.name && p.name !== p.file.name);
  const counts = new Map<string, number>();
  plan.forEach((p) => counts.set(p.name, (counts.get(p.name) || 0) + 1));
  const clash = plan.some((p) => !p.name || p.name.length > 200 || (counts.get(p.name) || 0) > 1);
  return (
    <Modal title="تغییر نام گروهی" wide onClose={onClose}>
      <div className="dm-chips">
        {[
          ["number", "شماره‌گذاری قسمت"],
          ["replace", "جست‌وجو و جایگزینی"],
          ["affix", "پیشوند و پسوند"],
        ].map(([k, label]) => (
          <button key={k} aria-pressed={mode === k} onClick={() => setMode(k)}>{label}</button>
        ))}
      </div>
      {mode === "number" && (
        <>
          <div className="dm-fields">
            <label className="dm-grow">الگو<input dir="auto" value={template} onChange={(e) => setTemplate(e.target.value)} /></label>
            <label>شروع<input type="number" min={0} value={start} onChange={(e) => setStart(+e.target.value)} /></label>
            <label>تعداد رقم<input type="number" min={1} max={4} value={pad} onChange={(e) => setPad(Math.min(4, Math.max(1, +e.target.value)))} /></label>
          </div>
          <p className="dm-muted">
            <code>{"{ep}"}</code> شمارهٔ قسمتِ تشخیص‌داده‌شده و <code>{"{n}"}</code> شمارنده است. پسوند فایل حفظ می‌شود.
          </p>
        </>
      )}
      {mode === "replace" && (
        <div className="dm-fields">
          <label className="dm-grow">عبارت فعلی<input dir="auto" value={find} onChange={(e) => setFind(e.target.value)} /></label>
          <label className="dm-grow">جایگزین<input dir="auto" value={replace} onChange={(e) => setReplace(e.target.value)} /></label>
        </div>
      )}
      {mode === "affix" && (
        <div className="dm-fields">
          <label className="dm-grow">پیشوند<input dir="auto" value={prefix} onChange={(e) => setPrefix(e.target.value)} /></label>
          <label className="dm-grow">پسوند (قبل از فرمت)<input dir="auto" value={suffix} onChange={(e) => setSuffix(e.target.value)} /></label>
        </div>
      )}
      <div className="dm-preview">
        {plan.map((p) => (
          <div key={p.file.id} className={(counts.get(p.name) || 0) > 1 ? "dm-bad" : p.name === p.file.name ? "dm-same" : ""}>
            <bdi>{p.file.name}</bdi>
            <span>←</span>
            <bdi>{p.name || "—"}</bdi>
          </div>
        ))}
      </div>
      {clash && <p className="dm-error">نام خالی، طولانی یا تکراری وجود دارد.</p>}
      <div className="dm-modal-actions">
        <button onClick={onClose}>انصراف</button>
        <button className="dm-primary" disabled={clash || !changes.length} onClick={() => onApply(changes)}>
          تغییر نام {changes.length.toLocaleString("fa-IR")} مورد
        </button>
      </div>
    </Modal>
  );
}

export default function DriveManager() {
  const [nav, setNav] = useState<Nav>(() => {
    const linked = readLocation();
    if (linked) return linked;
    let id = "root";
    try {
      id = sessionStorage.getItem("okima-drive-folder") || "root";
    } catch {}
    return { view: "folder", id, q: "" };
  });
  const [list, setList] = useState<Listing>(EMPTY);
  const [info, setInfo] = useState<Info>({ roots: [] });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [sort, setSort] = useState("name");
  const [reverse, setReverse] = useState(false);
  const [layout, setLayout] = useState(() => {
    try {
      return localStorage.getItem("okima-drive-layout") === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });
  const [selecting, setSelecting] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: Item } | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [dropping, setDropping] = useState(false);
  const request = useRef(0);
  const running = useRef(false);
  const cancel = useRef(false);
  const anchor = useRef<string>("");
  const dragged = useRef<Item[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const [reload, setReload] = useState(0);
  const queue = useRef<Job[]>([]);
  const state = useRef<Task | null>(null);
  const cache = useRef(new Map<string, Listing>());
  const press = useRef<{ timer?: number; x: number; y: number; fired: boolean; touch: boolean }>({ x: 0, y: 0, fired: false, touch: false });
  const crumbs = useRef<HTMLDivElement>(null);

  const note = (text: string, bad = false, undo?: () => void) => setToast({ text, bad, undo });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 9000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const loadInfo = useCallback(() => {
    get({ view: "info" }).then(setInfo, () => {});
  }, []);
  useEffect(loadInfo, [loadInfo]);

  const load = useCallback(async (target: Nav, quiet = false) => {
    const ticket = ++request.current;
    const current = () => ticket === request.current;
    const key = `${target.view}:${target.id}:${target.q}`;
    // Going back to a folder shows it at once, then refreshes it quietly.
    const cached = cache.current.get(key);
    setList((old) =>
      quiet ? { ...old, loading: true, error: "" } : cached ? { ...cached, loading: true } : { ...EMPTY },
    );
    try {
      const params: Record<string, string> = { view: target.view };
      if (target.view === "folder") params.parent = target.id;
      if (target.view === "search") params.q = target.q;
      const first = await get(params);
      if (!current()) return;
      let files: Item[] = first.files;
      let next: string | undefined = first.nextPageToken;
      const show = (loading: boolean) =>
        setList({ folder: first.folder, path: first.path || [], files, next, loading, error: "" });
      // Folders load completely so that filters, sorting and reports are accurate.
      while (target.view === "folder" && next && files.length < MAX_ITEMS) {
        show(true);
        const more = await get({ ...params, page: next });
        if (!current()) return;
        files = [...files, ...more.files];
        next = more.nextPageToken;
      }
      show(false);
      cache.current.set(key, { folder: first.folder, path: first.path || [], files, next, loading: false, error: "" });
      if (target.view === "folder") {
        try {
          sessionStorage.setItem("okima-drive-folder", target.id);
        } catch {}
      }
    } catch (e) {
      if (!current()) return;
      // A remembered folder may have been removed since the last visit.
      if (target.view === "folder" && target.id !== "root") {
        try {
          if (sessionStorage.getItem("okima-drive-folder") === target.id) {
            sessionStorage.removeItem("okima-drive-folder");
            setNav({ view: "folder", id: "root", q: "" });
            return;
          }
        } catch {}
      }
      setList({ ...EMPTY, loading: false, error: errorText(e) });
    }
  }, []);
  useEffect(() => {
    setSelected(new Set());
    setSelecting(false);
    setMenu(null);
    void load(nav);
  }, [nav, load]);
  // The address always names the open place, so reload and back stay correct.
  useEffect(() => {
    const url = new URL(location.href);
    ["view", "folder", "q"].forEach((k) => url.searchParams.delete(k));
    if (nav.view === "folder") url.searchParams.set("folder", nav.id);
    else url.searchParams.set("view", nav.view);
    if (nav.q) url.searchParams.set("q", nav.q);
    history.replaceState(history.state, "", url);
  }, [nav]);
  // The phone's back button moves between folders instead of leaving the panel.
  useEffect(() => {
    const back = () => {
      setDialog(null);
      setQuery("");
      setKind("all");
      setNav(readLocation() || { view: "folder", id: "root", q: "" });
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  useEffect(() => {
    // Keep the current folder of a long path in view.
    const el = crumbs.current;
    el?.lastElementChild?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [list.path]);

  const go = (view: View, id = "root", q = "") => {
    setQuery("");
    setKind("all");
    setReverse(false);
    const url = new URL(location.href);
    ["view", "folder", "q"].forEach((k) => url.searchParams.delete(k));
    if (view === "folder") url.searchParams.set("folder", id);
    else url.searchParams.set("view", view);
    if (q) url.searchParams.set("q", q);
    history.pushState(null, "", url);
    setNav({ view, id, q });
  };
  const open = (id: string) => go("folder", id);

  async function loadMore() {
    if (!list.next || list.loading) return;
    const ticket = request.current;
    setList((l) => ({ ...l, loading: true }));
    try {
      const params: Record<string, string> = { view: nav.view, page: list.next };
      if (nav.view === "folder") params.parent = nav.id;
      if (nav.view === "search") params.q = nav.q;
      const more = await get(params);
      if (ticket !== request.current) return;
      setList((l) => ({ ...l, files: [...l.files, ...more.files], next: more.nextPageToken, loading: false }));
    } catch (e) {
      setList((l) => ({ ...l, loading: false }));
      note(errorText(e), true);
    }
  }

  const duplicates = useMemo(() => duplicateIds(list.files) as Set<string>, [list.files]);
  const report = useMemo(
    () => (nav.view === "folder" && !list.loading ? episodeReport(list.files) : null),
    [list.files, list.loading, nav.view],
  );
  const visible = useMemo(() => {
    const term = nav.view === "search" ? "" : query.trim().toLowerCase();
    const files = list.files.filter(
      (f) =>
        (!term || f.name.toLowerCase().includes(term)) &&
        (kind === "all" || (kind === "duplicate" ? duplicates.has(f.id) : kindOf(f) === kind)),
    );
    if (sort === "name" && SERVER_ORDER.includes(nav.view)) return reverse ? files.reverse() : files;
    const direction = reverse ? -1 : 1;
    const by = (a: Item, b: Item) => {
      if (sort === "size") return Number(b.size || 0) - Number(a.size || 0);
      if (sort === "date") return (b.modifiedTime || "").localeCompare(a.modifiedTime || "");
      if (sort === "duplicate") return (a.md5Checksum || "").localeCompare(b.md5Checksum || "");
      return compareNames(a.name, b.name);
    };
    return files.sort((a, b) => {
      const folders = +(kindOf(b) === "folder") - +(kindOf(a) === "folder");
      return folders || by(a, b) * direction;
    });
  }, [list.files, query, kind, sort, reverse, duplicates, nav.view]);

  // Actions only ever apply to what is both selected and visible.
  const chosen = visible.filter((f) => selected.has(f.id));
  const chosenSize = chosen.reduce((n, f) => n + Number(f.size || 0), 0);
  const busy = !!task?.running;
  const inTrash = nav.view === "trash";
  const folderId = nav.view === "folder" ? list.folder?.id : undefined;
  const canAdd = !!folderId && list.folder?.capabilities?.canAddChildren !== false;

  async function run(title: string, jobs: Job[], concurrency = 3) {
    if (!jobs.length) return note("موردی برای انجام وجود ندارد.", true);
    if (running.current) {
      // More uploads can be queued while uploading.
      if (title !== "آپلود" || state.current?.title !== title || cancel.current)
        return note("صبر کنید تا عملیات فعلی تمام شود.", true);
      queue.current.push(...jobs);
      state.current.total = queue.current.length;
      return note(`${fa(jobs.length)} فایل به صف آپلود اضافه شد.`);
    }
    running.current = true;
    cancel.current = false;
    setDialog(null);
    setToast(null);
    queue.current = [...jobs];
    const now: Task = {
      title, total: jobs.length, done: 0, part: 0, current: "", running: true, cancelled: false, speed: 0, left: -1, failed: [],
    };
    state.current = now;
    const paint = () => setTask({ ...now, failed: [...now.failed] });
    paint();
    let index = 0;
    let finished = 0;
    const undo: Job[] = [];
    const started = Date.now();
    const worker = async () => {
      while (index < queue.current.length && !cancel.current) {
        const job = queue.current[index++];
        now.current = job.label;
        now.part = 0;
        paint();
        try {
          await job.run((f) => {
            now.part = f;
            const sent = finished + (job.size || 0) * f;
            const seconds = (Date.now() - started) / 1000;
            if (job.size && seconds > 1) {
              now.speed = sent / seconds;
              const total = queue.current.reduce((n, j) => n + (j.size || 0), 0);
              now.left = now.speed ? (total - sent) / now.speed : -1;
            }
            paint();
          });
          if (job.undo) undo.push(job.undo);
        } catch (e) {
          if (!cancel.current) now.failed.push({ job, message: errorText(e) });
        }
        finished += job.size || 0;
        now.done++;
        now.part = 0;
        paint();
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    now.running = false;
    now.cancelled = cancel.current;
    running.current = false;
    cache.current.clear();
    setSelected(new Set());
    setSelecting(false);
    const ok = now.done - now.failed.length;
    note(
      `${title}: ${fa(ok)} موفق` + (now.failed.length ? `، ${fa(now.failed.length)} ناموفق` : ""),
      !!now.failed.length,
      undo.length ? () => void run("بازگردانی", undo) : undefined,
    );
    // A clean finish needs no panel; keep it only when there is something to read.
    if (now.failed.length || now.cancelled) paint();
    else setTask(null);
    setReload((n) => n + 1);
    loadInfo();
  }
  // Reload whatever folder is open when a batch ends, even if the user moved on.
  const navRef = useRef(nav);
  navRef.current = nav;
  useEffect(() => {
    if (reload) void load(navRef.current, true);
  }, [reload, load]);

  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const sourceOf = (f: Item) => (nav.view === "folder" && list.folder ? list.folder.id : f.parents?.[0] || "");
  const transfer = (mode: "move" | "copy" | "flat", items: Item[], dest: Item) => {
    if (mode === "copy") {
      const files = items.filter((f) => kindOf(f) !== "folder");
      if (files.length < items.length) note("پوشه‌ها کپی نمی‌شوند؛ فقط فایل‌ها کپی شدند.");
      return void run(`کپی به «${dest.name}»`, files.map((f) => ({
        label: f.name,
        run: () => post({ action: "copy", id: f.id, destination: dest.id }),
      })));
    }
    const moveJob = (f: Item, source: string): Job => {
      const move = (from: string, to: string) => () =>
        post({ action: "move", id: f.id, source: from, destination: to });
      return {
        label: f.name,
        run: move(source, dest.id),
        undo: source ? { label: f.name, run: move(dest.id, source) } : undefined,
      };
    };
    if (mode === "move")
      return void run(
        `انتقال به «${dest.name}»`,
        items.filter((f) => !f.parents?.includes(dest.id)).map((f) => moveJob(f, sourceOf(f))),
      );
    void (async () => {
      setDialog(null);
      note("در حال خواندن محتوای پوشه‌ها…");
      try {
        const jobs: Job[] = [];
        for (const item of items) {
          if (kindOf(item) !== "folder") {
            if (!item.parents?.includes(dest.id)) jobs.push(moveJob(item, sourceOf(item)));
            continue;
          }
          const content = await listFolder(item.id);
          if (content.folder.id === dest.id) continue;
          content.files
            .filter((f) => kindOf(f) !== "folder")
            .forEach((f) => jobs.push(moveJob(f, content.folder.id)));
        }
        await run(`انتقال محتویات به «${dest.name}»`, jobs);
      } catch (e) {
        note(errorText(e), true);
      }
    })();
  };

  const trash = (items: Item[]) =>
    setDialog({
      type: "confirm",
      title: "انتقال به سطل زباله",
      text:
        `${items.length.toLocaleString("fa-IR")} مورد به سطل زبالهٔ گوگل درایو می‌رود و قابل بازیابی است.` +
        (items.some((f) => f.inLibrary) ? " بعضی از این موارد در کتابخانهٔ سایت استفاده می‌شوند." : ""),
      action: "حذف",
      danger: true,
      submit: () =>
        void run("انتقال به سطل زباله", items.map((f) => ({
          label: f.name,
          run: () => post({ action: "trash", id: f.id }),
          undo: { label: f.name, run: () => post({ action: "restore", id: f.id }) },
        }))),
    });
  const restore = (items: Item[]) =>
    void run("بازیابی", items.map((f) => ({
      label: f.name,
      run: () => post({ action: "restore", id: f.id }),
    })));
  const renameJob = (f: Item, name: string): Job => ({
    label: f.name,
    run: () => post({ action: "rename", id: f.id, name }),
    undo: { label: name, run: () => post({ action: "rename", id: f.id, name: f.name }) },
  });
  const star = (items: Item[]) => {
    const value = !items.every((f) => f.starred);
    void run(value ? "ستاره‌دار کردن" : "برداشتن ستاره", items.map((f) => ({
      label: f.name,
      run: () => post({ action: "star", id: f.id, value }),
    })));
  };
  const download = (f: Item) => {
    const a = document.createElement("a");
    a.href = contentUrl(f, true);
    a.download = f.name;
    document.body.append(a);
    a.click();
    a.remove();
  };
  const rename = (f: Item) =>
    setDialog({
      type: "name",
      title: "تغییر نام",
      initial: f.name,
      action: "ذخیره",
      submit: (name) =>
        void run("تغییر نام", [renameJob(f, name)]),
    });
  const newFolder = () =>
    folderId &&
    setDialog({
      type: "name",
      title: "پوشهٔ جدید",
      initial: "",
      action: "ساخت",
      submit: (name) =>
        void run("ساخت پوشه", [{ label: name, run: () => post({ action: "mkdir", name, parent: folderId }) }]),
    });

  function upload(files: File[]) {
    if (!folderId || !canAdd) return note("برای آپلود، یک پوشهٔ قابل‌نوشتن را باز کنید.", true);
    if (files.some((f) => !f.size)) note("فایل‌های خالی نادیده گرفته شدند.", true);
    const names = new Set(list.files.map((f) => f.name));
    const same = files.filter((f) => names.has(f.name));
    if (!same.length) return startUpload(files, folderId);
    const parent = folderId;
    setDialog({
      type: "confirm",
      title: "فایل هم‌نام وجود دارد",
      text: `${fa(same.length)} فایل با همین نام در پوشه هست. اگر ادامه دهید نسخهٔ دوم ساخته می‌شود.`,
      action: "آپلود همه",
      submit: () => {
        setDialog(null);
        startUpload(files, parent);
      },
    });
  }
  function startUpload(files: File[], parent: string) {
    if (!files.some((f) => f.size > 0)) return;
    const jobs: Job[] = files
      .filter((f) => f.size > 0)
      .map((file) => ({
        label: file.name,
        size: file.size,
        run: async (progress) => {
          const { session, chunk } = await post({
            action: "upload-start",
            parent,
            name: file.name,
            size: file.size,
            mimeType: file.type,
          });
          const part = (start: number, end: number) =>
            send(
              `${API}?upload=chunk&start=${start}&total=${file.size}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream", "X-Upload-Session": session },
                body: file.slice(start, end),
              },
              180000,
            );
          let offset = 0;
          let attempts = 0;
          for (;;) {
            if (cancel.current) throw Error("لغو شد");
            try {
              const r = await part(offset, Math.min(offset + chunk, file.size));
              if (r.done) return progress(1);
              if (r.received <= offset) throw Error("آپلود پیشرفت نکرد.");
              offset = r.received;
              attempts = 0;
            } catch (e) {
              if (++attempts > 3) throw e;
              await wait(1500 * attempts);
              // Ask where to resume from (an empty body uploads nothing).
              const status = await part(0, 0).catch(() => null);
              if (status?.done) return;
              if (status) offset = status.received;
            }
            progress(offset / file.size);
          }
        },
      }));
    void run("آپلود", jobs, 1);
  }

  async function sync() {
    try {
      await send("/api/admin/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      }, 60000);
      note("همگام‌سازی کتابخانه آغاز شد.");
    } catch (e) {
      note(errorText(e), true);
    }
  }
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      note("کپی شد.");
    } catch {
      note("مرورگر اجازهٔ کپی نداد.", true);
    }
  };

  function toggle(f: Item, range = false) {
    const next = new Set(selected);
    const from = visible.findIndex((x) => x.id === anchor.current);
    const to = visible.findIndex((x) => x.id === f.id);
    if (range && from >= 0)
      visible.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((x) => next.add(x.id));
    else if (next.has(f.id)) next.delete(f.id);
    else next.add(f.id);
    anchor.current = f.id;
    setSelected(next);
  }
  const selectionMode = selecting || chosen.length > 0;
  const clearSelection = () => {
    setSelected(new Set());
    setSelecting(false);
  };
  function activate(f: Item) {
    const target = f.shortcutDetails;
    if (inTrash) return setDialog({ type: "details", item: f });
    if (kindOf(f) === "folder") return open(f.id);
    if (target?.targetMimeType === "application/vnd.google-apps.folder") return open(target.targetId);
    setDialog({ type: previewKind(f) && canDownload(f) ? "preview" : "details", item: f });
  }
  // Long press starts selecting on touch screens.
  const endPress = () => clearTimeout(press.current.timer);
  const pressHandlers = (f: Item) => ({
    onPointerDown: (e: React.PointerEvent) => {
      endPress();
      press.current = { x: e.clientX, y: e.clientY, fired: false, touch: e.pointerType !== "mouse" };
      if (!press.current.touch) return;
      press.current.timer = window.setTimeout(() => {
        press.current.fired = true;
        navigator.vibrate?.(15);
        setSelecting(true);
        setSelected((old) => new Set(old).add(f.id));
        anchor.current = f.id;
      }, 450);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 10) endPress();
    },
    onPointerUp: endPress,
    onPointerCancel: endPress,
  });
  useEffect(() => () => clearTimeout(press.current.timer), []);

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (dialog || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
      if (e.key === "Escape") {
        setMenu(null);
        clearSelection();
      } else if ((e.ctrlKey || e.metaKey) && e.code === "KeyA") {
        e.preventDefault();
        setSelected(new Set(visible.map((f) => f.id)));
      } else if (busy) return;
      else if (e.key === "Delete" && chosen.length && !inTrash) trash(chosen);
      else if (e.key === "F2" && chosen.length === 1 && !inTrash) rename(chosen[0]);
      else if (e.key === "Backspace" && list.path.length > 1) open(list.path[list.path.length - 2].id);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      // The shade closes on click, so the tap cannot fall through to a file below.
      if (!(e.target as HTMLElement).closest?.(".dm-menu, .dm-menu-shade")) setMenu(null);
    };
    // Scrolling inside the menu itself must not close it.
    // The phone's bottom sheet does not move with the page, so it stays open.
    const sheet = window.matchMedia("(max-width: 600px)").matches;
    const hide = (e: Event) => {
      if (!sheet && !(e.target as HTMLElement).closest?.(".dm-menu")) setMenu(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", hide, true);
    };
  }, [menu]);

  // Drag rows onto a folder to move them.
  const dropTarget = (folder: Crumb) => ({
    onDragOver: (e: React.DragEvent) => {
      if (dragged.current.length && !dragged.current.some((f) => f.id === folder.id)) {
        e.preventDefault();
        e.currentTarget.classList.add("dm-over");
      }
    },
    onDragLeave: (e: React.DragEvent) => e.currentTarget.classList.remove("dm-over"),
    onDrop: (e: React.DragEvent) => {
      e.currentTarget.classList.remove("dm-over");
      const items = dragged.current;
      dragged.current = [];
      if (!items.length || busy || items.some((f) => f.id === folder.id)) return;
      e.preventDefault();
      e.stopPropagation();
      setDialog({
        type: "confirm",
        title: "انتقال",
        text: `${items.length.toLocaleString("fa-IR")} مورد به «${folder.name}» منتقل شود؟`,
        action: "انتقال",
        submit: () => transfer("move", items, { ...folder, mimeType: "" }),
      });
    },
  });

  const openMenu = (item: Item, x: number, y: number) =>
    setMenu({
      item,
      x: Math.max(8, Math.min(x, window.innerWidth - 228)),
      y: Math.max(8, Math.min(y, window.innerHeight - 480)),
    });
  const menuItem = (icon: string, label: string, action: () => void, disabled = false, danger = false) => (
    <button
      role="menuitem"
      className={danger ? "dm-danger" : ""}
      disabled={disabled}
      onClick={() => {
        setMenu(null);
        action();
      }}
    >
      <Icon name={icon} />
      {label}
    </button>
  );

  const limit = Number(info.quota?.limit || 0);
  const usage = Number(info.quota?.usage || 0);
  const percent = limit ? Math.min(100, (usage / limit) * 100) : 0;
  const counts = list.files.reduce<Record<string, number>>((n, f) => {
    const k = kindOf(f);
    n[k] = (n[k] || 0) + 1;
    return n;
  }, {});
  const filters = [
    ["all", "همه", list.files.length],
    ["folder", "پوشه‌ها", counts.folder || 0],
    ["video", "ویدئو", counts.video || 0],
    ["subtitle", "زیرنویس", counts.subtitle || 0],
    ["image", "تصویر", counts.image || 0],
    ["duplicate", "تکراری", duplicates.size],
  ] as const;
  const title = {
    search: `نتایج «${nav.q}»`, recent: "فایل‌های اخیر", starred: "ستاره‌دارها", shared: "اشتراک‌گذاری‌شده با من",
    large: "حجیم‌ترین فایل‌ها", trash: "سطل زباله", folder: "",
  }[nav.view];
  const trashUsage = Number(info.quota?.usageInDriveTrash || 0);
  const previewable = visible.filter((f) => previewKind(f) && canDownload(f));
  const progress = task ? Math.round(((task.done + task.part) / task.total) * 100) : 0;
  const allChecked = visible.length > 0 && visible.every((f) => selected.has(f.id));

  return (
    <section className="dm dm-root" dir="rtl" aria-label="مدیریت گوگل درایو">
      <div className="dm-top">
        <div className="dm-brand">
          <span className="dm-logo"><Icon name="drive" /></span>
          <div>
            <h2>مدیریت گوگل درایو</h2>
            <p className="dm-muted dm-ellipsis" dir="auto">{info.user?.emailAddress || "انتقال مستقیم، بدون دانلود و آپلود مجدد"}</p>
          </div>
          <button className="dm-square dm-sync" aria-label="همگام‌سازی کتابخانه" title="همگام‌سازی کتابخانه" onClick={() => void sync()} disabled={busy}>
            <Icon name="sync" /><span>همگام‌سازی کتابخانه</span>
          </button>
        </div>
        {!!usage && (
          <div className="dm-quota">
            <div>
              <bdi dir="ltr"><strong>{formatSize(usage)}</strong>{limit ? ` / ${formatSize(limit)}` : ""}</bdi>
              <span>
                {limit ? <>آزاد: <bdi dir="ltr">{formatSize(Math.max(0, limit - usage))}</bdi></> : "فضای مصرف‌شده"}
                {trashUsage > 0 && (
                  <button className="dm-link" onClick={() => go("trash")}>زباله: <bdi dir="ltr">{formatSize(trashUsage)}</bdi></button>
                )}
              </span>
            </div>
            {!!limit && (
              <div className={"dm-bar" + (percent > 90 ? " dm-bar-hot" : "")}><i style={{ width: percent + "%" }} /></div>
            )}
          </div>
        )}
      </div>

      <div className="dm-body">
        {/* Not <nav>: the site styles every nav as its fixed bottom bar. */}
        <div className="dm-side" role="navigation" aria-label="مکان‌ها">
          <div className="dm-views">
            {VIEWS.map(([view, icon, label]) => (
              <button
                key={view}
                aria-current={view === "folder" ? nav.view === "folder" && !info.roots.some((r) => r.id === nav.id) : nav.view === view}
                onClick={() => go(view)}
                {...(view === "folder" ? dropTarget({ id: "root", name: "درایو من" }) : {})}
              >
                <Icon name={icon} />{label}
              </button>
            ))}
          </div>
          {info.roots.length > 0 && <span className="dm-side-title">پوشه‌های کتابخانه</span>}
          <div className="dm-roots">
            {info.roots.map((r) => (
              <button key={r.id} aria-current={nav.view === "folder" && list.folder?.id === r.id} onClick={() => open(r.id)} {...dropTarget(r)}>
                <Icon name="folder" /><span dir="auto">{r.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div
          className={"dm-main" + (dropping ? " dm-dropping" : "") + (selectionMode ? " dm-selecting" : "")}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDropping(canAdd);
          }}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
          onDrop={(e) => {
            setDropping(false);
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            // Dropped folders have no readable content here, so they are skipped.
            const files = Array.from(e.dataTransfer.items)
              .filter((i) => i.kind === "file" && !i.webkitGetAsEntry?.()?.isDirectory)
              .map((i) => i.getAsFile())
              .filter((f): f is File => !!f);
            upload(files);
          }}
        >
          <div className="dm-tools">
            <form
              className="dm-search"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                (document.activeElement as HTMLElement | null)?.blur();
                const linked = parseFolderLink(query);
                if (linked) open(linked);
                else if (query.trim()) go("search", "root", query.trim());
              }}
            >
              <Icon name="search" />
              <input
                aria-label="جست‌وجو"
                placeholder="جست‌وجو یا لینک پوشه…"
                enterKeyHint="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button type="button" className="dm-ghost dm-square" aria-label="پاک کردن" onClick={() => setQuery("")}>
                  <Icon name="close" />
                </button>
              )}
            </form>
            <button className="dm-primary" onClick={() => picker.current?.click()} disabled={!canAdd || (busy && task?.title !== "آپلود")}>
              <Icon name="upload" />آپلود
            </button>
            <button onClick={newFolder} disabled={busy || !canAdd}><Icon name="plus" />پوشهٔ جدید</button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                upload(Array.from(e.target.files || []));
                e.target.value = "";
              }}
            />
          </div>
          {query.trim() && (
            <button
              className="dm-everywhere"
              onClick={() => {
                const linked = parseFolderLink(query);
                if (linked) open(linked);
                else go("search", "root", query.trim());
              }}
            >
              <Icon name="search" />
              <span>{parseFolderLink(query) ? "باز کردن پوشهٔ این لینک" : <>جست‌وجوی «<bdi>{query.trim()}</bdi>» در کل درایو</>}</span>
            </button>
          )}

          <div className="dm-location">
            {nav.view === "folder" ? (
              <>
                {list.path.length > 1 && (
                  <button className="dm-square dm-back" aria-label="پوشهٔ بالاتر" onClick={() => open(list.path[list.path.length - 2].id)}>
                    <Icon name="back" />
                  </button>
                )}
                <div className="dm-crumbs" role="navigation" aria-label="مسیر" ref={crumbs}>
                  {list.path.map((c, i) => (
                    <React.Fragment key={c.id}>
                      {i > 0 && <span>‹</span>}
                      <button aria-current={i === list.path.length - 1} onClick={() => open(c.id)} {...dropTarget(c)}>
                        {c.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
              </>
            ) : (
              <>
                <button className="dm-square dm-back" aria-label="بازگشت به پوشه‌ها" onClick={() => open("root")}>
                  <Icon name="back" />
                </button>
                <strong className="dm-heading" dir="auto">{title}</strong>
              </>
            )}
          </div>

          <div className="dm-view">
            <select aria-label="مرتب‌سازی" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="name">{SERVER_ORDER.includes(nav.view) ? "پیش‌فرض" : "نام"}</option>
              <option value="date">تاریخ تغییر</option>
              <option value="size">حجم</option>
              <option value="duplicate">محتوای یکسان</option>
            </select>
            <button className="dm-square" aria-label="برعکس کردن ترتیب" title="برعکس کردن ترتیب" aria-pressed={reverse} onClick={() => setReverse(!reverse)}>
              <Icon name="sort" />
            </button>
            <button
              className="dm-square"
              aria-label={layout === "list" ? "نمای شبکه‌ای" : "نمای فهرست"}
              title={layout === "list" ? "نمای شبکه‌ای" : "نمای فهرست"}
              onClick={() => {
                const next = layout === "list" ? "grid" : "list";
                setLayout(next);
                try {
                  localStorage.setItem("okima-drive-layout", next);
                } catch {}
              }}
            >
              <Icon name={layout === "list" ? "grid" : "list"} />
            </button>
            <button className={"dm-square" + (list.loading ? " dm-busy" : "")} aria-label="بازخوانی" title="بازخوانی" disabled={list.loading} onClick={() => void load(nav, true)}>
              <Icon name="refresh" />
            </button>
            <button
              className="dm-square"
              aria-label="حالت انتخاب"
              title="حالت انتخاب"
              aria-pressed={selectionMode}
              disabled={!visible.length}
              onClick={() => (selectionMode ? clearSelection() : setSelecting(true))}
            >
              <Icon name="select" />
            </button>
          </div>

          <div className="dm-chips dm-filters">
            {filters
              .filter(([k, , n]) => k === "all" || n > 0 || kind === k)
              .map(([k, label, n]) => (
                <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {label}<em>{fa(n)}</em>
                </button>
              ))}
          </div>

          {report && (
            <div className={"dm-report" + (report.missing.length ? " dm-report-warn" : "")}>
              <Icon name="info" />
              <span>
                قسمت‌های <bdi>{fa(report.first)}</bdi> تا <bdi>{fa(report.last)}</bdi>
                {report.missing.length
                  ? ` — جاافتاده: ${report.missing.slice(0, 30).map(fa).join("، ")}${report.missing.length > 30 ? " و…" : ""}`
                  : " — بدون جاافتادگی"}
              </span>
            </div>
          )}

          <div className="dm-select-all">
            {selectionMode ? (
              <label>
                <input
                  type="checkbox"
                  checked={allChecked}
                  disabled={!visible.length}
                  onChange={() => setSelected(allChecked ? new Set() : new Set(visible.map((f) => f.id)))}
                />
                انتخاب همه
              </label>
            ) : (
              <span className="dm-muted">{visible.some((f) => kindOf(f) !== "folder") && <>مجموع: <bdi dir="ltr">{formatSize(visible.reduce((n, f) => n + Number(f.size || 0), 0))}</bdi></>}</span>
            )}
            <span className="dm-muted">
              {fa(visible.length)} مورد{list.next ? " +" : ""}
              {list.loading && list.files.length > 0 ? " · در حال دریافت…" : ""}
            </span>
          </div>

          {list.error ? (
            <div className="dm-empty" role="alert">
              <Icon name="info" />
              <strong>{list.error}</strong>
              <button onClick={() => void load(nav)}>تلاش دوباره</button>
            </div>
          ) : list.loading && !list.files.length ? (
            <div className="dm-skeleton" role="status" aria-label="در حال بارگذاری">
              {[0, 1, 2, 3, 4, 5].map((n) => <i key={n} />)}
            </div>
          ) : !visible.length ? (
            <div className="dm-empty">
              <Icon name={VIEWS.find(([v]) => v === nav.view)?.[1] || "search"} />
              <strong>{list.files.length ? "موردی با این فیلتر پیدا نشد" : "اینجا خالی است"}</strong>
              {canAdd && !list.files.length && (
                <button className="dm-primary" disabled={busy} onClick={() => picker.current?.click()}><Icon name="upload" />آپلود اولین فایل</button>
              )}
            </div>
          ) : (
            <ul className={layout === "grid" ? "dm-files dm-grid" : "dm-files"}>
              {visible.map((f) => {
                const type = kindOf(f);
                const episode = type === "video" ? episodeOf(f.name) : null;
                return (
                  <li
                    key={f.id}
                    className={selected.has(f.id) ? "dm-selected" : ""}
                    draggable={!busy && !inTrash && window.matchMedia("(pointer: fine)").matches}
                    onDragStart={(e) => {
                      dragged.current = selected.has(f.id) ? chosen : [f];
                      e.dataTransfer.setData("text/plain", f.name);
                    }}
                    onDragEnd={() => (dragged.current = [])}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (!press.current.touch) openMenu(f, e.clientX, e.clientY);
                    }}
                    {...(type === "folder" && !inTrash ? dropTarget(f) : {})}
                  >
                    <input
                      type="checkbox"
                      aria-label={"انتخاب " + f.name}
                      checked={selected.has(f.id)}
                      onChange={(e) => toggle(f, (e.nativeEvent as MouseEvent).shiftKey)}
                    />
                    <button
                      className="dm-open"
                      title={f.name}
                      {...pressHandlers(f)}
                      onClick={(e) => {
                        if (press.current.fired) press.current.fired = false;
                        else if (selectionMode || e.ctrlKey || e.metaKey || e.shiftKey) toggle(f, e.shiftKey);
                        else activate(f);
                      }}
                    >
                      <Thumb key={f.id + f.modifiedTime} item={f} />
                      <span className="dm-name">
                        <bdi>{f.name}</bdi>
                        <span className="dm-sub">
                          {type === "folder" || f.shortcutDetails ? (
                            <span>{f.shortcutDetails ? "میان‌بُر" : "پوشه"}</span>
                          ) : (
                            <bdi dir="ltr">{formatSize(f.size)}</bdi>
                          )}
                          <span>{date(f.modifiedTime)}</span>
                        </span>
                        {(f.libraryRoot || f.inLibrary || duplicates.has(f.id) || episode !== null) && (
                          <span className="dm-badges">
                            {f.libraryRoot ? <b className="dm-badge-root">ریشه</b> : f.inLibrary ? <b className="dm-badge-lib">در کتابخانه</b> : null}
                            {duplicates.has(f.id) && <b className="dm-badge-dup">تکراری</b>}
                            {episode !== null && <b>قسمت {fa(episode)}</b>}
                          </span>
                        )}
                      </span>
                    </button>
                    <button
                      className="dm-ghost dm-square dm-more"
                      aria-label={"گزینه‌های " + f.name}
                      aria-haspopup="menu"
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        openMenu(f, r.left, r.bottom + 4);
                      }}
                    >
                      <Icon name="more" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {list.next && !list.loading && <button className="dm-load" onClick={() => void loadMore()}>نمایش بیشتر</button>}
          {dropping && <div className="dm-drop-hint"><Icon name="upload" />برای آپلود در «{list.folder?.name}» رها کنید</div>}
        </div>
      </div>

      {(task || (selectionMode && !busy)) && (
        <div className="dm-dock">
          {task && (
            <div className="dm-task" role="status">
              <div className="dm-task-head">
                <strong>{task.title}</strong>
                <span>
                  {task.running ? `${fa(progress)}٪` : task.cancelled ? "لغو شد" : "پایان"}
                  {" · "}{fa(task.done)} از {fa(task.total)}
                </span>
                {task.running ? (
                  <button onClick={() => (cancel.current = true)}>توقف</button>
                ) : (
                  <button className="dm-ghost dm-square" aria-label="بستن" onClick={() => setTask(null)}><Icon name="close" /></button>
                )}
              </div>
              <div className="dm-bar"><i style={{ width: progress + "%" }} /></div>
              {task.running && (
                <div className="dm-task-now">
                  <bdi className="dm-muted dm-ellipsis">{task.current}</bdi>
                  {task.speed > 0 && (
                    <span className="dm-muted">
                      <bdi dir="ltr">{formatSize(Math.round(task.speed))}/s</bdi>
                      {task.left > 0 && ` · ${formatDuration(task.left)} مانده`}
                    </span>
                  )}
                </div>
              )}
              {task.failed.length > 0 && (
                <details open={!task.running}>
                  <summary>خطاها ({fa(task.failed.length)})</summary>
                  {task.failed.map((f, i) => (
                    <p key={i}><bdi>{f.job.label}</bdi> — {f.message}</p>
                  ))}
                  {!task.running && (
                    <button onClick={() => void run(task.title, task.failed.map((f) => f.job), 1)}>تلاش دوبارهٔ ناموفق‌ها</button>
                  )}
                </details>
              )}
            </div>
          )}
          {selectionMode && !busy && (
            <div className="dm-selection" role="toolbar" aria-label="عملیات انتخاب">
              <div className="dm-selection-head">
                <strong>{fa(chosen.length)} انتخاب</strong>
                <bdi dir="ltr" className="dm-muted">{chosenSize ? formatSize(chosenSize) : ""}</bdi>
                <button className="dm-ghost dm-square" aria-label="لغو انتخاب" onClick={clearSelection}><Icon name="close" /></button>
              </div>
              <div className="dm-actions">
                {inTrash ? (
                  <button className="dm-primary" disabled={!chosen.length} onClick={() => restore(chosen)}><Icon name="restore" />بازیابی</button>
                ) : (
                  <>
                    <button disabled={!chosen.length} onClick={() => setDialog({ type: "picker", mode: "move", items: chosen })}><Icon name="move" />انتقال</button>
                    <button disabled={chosen.every((f) => kindOf(f) === "folder")} onClick={() => setDialog({ type: "picker", mode: "copy", items: chosen })}><Icon name="copy" />کپی</button>
                    <button disabled={!chosen.length} onClick={() => setDialog({ type: "bulk", items: chosen })}><Icon name="edit" />تغییر نام</button>
                    <button disabled={!chosen.length} onClick={() => star(chosen)}><Icon name="star" />ستاره</button>
                    {chosen.some((f) => kindOf(f) === "folder") && (
                      <button onClick={() => setDialog({ type: "picker", mode: "flat", items: chosen })}><Icon name="flat" />محتویات</button>
                    )}
                    <button className="dm-danger" disabled={!chosen.length} onClick={() => trash(chosen)}><Icon name="trash" />حذف</button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {menu &&
        createPortal(
          <>
          <div className="dm dm-menu-shade" onClick={() => setMenu(null)} />
          <div className="dm dm-menu" role="menu" dir="rtl" style={{ left: menu.x, top: menu.y }}>
            <div className="dm-menu-head">
              <Thumb key={menu.item.id} item={menu.item} />
              <bdi>{menu.item.name}</bdi>
            </div>
            {inTrash ? (
              <>
                {menuItem("restore", "بازیابی", () => restore([menu.item]), busy)}
                {menuItem("info", "جزئیات", () => setDialog({ type: "details", item: menu.item }))}
              </>
            ) : (
              <>
                {kindOf(menu.item) === "folder" && menuItem("folder", "باز کردن", () => open(menu.item.id))}
                {previewKind(menu.item) && canDownload(menu.item) && menuItem("eye", "پیش‌نمایش", () => setDialog({ type: "preview", item: menu.item }))}
                {kindOf(menu.item) !== "folder" && canDownload(menu.item) && menuItem("download", "دانلود", () => download(menu.item))}
                {menuItem("select", "انتخاب", () => { setSelecting(true); toggle(menu.item); }, selected.has(menu.item.id))}
                {menuItem("star", menu.item.starred ? "برداشتن ستاره" : "ستاره‌دار کردن", () => star([menu.item]), busy)}
                {menuItem("info", "جزئیات", () => setDialog({ type: "details", item: menu.item }))}
                {nav.view !== "folder" && menu.item.parents?.[0] && menuItem("folder", "رفتن به محل فایل", () => open(menu.item.parents![0]))}
                {menuItem("edit", "تغییر نام", () => rename(menu.item), busy)}
                {menuItem("move", "انتقال به…", () => setDialog({ type: "picker", mode: "move", items: [menu.item] }), busy)}
                {menuItem("copy", "کپی به…", () => setDialog({ type: "picker", mode: "copy", items: [menu.item] }), busy || kindOf(menu.item) === "folder")}
                {menuItem("link", "کپی لینک", () => void copyText(menu.item.webViewLink || ""), !menu.item.webViewLink)}
                {menuItem("external", "باز کردن در گوگل", () => window.open(menu.item.webViewLink, "_blank", "noopener,noreferrer"), !menu.item.webViewLink)}
                {menuItem("trash", "حذف", () => trash([menu.item]), busy || !!menu.item.libraryRoot, true)}
              </>
            )}
          </div>
          </>,
          document.body,
        )}

      {dialog?.type === "picker" && (
        <FolderPicker
          mode={dialog.mode}
          items={dialog.items}
          start={folderId || "root"}
          roots={info.roots}
          onClose={() => setDialog(null)}
          onPick={(dest) => transfer(dialog.mode, dialog.items, dest)}
        />
      )}
      {dialog?.type === "bulk" && (
        <BulkRename
          items={dialog.items}
          onClose={() => setDialog(null)}
          onApply={(plan) =>
            void run("تغییر نام گروهی", plan.map((p) => renameJob(p.file, p.name)))
          }
        />
      )}
      {dialog?.type === "name" && (
        <Modal title={dialog.title} onClose={() => setDialog(null)}>
          <NameForm initial={dialog.initial} action={dialog.action} submit={dialog.submit} onClose={() => setDialog(null)} />
        </Modal>
      )}
      {dialog?.type === "confirm" && (
        <Modal title={dialog.title} onClose={() => setDialog(null)}>
          <p>{dialog.text}</p>
          <div className="dm-modal-actions">
            <button autoFocus onClick={() => setDialog(null)}>انصراف</button>
            <button className={dialog.danger ? "dm-primary dm-destroy" : "dm-primary"} onClick={dialog.submit}>{dialog.action}</button>
          </div>
        </Modal>
      )}
      {dialog?.type === "preview" && (
        <Preview
          item={dialog.item}
          items={previewable}
          onShow={(item) => setDialog({ type: "preview", item })}
          onClose={() => setDialog(null)}
          onInfo={() => setDialog({ type: "details", item: dialog.item })}
        />
      )}
      {dialog?.type === "details" && (
        <Modal title="جزئیات" onClose={() => setDialog(null)}>
          <div className="dm-detail-head">
            <Thumb key={dialog.item.id} item={dialog.item} />
            <bdi>{dialog.item.name}</bdi>
          </div>
          <dl>
            <dt>نوع</dt><dd dir="auto">{KIND_LABEL[kindOf(dialog.item)]}</dd>
            <dt>حجم</dt><dd><bdi dir="ltr">{formatSize(dialog.item.size)}</bdi></dd>
            <dt>آخرین تغییر</dt><dd>{date(dialog.item.modifiedTime)}</dd>
            <dt>کتابخانه</dt><dd>{dialog.item.inLibrary || dialog.item.libraryRoot ? "استفاده می‌شود" : "ثبت نشده"}</dd>
            <dt>شناسه</dt><dd dir="ltr"><code>{dialog.item.id}</code></dd>
          </dl>
          <div className="dm-modal-actions">
            <button onClick={() => void copyText(dialog.item.id)}>کپی شناسه</button>
            {kindOf(dialog.item) !== "folder" && canDownload(dialog.item) && !inTrash && (
              <a className="dm-button" href={contentUrl(dialog.item, true)} download={dialog.item.name}><Icon name="download" />دانلود</a>
            )}
            {dialog.item.webViewLink && (
              <a className="dm-button dm-primary" href={dialog.item.webViewLink} target="_blank" rel="noreferrer">
                <Icon name="external" />باز کردن در گوگل
              </a>
            )}
          </div>
        </Modal>
      )}
      {toast &&
        createPortal(
          <div className={"dm dm-toast" + (toast.bad ? " dm-toast-bad" : "")} role="status" dir="rtl">
            <span>{toast.text}</span>
            {toast.undo && (
              <button
                onClick={() => {
                  setToast(null);
                  toast.undo!();
                }}
              >
                <Icon name="restore" />بازگردانی
              </button>
            )}
          </div>,
          document.body,
        )}
    </section>
  );
}
