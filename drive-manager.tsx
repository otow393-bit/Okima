import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  compareNames,
  duplicateIds,
  episodeOf,
  episodeReport,
  formatSize,
  kindOf,
  parseFolderLink,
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
  capabilities?: Record<string, boolean>;
};
type Crumb = { id: string; name: string };
type View = "folder" | "search" | "recent" | "trash";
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
type Job = { label: string; run: (progress: (f: number) => void) => Promise<unknown> };
type Task = {
  title: string;
  total: number;
  done: number;
  part: number;
  current: string;
  running: boolean;
  cancelled: boolean;
  failed: { job: Job; message: string }[];
};
type Dialog =
  | { type: "picker"; mode: "move" | "copy" | "flat"; items: Item[] }
  | { type: "name"; title: string; initial: string; action: string; submit: (v: string) => void }
  | { type: "confirm"; title: string; text: string; action: string; danger?: boolean; submit: () => void }
  | { type: "bulk"; items: Item[] }
  | { type: "details"; item: Item };

const API = "/api/admin/drive-manager";
const MAX_ITEMS = 5000;
const EMPTY: Listing = { path: [], files: [], loading: true, error: "" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorText = (e: unknown) =>
  e instanceof Error
    ? e.name === "TimeoutError"
      ? "پاسخی نرسید؛ پیش از تکرار، پوشه را بازخوانی کنید."
      : e.message
    : String(e);

async function send(url: string, init: RequestInit = {}, timeout = 30000): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, {
      credentials: "same-origin",
      ...init,
      signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json().catch(() => ({}));
    if (data.error === "admin_session")
      window.dispatchEvent(new Event("admin-expired"));
    if (r.ok) return data;
    // Only rate limits are safe to repeat: Google rejected the request.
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
};
function Icon({ name }: { name: string }) {
  return (
    <svg className="dm-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name] || ICONS.file} />
    </svg>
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
    return () => before?.focus?.();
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
          <h3>{title}</h3>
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
  const [layout, setLayout] = useState("list");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: Item } | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [dropping, setDropping] = useState(false);
  const request = useRef(0);
  const running = useRef(false);
  const cancel = useRef(false);
  const anchor = useRef<string>("");
  const dragged = useRef<Item[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const [reload, setReload] = useState(0);

  const note = (text: string, bad = false) => setToast({ text, bad });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const loadInfo = useCallback(() => {
    get({ view: "info" }).then(setInfo, () => {});
  }, []);
  useEffect(loadInfo, [loadInfo]);

  const load = useCallback(async (target: Nav, quiet = false) => {
    const ticket = ++request.current;
    const current = () => ticket === request.current;
    setList((old) => (quiet ? { ...old, loading: true, error: "" } : { ...EMPTY }));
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
    setMenu(null);
    void load(nav);
  }, [nav, load]);

  // Keeps the open folder current without clearing the selection or flashing.
  useEffect(() => {
    if (nav.view !== "folder" || list.loading || dialog || menu || task?.running) return;
    let live = true, working = false;
    const timer = window.setInterval(async () => {
      if (working || document.hidden || dragged.current.length) return;
      working = true;
      const ticket = request.current;
      try {
        const fresh = await listFolder(nav.id);
        if (live && ticket === request.current) setList({ ...fresh, loading: false, error: "" });
      } catch {} finally { working = false; }
    }, 10000);
    return () => { live = false; window.clearInterval(timer); };
  }, [nav, list.loading, dialog, menu, task?.running]);

  const go = (view: View, id = "root", q = "") => {
    setQuery("");
    setKind("all");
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
    // Recent and trash keep Google's "newest first" order unless another sort is picked.
    if (sort === "name" && (nav.view === "recent" || nav.view === "trash")) return files;
    return files.sort((a, b) => {
      const folders = +(kindOf(b) === "folder") - +(kindOf(a) === "folder");
      if (folders) return folders;
      if (sort === "size") return Number(b.size || 0) - Number(a.size || 0);
      if (sort === "date") return (b.modifiedTime || "").localeCompare(a.modifiedTime || "");
      if (sort === "duplicate") return (a.md5Checksum || "").localeCompare(b.md5Checksum || "");
      return compareNames(a.name, b.name);
    });
  }, [list.files, query, kind, sort, duplicates, nav.view]);

  // Actions only ever apply to what is both selected and visible.
  const chosen = visible.filter((f) => selected.has(f.id));
  const chosenSize = chosen.reduce((n, f) => n + Number(f.size || 0), 0);
  const busy = !!task?.running;
  const inTrash = nav.view === "trash";
  const folderId = nav.view === "folder" ? list.folder?.id : undefined;
  const canAdd = !!folderId && list.folder?.capabilities?.canAddChildren !== false;

  async function run(title: string, jobs: Job[], concurrency = 3) {
    if (running.current) return note("صبر کنید تا عملیات فعلی تمام شود.", true);
    if (!jobs.length) return note("موردی برای انجام وجود ندارد.", true);
    running.current = true;
    cancel.current = false;
    setDialog(null);
    const state: Task = {
      title, total: jobs.length, done: 0, part: 0, current: "", running: true, cancelled: false, failed: [],
    };
    const paint = () => setTask({ ...state, failed: [...state.failed] });
    paint();
    let index = 0;
    const worker = async () => {
      while (index < jobs.length && !cancel.current) {
        const job = jobs[index++];
        state.current = job.label;
        state.part = 0;
        paint();
        try {
          await job.run((f) => {
            state.part = f;
            paint();
          });
        } catch (e) {
          if (!cancel.current) state.failed.push({ job, message: errorText(e) });
        }
        state.done++;
        state.part = 0;
        paint();
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    state.running = false;
    state.cancelled = cancel.current;
    paint();
    running.current = false;
    setSelected(new Set());
    const ok = state.done - state.failed.length;
    note(
      `${ok.toLocaleString("fa-IR")} موفق` +
        (state.failed.length ? `، ${state.failed.length.toLocaleString("fa-IR")} ناموفق` : ""),
      !!state.failed.length,
    );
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
    const moveJob = (f: Item, source: string): Job => ({
      label: f.name,
      run: () => post({ action: "move", id: f.id, source, destination: dest.id }),
    });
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
        }))),
    });
  const restore = (items: Item[]) =>
    void run("بازیابی", items.map((f) => ({
      label: f.name,
      run: () => post({ action: "restore", id: f.id }),
    })));
  const rename = (f: Item) =>
    setDialog({
      type: "name",
      title: "تغییر نام",
      initial: f.name,
      action: "ذخیره",
      submit: (name) =>
        void run("تغییر نام", [{ label: f.name, run: () => post({ action: "rename", id: f.id, name }) }]),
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
    const parent = folderId;
    const jobs: Job[] = files
      .filter((f) => f.size > 0)
      .map((file) => ({
        label: file.name,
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
              if (r.done) return;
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
  const activate = (f: Item) =>
    kindOf(f) === "folder" && !inTrash ? open(f.id) : setDialog({ type: "details", item: f });

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (dialog || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
      if (e.key === "Escape") {
        setMenu(null);
        setSelected(new Set());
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
      if (!(e.target as HTMLElement).closest?.(".dm-menu")) setMenu(null);
    };
    // Scrolling inside the menu itself must not close it.
    const hide = (e: Event) => {
      if (!(e.target as HTMLElement).closest?.(".dm-menu")) setMenu(null);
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
      y: Math.max(8, Math.min(y, window.innerHeight - 390)),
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
  const title = { search: `نتایج «${nav.q}»`, recent: "فایل‌های اخیر", trash: "سطل زباله", folder: "" }[nav.view];
  const progress = task ? Math.round(((task.done + task.part) / task.total) * 100) : 0;
  const allChecked = visible.length > 0 && visible.every((f) => selected.has(f.id));

  return (
    <section className="dm dm-root" dir="rtl" aria-label="مدیریت فایل‌های گوگل درایو">
      <div className="dm-top">
        <div className="dm-brand">
          <span className="dm-logo"><Icon name="drive" /></span>
          <div>
            <h2>مدیریت گوگل درایو</h2>
            <p className="dm-muted" dir="auto">{info.user?.emailAddress || "انتقال مستقیم، بدون دانلود و آپلود مجدد"}</p>
          </div>
        </div>
        {!!usage && (
          <div className="dm-quota">
            <div>
              <span>فضای مصرف‌شده</span>
              <strong dir="ltr">{formatSize(usage)} {limit ? `/ ${formatSize(limit)}` : ""}</strong>
            </div>
            {!!limit && (
              <div className={"dm-bar" + (percent > 90 ? " dm-bar-hot" : "")}><i style={{ width: percent + "%" }} /></div>
            )}
          </div>
        )}
        <button className="dm-sync" onClick={() => void sync()} disabled={busy}>
          <Icon name="sync" />همگام‌سازی کتابخانه
        </button>
      </div>

      <div className="dm-body">
        <div className="dm-side" role="navigation" aria-label="مکان‌ها">
          <button aria-current={nav.view === "folder" && list.path.length === 1 && !info.roots.some((r) => r.id === nav.id)} onClick={() => open("root")} {...dropTarget({ id: "root", name: "درایو من" })}>
            <Icon name="drive" />درایو من
          </button>
          <button aria-current={nav.view === "recent"} onClick={() => go("recent")}><Icon name="clock" />اخیر</button>
          <button aria-current={nav.view === "trash"} onClick={() => go("trash")}><Icon name="trash" />سطل زباله</button>
          {info.roots.length > 0 && <span className="dm-side-title">پوشه‌های کتابخانه</span>}
          {info.roots.map((r) => (
            <button key={r.id} aria-current={nav.view === "folder" && list.folder?.id === r.id} onClick={() => open(r.id)} {...dropTarget(r)}>
              <Icon name="folder" /><span dir="auto">{r.name}</span>
            </button>
          ))}
        </div>

        <div
          className={"dm-main" + (dropping ? " dm-dropping" : "")}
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
                const linked = parseFolderLink(query);
                if (linked) open(linked);
                else if (query.trim()) go("search", "root", query.trim());
              }}
            >
              <Icon name="search" />
              <input
                aria-label="جست‌وجو"
                placeholder="فیلتر؛ با Enter جست‌وجو در کل درایو یا باز کردن لینک پوشه"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button type="button" className="dm-ghost dm-square" aria-label="پاک کردن" onClick={() => setQuery("")}>
                  <Icon name="close" />
                </button>
              )}
            </form>
            <button onClick={newFolder} disabled={busy || !canAdd}><Icon name="plus" />پوشهٔ جدید</button>
            <button className="dm-primary" onClick={() => picker.current?.click()} disabled={busy || !canAdd}>
              <Icon name="upload" />آپلود
            </button>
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

          <div className="dm-location">
            {nav.view === "folder" ? (
              <div className="dm-crumbs" role="navigation" aria-label="مسیر">
                {list.path.map((c, i) => (
                  <React.Fragment key={c.id}>
                    {i > 0 && <span>‹</span>}
                    <button aria-current={i === list.path.length - 1} onClick={() => open(c.id)} {...dropTarget(c)}>
                      {c.name}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            ) : (
              <div className="dm-crumbs">
                <strong dir="auto">{title}</strong>
                <button onClick={() => open("root")}>بازگشت به پوشه‌ها</button>
              </div>
            )}
            <div className="dm-view">
              <select aria-label="مرتب‌سازی" value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="name">{nav.view === "recent" || inTrash ? "جدیدترین" : "نام"}</option>
                <option value="date">تاریخ تغییر</option>
                <option value="size">حجم</option>
                <option value="duplicate">محتوای یکسان</option>
              </select>
              <button
                className="dm-square"
                aria-label={layout === "list" ? "نمای شبکه‌ای" : "نمای فهرست"}
                title={layout === "list" ? "نمای شبکه‌ای" : "نمای فهرست"}
                onClick={() => setLayout(layout === "list" ? "grid" : "list")}
              >
                <Icon name={layout === "list" ? "grid" : "list"} />
              </button>
              <button className="dm-square" aria-label="بازخوانی" title="بازخوانی" disabled={list.loading} onClick={() => void load(nav, true)}>
                <Icon name="refresh" />
              </button>
            </div>
          </div>

          <div className="dm-chips dm-filters">
            {filters
              .filter(([k, , n]) => k === "all" || n > 0 || kind === k)
              .map(([k, label, n]) => (
                <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {label}<em>{n.toLocaleString("fa-IR")}</em>
                </button>
              ))}
          </div>

          {report && (
            <div className={"dm-report" + (report.missing.length ? " dm-report-warn" : "")}>
              <Icon name="info" />
              <span>
                قسمت‌های <bdi>{report.first.toLocaleString("fa-IR")}</bdi> تا <bdi>{report.last.toLocaleString("fa-IR")}</bdi>
                {report.missing.length
                  ? ` — جاافتاده: ${report.missing.slice(0, 30).map((n: number) => n.toLocaleString("fa-IR")).join("، ")}${report.missing.length > 30 ? " و…" : ""}`
                  : " — بدون جاافتادگی"}
              </span>
            </div>
          )}

          <div className="dm-select-all">
            <label>
              <input
                type="checkbox"
                checked={allChecked}
                disabled={!visible.length}
                onChange={() => setSelected(allChecked ? new Set() : new Set(visible.map((f) => f.id)))}
              />
              انتخاب همه
            </label>
            <span className="dm-muted">
              {visible.length.toLocaleString("fa-IR")} مورد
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
              <Icon name={inTrash ? "trash" : "folder"} />
              <strong>{list.files.length ? "موردی با این فیلتر پیدا نشد" : "اینجا خالی است"}</strong>
              {canAdd && !list.files.length && <span className="dm-muted">فایل‌ها را بکشید و اینجا رها کنید.</span>}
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
                    draggable={!busy && !inTrash}
                    onDragStart={(e) => {
                      dragged.current = selected.has(f.id) ? chosen : [f];
                      e.dataTransfer.setData("text/plain", f.name);
                    }}
                    onDragEnd={() => (dragged.current = [])}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openMenu(f, e.clientX, e.clientY);
                    }}
                    {...(type === "folder" && !inTrash ? dropTarget(f) : {})}
                  >
                    <input
                      type="checkbox"
                      aria-label={"انتخاب " + f.name}
                      checked={selected.has(f.id)}
                      onChange={(e) => toggle(f, (e.nativeEvent as MouseEvent).shiftKey)}
                    />
                    <button className="dm-open" onClick={() => activate(f)} title={f.name}>
                      <span className={"dm-type dm-type-" + type}><Icon name={type} /></span>
                      <span className="dm-name">
                        <bdi>{f.name}</bdi>
                        <span className="dm-sub">
                          {KIND_LABEL[type]}
                          {type !== "folder" && ` · ${formatSize(f.size)}`}
                        </span>
                      </span>
                    </button>
                    <span className="dm-badges">
                      {f.libraryRoot ? <b className="dm-badge-root">ریشه</b> : f.inLibrary ? <b className="dm-badge-lib">در کتابخانه</b> : null}
                      {duplicates.has(f.id) && <b className="dm-badge-dup">تکراری</b>}
                      {episode !== null && <b>قسمت {episode.toLocaleString("fa-IR")}</b>}
                    </span>
                    <span className="dm-col dm-size" dir="ltr">{type === "folder" ? "—" : formatSize(f.size)}</span>
                    <span className="dm-col dm-date">{date(f.modifiedTime)}</span>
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

          {chosen.length > 0 && !busy && (
            <div className="dm-selection" role="toolbar" aria-label="عملیات انتخاب">
              <div>
                <strong>{chosen.length.toLocaleString("fa-IR")} انتخاب</strong>
                <span dir="ltr">{chosenSize ? formatSize(chosenSize) : ""}</span>
              </div>
              {inTrash ? (
                <button className="dm-primary" onClick={() => restore(chosen)}><Icon name="restore" />بازیابی</button>
              ) : (
                <>
                  <button className="dm-primary" onClick={() => setDialog({ type: "picker", mode: "move", items: chosen })}><Icon name="move" />انتقال</button>
                  <button onClick={() => setDialog({ type: "picker", mode: "copy", items: chosen })} disabled={chosen.every((f) => kindOf(f) === "folder")}><Icon name="copy" />کپی</button>
                  <button onClick={() => setDialog({ type: "bulk", items: chosen })}><Icon name="edit" />تغییر نام</button>
                  {chosen.some((f) => kindOf(f) === "folder") && (
                    <button onClick={() => setDialog({ type: "picker", mode: "flat", items: chosen })}><Icon name="flat" />انتقال محتویات</button>
                  )}
                  <button className="dm-danger" onClick={() => trash(chosen)}><Icon name="trash" />حذف</button>
                </>
              )}
              <button className="dm-ghost dm-square" aria-label="لغو انتخاب" onClick={() => setSelected(new Set())}><Icon name="close" /></button>
            </div>
          )}
        </div>
      </div>

      {task && (
        <div className="dm-task" role="status">
          <div className="dm-task-head">
            <strong>{task.title}</strong>
            <span>
              {task.running ? `${progress.toLocaleString("fa-IR")}٪` : task.cancelled ? "لغو شد" : "پایان"}
              {" · "}{task.done.toLocaleString("fa-IR")} از {task.total.toLocaleString("fa-IR")}
            </span>
            {task.running ? (
              <button onClick={() => (cancel.current = true)}>توقف</button>
            ) : (
              <button className="dm-ghost dm-square" aria-label="بستن" onClick={() => setTask(null)}><Icon name="close" /></button>
            )}
          </div>
          <div className="dm-bar"><i style={{ width: progress + "%" }} /></div>
          {task.running && <bdi className="dm-muted dm-ellipsis">{task.current}</bdi>}
          {task.failed.length > 0 && (
            <details open={!task.running}>
              <summary>خطاها ({task.failed.length.toLocaleString("fa-IR")})</summary>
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

      {menu &&
        createPortal(
          <div className="dm dm-menu" role="menu" dir="rtl" style={{ left: menu.x, top: menu.y }}>
            {inTrash ? (
              <>
                {menuItem("restore", "بازیابی", () => restore([menu.item]), busy)}
                {menuItem("info", "جزئیات", () => setDialog({ type: "details", item: menu.item }))}
              </>
            ) : (
              <>
                {kindOf(menu.item) === "folder" && menuItem("folder", "باز کردن", () => open(menu.item.id))}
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
          </div>,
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
            void run("تغییر نام گروهی", plan.map((p) => ({
              label: p.file.name,
              run: () => post({ action: "rename", id: p.file.id, name: p.name }),
            })))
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
      {dialog?.type === "details" && (
        <Modal title="جزئیات" onClose={() => setDialog(null)}>
          <div className="dm-detail-head">
            <span className={"dm-type dm-type-" + kindOf(dialog.item)}><Icon name={kindOf(dialog.item)} /></span>
            <bdi>{dialog.item.name}</bdi>
          </div>
          <dl>
            <dt>نوع</dt><dd dir="auto">{KIND_LABEL[kindOf(dialog.item)]}</dd>
            <dt>حجم</dt><dd dir="auto">{formatSize(dialog.item.size)}</dd>
            <dt>آخرین تغییر</dt><dd>{date(dialog.item.modifiedTime)}</dd>
            <dt>کتابخانه</dt><dd>{dialog.item.inLibrary || dialog.item.libraryRoot ? "استفاده می‌شود" : "ثبت نشده"}</dd>
            <dt>شناسه</dt><dd dir="ltr"><code>{dialog.item.id}</code></dd>
          </dl>
          <div className="dm-modal-actions">
            <button onClick={() => void copyText(dialog.item.id)}>کپی شناسه</button>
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
          <div className={"dm dm-toast" + (toast.bad ? " dm-toast-bad" : "")} role="status" dir="rtl">{toast.text}</div>,
          document.body,
        )}
    </section>
  );
}
