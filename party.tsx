// Watch-party screens: pick an episode, accept an invitation, and the room
// itself (synchronised player, live chat, members and host controls).
import React, { useState as state, useEffect as effect, useRef, useMemo } from "react";
import { positionAt } from "./party-sync.mjs";

type Row = Record<string, any>;
type Play = { playing: boolean; pos: number; at: number; rate: number; ended?: boolean };
type View = {
  quality?: string; audio?: string; subOn?: boolean; offset?: number; font?: number;
  color?: string; position?: number; sub?: { type: string; value: string; name?: string } | null;
};
type Shared = { v: number; name: string; cues: { start: number; end: number; text: string }[] };
export type PartyLink = {
  pid: string; isHost: boolean; controls: boolean; connected: boolean;
  play: Play; view: View | null; ownQuality: boolean; overlay: React.ReactNode;
  now: () => number;
  send: (message: Row) => void;
  publish: (patch: View) => void;
  uploadSub: (name: string, cues: Shared["cues"], done: (version: number) => void) => Promise<void>;
  fetchSub: () => Promise<Shared>;
  setOwnQuality: (value: boolean) => void;
  chooseLocal: (mediaId: string) => void;
};
type Kit = {
  api: (route: string, body?: any) => Promise<any>;
  t: (fa: string, en: string, ar: string) => string;
  lang: string;
  Watch: any;
  unpack: (x: Row) => Row;
  toast: (m: string) => void;
  go: (url: string) => void;
  usePageReady: (ready: boolean) => void;
  Loading: any;
  Icon: any;
  telegramShare: (roomId: string, text: string) => Promise<boolean>;
};

/* ------------------------------------------------------------ playback sync */

/**
 * Keeps the <video> element on the room clock and turns a controller's own
 * play, pause and seek actions into room commands.
 */
export function usePartySync(ref: React.RefObject<HTMLVideoElement | null>, partyRef: React.MutableRefObject<PartyLink | undefined>) {
  const [blocked, setBlocked] = state(false);
  const engine = useMemo(() => {
    let lastHard = 0, holdUntil = 0, seekTimer = 0, ownPause = false;
    let loadingAt = 0, steadyAt = 0, jumpedAt = 0, jumps = 0, lead = 0.15, nudging = false;
    const speed = (v: HTMLVideoElement, value: number) => { if (Math.abs(v.playbackRate - value) > 0.001) v.playbackRate = value; };
    const ahead = (v: HTMLVideoElement) => {
      for (let i = 0; i < v.buffered.length; i++)
        if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) > v.currentTime) return v.buffered.end(i) - v.currentTime;
      return 0;
    };
    const target = (p: PartyLink, v: HTMLVideoElement) => {
      const at = positionAt(p.play, p.now());
      return Number.isFinite(v.duration) ? Math.min(at, v.duration) : at;
    };
    const wantsPlay = (p: PartyLink, v: HTMLVideoElement) =>
      p.play.playing && p.now() >= p.play.at - 400 && !(Number.isFinite(v.duration) && target(p, v) >= v.duration - 0.3);
    const apply = (force = false) => {
      const p = partyRef.current, v = ref.current;
      if (!p || !v || !p.connected || v.readyState < 1 || Date.now() < holdUntil) return;
      const goal = target(p, v), drift = v.currentTime - goal;
      if (!wantsPlay(p, v)) {
        if (!v.paused) { ownPause = true; v.pause(); }
        if (Math.abs(drift) > 0.35 && !v.seeking) v.currentTime = goal;
        loadingAt = jumpedAt = 0;
        speed(v, p.play.rate);
        return;
      }
      if (v.paused && !v.ended)
        v.play().then(() => setBlocked(false)).catch((e) => { if (e?.name === "NotAllowedError") setBlocked(true); });
      const now = Date.now(), gap = Math.abs(drift);
      // A loading video is left alone: seeking it again only restarts the download.
      if (v.seeking || v.readyState < 3) {
        loadingAt ||= now;
        if (!force && now - loadingAt < 15000) return speed(v, p.play.rate);
      } else {
        // How long the last jump took to load tells how far ahead to aim next time.
        if (jumpedAt) lead = Math.min(4, Math.max(0.15, (now - jumpedAt) / 1000));
        if (loadingAt) steadyAt = now + 3000;
        loadingAt = jumpedAt = 0;
        if (!force && now < steadyAt) return speed(v, p.play.rate);
      }
      // Only large gaps jump, and repeated jumps are spaced further and further apart.
      const wait = Math.min(60000, 5000 * 2 ** Math.max(0, jumps - 1));
      if (gap > (force ? 0.8 : 4) && !v.seeking && (force || now - lastHard > wait)) {
        lastHard = jumpedAt = now;
        if (!force) jumps++;
        v.currentTime = goal + (v.paused ? 0 : lead * p.play.rate);
        return speed(v, p.play.rate);
      }
      if (gap < 0.2) nudging = false;
      else if (gap > 0.6) nudging = true;
      if (gap < 1 && now - lastHard > 30000) jumps = 0;
      // Speeding up with an almost empty buffer would stall the player.
      const factor = !nudging ? 1 : drift > 0 ? (gap > 2 ? 0.92 : 0.95) : ahead(v) > 3 ? (gap > 2 ? 1.08 : 1.05) : 1;
      speed(v, p.play.rate * factor);
    };
    const command = (type: string, pos?: number) => {
      const p = partyRef.current, v = ref.current;
      if (!p?.controls || !p.connected || !v) return;
      // Until the server confirms, the old room state must not undo this action.
      holdUntil = Date.now() + 1500;
      p.send({ t: type, pos: pos ?? v.currentTime, media: currentMedia(v) });
    };
    const currentMedia = (v: HTMLVideoElement) => v.closest<HTMLElement>("[data-party-media]")?.dataset.partyMedia;
    return {
      apply,
      confirmed: () => { holdUntil = 0; apply(true); },
      ended: () => command("ended", ref.current?.duration),
      // Scrubbing emits many values; only the settled position is sent.
      seek: (pos: number) => {
        if (!partyRef.current?.controls) return;
        holdUntil = Date.now() + 900;
        window.clearTimeout(seekTimer);
        seekTimer = window.setTimeout(() => { command("seek", pos); }, 250);
      },
      unblock: () => {
        setBlocked(false);
        holdUntil = 0;
        ref.current?.play().then(() => apply(true)).catch(() => setBlocked(true));
      },
      // Covers the player buttons, keyboard, picture-in-picture and media keys.
      played: () => {
        const p = partyRef.current;
        if (!p) return;
        if (!p.controls) return apply();
        if (!p.play.playing) command("play");
        else if (p.now() < p.play.at - 400) apply();
      },
      paused: () => {
        const p = partyRef.current, v = ref.current;
        // Pauses made while following the room are not commands.
        if (ownPause) return void (ownPause = false);
        // A hidden tab, a source change or the natural end is not a user pause.
        if (!p || !v || document.hidden || v.ended || v.seeking || v.readyState < 2) return;
        if (Number.isFinite(v.duration) && v.currentTime >= v.duration - 0.5) return;
        if (!p.controls) return void window.setTimeout(() => apply(), 150);
        if (p.play.playing && wantsPlay(p, v)) command("pause");
      },
      dispose: () => window.clearTimeout(seekTimer),
    };
  }, []);
  const active = !!partyRef.current;
  effect(() => {
    const v = ref.current;
    if (!active || !v) return;
    const ready = () => engine.apply(false);
    const visible = () => { if (!document.hidden) engine.apply(true); };
    v.addEventListener("play", engine.played);
    v.addEventListener("pause", engine.paused);
    v.addEventListener("canplay", ready);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(ready, 1000);
    return () => {
      v.removeEventListener("play", engine.played);
      v.removeEventListener("pause", engine.paused);
      v.removeEventListener("canplay", ready);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(timer);
      engine.dispose();
    };
  }, [active]);
  const play = partyRef.current?.play, connected = partyRef.current?.connected;
  effect(() => {
    if (!active) return;
    engine.confirmed();
    // Start exactly when the countdown of a new episode finishes.
    const wait = play && play.playing ? play.at - partyRef.current!.now() : 0;
    if (wait <= 0) return;
    const timer = window.setTimeout(() => engine.apply(true), wait + 30);
    return () => window.clearTimeout(timer);
  }, [play?.playing, play?.pos, play?.at, play?.rate, play?.ended, connected]);
  return Object.assign(engine, { blocked });
}

/* ----------------------------------------------------------- episode picker */

const episodeName = (kit: Kit, x: Row) =>
  x.movie ? kit.t("فیلم", "Movie", "فيلم")
    : (Number(x.season) > 1 ? kit.t("فصل ", "Season ", "الموسم ") + x.season + " · " : "") + kit.t("قسمت ", "Episode ", "الحلقة ") + x.ep;

/** One entry per episode, keeping every file of it so a preferred version works. */
function episodesOf(kit: Kit, show: Row) {
  const map = new Map<string, Row>();
  for (const x of show.entries.filter((e: Row) => e.kind === "video").map(kit.unpack)) {
    const key = x.season + ":" + x.ep;
    if (!map.has(key)) map.set(key, x);
  }
  return [...map.values()].sort((a, b) => a.season - b.season || a.ep - b.ep);
}

function Picker({ kit, initialShow, current, action, onPick }: {
  kit: Kit; initialShow?: string; current?: string; action: string; onPick: (mediaId: string) => void | Promise<void>;
}) {
  const { t, api } = kit;
  const [query, setQuery] = state(""),
    [shows, setShows] = state<Row[] | null>(null),
    [showId, setShow] = state(initialShow || ""),
    [show, setData] = state<Row | null>(null),
    [chosen, choose] = state(current || ""),
    [problem, fail] = state(""),
    [working, busy] = state(false);
  effect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      api("list" + (query.trim() ? "?q=" + encodeURIComponent(query.trim()) : ""))
        .then((rows) => { if (live) { setShows(rows); fail(""); } })
        .catch((e) => { if (live) fail(e.message); });
    }, query ? 300 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [query]);
  effect(() => {
    let live = true;
    setData(null);
    if (showId)
      api("show?id=" + encodeURIComponent(showId))
        .then((s) => { if (live) setData(s); })
        .catch((e) => { if (live) { fail(e.message); setShow(""); } });
    return () => { live = false; };
  }, [showId]);
  const episodes = useMemo(() => (show ? episodesOf(kit, show) : []), [show]);
  // A preselected file may be another version of the episode shown in the list.
  const selected = useMemo(() => {
    const file = show?.entries.find((x: Row) => x.id === chosen);
    return file ? episodes.find((x) => x.season === file.season && x.ep === file.ep)?.id : "";
  }, [show, chosen, episodes]);
  return (
    <div className="party-picker">
      {showId ? (
        <>
          <div className="party-picked">
            <button onClick={() => { setShow(""); choose(""); }}>← {t("انیمهٔ دیگر", "Other title", "عنوان آخر")}</button>
            {show && (
              <>
                {show.cover && <img src={show.cover} alt="" />}
                <strong dir="auto">{show.title || show.name}</strong>
              </>
            )}
          </div>
          {!show ? <p className="party-muted">…</p> : !episodes.length ? (
            <p className="party-muted">{t("قسمت قابل پخشی ندارد.", "No playable episodes.", "لا توجد حلقات.")}</p>
          ) : (
            <div className="party-episodes">
              {episodes.map((x) => (
                <button key={x.id} aria-pressed={selected === x.id} onClick={() => choose(x.id)}>
                  {episodeName(kit, { ...x, movie: show.movie })}
                </button>
              ))}
            </div>
          )}
          <button className="primary party-confirm" disabled={!selected || working} onClick={async () => {
            busy(true);
            try { await onPick(chosen); } catch (e: any) { kit.toast(e.message); } finally { busy(false); }
          }}>
            <kit.Icon name="play" /> {action}
          </button>
        </>
      ) : (
        <>
          <input type="search" dir="auto" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={80}
            aria-label={t("جست‌وجوی انیمه", "Search anime", "ابحث عن أنمي")}
            placeholder={t("جست‌وجو در انیمه‌های سایت…", "Search this site's anime…", "ابحث في أنمي الموقع…")} />
          {problem && <p className="party-muted" role="alert">{problem}</p>}
          {shows && !shows.length && <p className="party-muted">{t("چیزی پیدا نشد.", "Nothing found.", "لا نتائج.")}</p>}
          <div className="party-shows">
            {(shows || []).map((s) => (
              <button key={s.id} onClick={() => { setShow(s.id); choose(""); }}>
                {s.cover ? <img src={s.cover} alt="" loading="lazy" /> : <span className="party-noart" />}
                <span dir="auto">{s.title || s.name}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Dialog({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  effect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [close]);
  return (
    <div className="party-overlay" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="party-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="party-dialog-head">
          <h2>{title}</h2>
          <button onClick={close} aria-label="✕">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- lobby */

function CreateScreen({ kit }: { kit: Kit }) {
  const { t, api, go } = kit;
  const query = new URLSearchParams(location.search);
  const [mine, setMine] = state<Row | null | undefined>(undefined),
    [link, setLink] = state(""),
    [title, setTitle] = state("");
  effect(() => { api("party/mine").then((r) => setMine(r.room)).catch(() => setMine(null)); }, []);
  kit.usePageReady(mine !== undefined);
  const create = async (media: string) => {
    const { id } = await api("party/create", { media, title });
    try { sessionStorage.setItem("okima:party-invite", id); } catch {}
    go("/party/" + id);
  };
  return (
    <section className="party-home" dir={kit.lang === "en" ? "ltr" : "rtl"}>
      <div className="party-intro">
        <h1>{t("تماشای گروهی", "Watch together", "مشاهدة جماعية")}</h1>
        <p>{t("یک قسمت انتخاب کن، لینک را برای دوستانت بفرست و با هم ببینید. پخش، مکث و زیرنویس برای همه یکسان است.",
          "Pick an episode, send the link to friends and watch in sync with live chat.",
          "اختر حلقة وأرسل الرابط لأصدقائك وشاهدوا معًا مع دردشة مباشرة.")}</p>
      </div>
      {mine && (
        <div className="party-card party-mine">
          {mine.media.cover && <img src={mine.media.cover} alt="" />}
          <div>
            <small>{t("اتاق باز تو", "Your open room", "غرفتك المفتوحة")}</small>
            <strong dir="auto">{mine.title || mine.media.title}</strong>
            <span>{episodeName(kit, mine.media)} · {mine.online} {t("نفر آنلاین", "online", "متصل")}</span>
          </div>
          <a className="primary" href={"/party/" + mine.id}>{t("بازگشت به اتاق", "Return", "العودة")}</a>
        </div>
      )}
      <div className="party-card">
        <h2>{t("ساخت اتاق جدید", "New room", "غرفة جديدة")}</h2>
        {mine && <p className="party-muted">{t("با ساخت اتاق جدید، لینک اتاق قبلی منقضی می‌شود.", "A new room expires your previous link.", "إنشاء غرفة جديدة يلغي الرابط السابق.")}</p>}
        <label className="party-field">{t("اسم اتاق", "Room name", "اسم الغرفة")}
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} dir="auto" placeholder={t("مثلاً شب انیمه", "e.g. Anime night", "مثلاً سهرة أنمي")} />
        </label>
        <Picker kit={kit} initialShow={query.get("show") || ""} current={query.get("media") || ""}
          action={t("ساخت اتاق", "Create room", "إنشاء الغرفة")} onPick={create} />
      </div>
      <form className="party-card party-join" onSubmit={(e) => {
        e.preventDefault();
        const id = link.match(/[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/)?.[0];
        if (id) go("/party/" + id);
        else kit.toast(t("لینک دعوت معتبر نیست.", "Invalid invite link.", "رابط غير صالح."));
      }}>
        <h2>{t("دعوت شده‌ای؟", "Been invited?", "هل تلقيت دعوة؟")}</h2>
        <input dir="ltr" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…/party/…"
          aria-label={t("لینک دعوت", "Invite link", "رابط الدعوة")} />
        <button>{t("ورود", "Open", "فتح")}</button>
      </form>
    </section>
  );
}

function Notice({ kit, title, text }: { kit: Kit; title: string; text: string }) {
  kit.usePageReady(true);
  return (
    <section className="party-invite" dir={kit.lang === "en" ? "ltr" : "rtl"}>
      <div className="party-card">
        <h1>{title}</h1>
        <p>{text}</p>
        <a className="primary" href="/party">{kit.t("ساخت اتاق خودم", "Create my own room", "إنشاء غرفتي")}</a>
        <a href="/">{kit.t("صفحهٔ اصلی", "Home", "الرئيسية")}</a>
      </div>
    </section>
  );
}

const endings = (kit: Kit): Record<string, [string, string]> => {
  const { t } = kit;
  return {
    closed: [t("اتاق بسته شد", "Room closed", "أُغلقت الغرفة"), t("میزبان اتاق را بست و لینک منقضی شد.", "The host closed the room and the link expired.", "أغلق المضيف الغرفة وانتهى الرابط.")],
    expired: [t("لینک منقضی شده", "Link expired", "انتهى الرابط"), t("این اتاق دیگر وجود ندارد.", "This room no longer exists.", "هذه الغرفة لم تعد موجودة.")],
    kicked: [t("از اتاق حذف شدی", "You were removed", "تمت إزالتك"), t("میزبان دسترسی تو به این اتاق را برداشت.", "The host removed you from this room.", "أزالك المضيف من هذه الغرفة.")],
    locked: [t("اتاق قفل است", "Room is locked", "الغرفة مقفلة"), t("میزبان ورود افراد جدید را بسته است.", "The host is not accepting new people.", "المضيف لا يقبل أعضاء جدد.")],
    full: [t("اتاق پر است", "Room is full", "الغرفة ممتلئة"), t("ظرفیت اتاق تکمیل شده است.", "This room has reached capacity.", "اكتملت سعة الغرفة.")],
    replaced: [t("اتصال منتقل شد", "Connection moved", "انتقل الاتصال"), t("این اتاق در تب‌های زیادی باز شده است.", "This room is open in too many tabs.", "الغرفة مفتوحة في علامات كثيرة.")],
    "signed-out": [t("نشست تمام شد", "Signed out", "انتهت الجلسة"), t("دوباره وارد حساب شو.", "Please sign in again.", "سجّل الدخول مجددًا.")],
  };
};

/* -------------------------------------------------------------------- room */

/** A player error stays inside the player; chat and the room keep working. */
class PlayerGuard extends React.Component<{ message: string; retry: string; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? (
      <div className="party-wait" role="alert">
        <p>{this.props.message}</p>
        <button onClick={() => this.setState({ failed: false })}>{this.props.retry}</button>
      </div>
    ) : this.props.children;
  }
}

function Avatar({ room, pid, name }: { room: string; pid: string; name: string }) {
  const [bad, setBad] = state(false);
  const hue = parseInt(pid.slice(0, 4), 16) % 360;
  return (
    <span className="party-avatar" style={{ background: `hsl(${hue} 45% 32%)` }} aria-hidden="true">
      {bad ? (name || "?").slice(0, 1) : <img src={"/api/party/avatar?id=" + room + "&u=" + pid} alt="" onError={() => setBad(true)} />}
    </span>
  );
}

function useRoom(id: string, joined: boolean, onEnd: (reason: string) => void, name: string) {
  const [room, setRoom] = state<Row | null>(null),
    [you, setYou] = state<Row | null>(null),
    [chat, setChat] = state<Row[]>([]),
    [members, setMembers] = state<Row[]>([]),
    [banned, setBanned] = state<Row[]>([]),
    [connected, setConnected] = state(false),
    [event, setEvent] = state<Row | null>(null);
  const socket = useRef<WebSocket | null>(null),
    offset = useRef(0),
    clockBest = useRef({ rtt: Infinity, at: 0 }),
    pid = useRef(""),
    viewPatch = useRef<View>({}),
    viewTimer = useRef(0),
    media = useRef("");
  const send = useRef((message: Row) => {
    if (socket.current?.readyState === 1) socket.current.send(JSON.stringify(message));
  }).current;
  effect(() => {
    if (!joined) return;
    let live = true, attempts = 0, retry = 0, ping = 0, lastPong = 0;
    const open = () => {
      if (!live) return;
      const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/party/socket?id=" + id + "&name=" + encodeURIComponent(name));
      socket.current = ws;
      ws.onmessage = (e) => {
        let m: Row;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === "welcome") {
          attempts = 0;
          lastPong = Date.now();
          offset.current = m.now - Date.now();
          clockBest.current = { rtt: Infinity, at: 0 };
          pid.current = m.you.pid;
          media.current = m.room.media.id;
          setYou(m.you); setRoom(m.room); setChat(m.chat); setConnected(true);
          // A few early samples, taken before the video download fills the line.
          for (const delay of [0, 700, 1500]) window.setTimeout(() => send({ t: "ping", c: Date.now() }), delay);
        } else if (m.t === "pong") {
          lastPong = Date.now();
          const rtt = Date.now() - m.c, best = clockBest.current, old = Date.now() - best.at > 120000;
          // A delayed reply would shift the room clock and make the video jump.
          if (old || rtt <= best.rtt * 1.25 + 40) {
            offset.current = m.s - (m.c + Date.now()) / 2;
            clockBest.current = { rtt: old ? rtt : Math.min(best.rtt, rtt), at: Date.now() };
          }
        } else if (m.t === "state") {
          if (m.media === media.current) setRoom((r) => r && { ...r, play: m.play });
          if (m.action && m.by !== pid.current) setEvent({ ...m, key: Math.random() });
        } else if (m.t === "media") {
          media.current = m.media.id;
          setRoom((r) => r && { ...r, media: m.media, play: m.play, view: m.view });
        } else if (m.t === "view") {
          // My own change is already applied; an echo could undo a newer one.
          if (m.by !== pid.current) setRoom((r) => r && { ...r, view: m.view });
        } else if (m.t === "settings") setRoom((r) => r && { ...r, settings: m.settings, title: m.title });
        else if (m.t === "chat") setChat((c) => [...c.slice(-99), m.m]);
        else if (m.t === "deleted") setChat((c) => c.filter((x) => x.id !== m.id));
        else if (m.t === "members") { setMembers(m.list); if (m.banned) setBanned(m.banned); }
        else if (m.t === "react") setEvent({ ...m, key: Math.random() });
        else if (m.t === "error") setEvent({ t: "error", code: m.code, key: Math.random() });
        else if (m.t === "kicked") { live = false; onEnd("kicked"); }
        else if (m.t === "closed") { live = false; onEnd(m.reason === "expired" ? "expired" : "closed"); }
        else if (m.t === "refused") { live = false; onEnd(m.reason); }
      };
      ws.onclose = (e) => {
        if (socket.current === ws) setConnected(false);
        if (!live) return;
        const final: Record<number, string> = { 4001: "kicked", 4002: "closed", 4004: "full", 4005: "locked", 4006: "replaced" };
        if (final[e.code]) { live = false; return onEnd(final[e.code]); }
        attempts++;
        // A failed handshake hides the reason; ask over HTTP before retrying.
        fetch("/api/party/info?id=" + id, { cache: "no-store" }).then(async (r) => {
          if (!live) return;
          const info: Row = await r.json().catch(() => ({}));
          if (r.status === 404) { live = false; onEnd("expired"); }
          else if (r.status === 401) { live = false; onEnd("signed-out"); }
          else if (info.banned) { live = false; onEnd("kicked"); }
        }).catch(() => {});
        retry = window.setTimeout(open, Math.min(10000, 500 * 2 ** Math.min(attempts, 5)));
      };
    };
    open();
    ping = window.setInterval(() => {
      // A silently dead mobile connection is closed so it can be reopened.
      if (socket.current?.readyState === 1 && Date.now() - lastPong > 50000) socket.current.close();
      else send({ t: "ping", c: Date.now() });
    }, 20000);
    const wake = () => { if (!document.hidden) { send({ t: "ping", c: Date.now() }); send({ t: "sync" }); } };
    document.addEventListener("visibilitychange", wake);
    return () => {
      live = false;
      window.clearTimeout(retry);
      window.clearInterval(ping);
      window.clearTimeout(viewTimer.current);
      document.removeEventListener("visibilitychange", wake);
      socket.current?.close(1000);
    };
  }, [id, joined]);
  const publish = useRef((patch: View) => {
    setRoom((r) => r && { ...r, view: { ...(r.view || {}), ...patch } });
    Object.assign(viewPatch.current, patch);
    window.clearTimeout(viewTimer.current);
    viewTimer.current = window.setTimeout(() => {
      send({ t: "view", media: media.current, patch: viewPatch.current });
      viewPatch.current = {};
    }, 200);
  }).current;
  const uploadSub = useRef(async (kit: Kit, name: string, cues: Shared["cues"], done: (v: number) => void) => {
    const file = media.current;
    const r = await fetch("/api/party/subtitle?id=" + id, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ media: file, name, cues: cues.map((c) => ({ ...c, text: c.text.slice(0, 600) })) }),
    });
    if (!r.ok) return kit.toast(r.status === 413 || r.status === 400
      ? kit.t("این زیرنویس برای اشتراک خیلی بزرگ است.", "This subtitle is too large to share.", "ملف الترجمة كبير جدًا.")
      : kit.t("اشتراک زیرنویس انجام نشد.", "Could not share subtitles.", "تعذرت مشاركة الترجمة."));
    const { v } = await r.json() as Row;
    done(v);
    setRoom((x) => x && media.current === file ? { ...x, view: { ...(x.view || {}), subOn: true, sub: { type: "upload", value: String(v), name } } } : x);
    kit.toast(kit.t("زیرنویس برای همه نمایش داده شد.", "Subtitles shared with everyone.", "تمت مشاركة الترجمة."));
  }).current;
  const now = useRef(() => Date.now() + offset.current).current;
  return { room, you, chat, members, banned, connected, event, send, publish, uploadSub, now };
}

function Room({ kit, id, onEnd, name }: { kit: Kit; id: string; onEnd: (reason: string) => void; name: string }) {
  const { t, api, Watch } = kit;
  const r = useRoom(id, true, onEnd, name);
  const { room, you, chat, members, banned, connected, event, send } = r;
  const [show, setShow] = state<Row | null>(null),
    [tab, setTab] = state<"chat" | "people" | "room">("chat"),
    [invite, setInvite] = state(() => { try { return sessionStorage.getItem("okima:party-invite") === id; } catch { return false; } }),
    [picker, setPicker] = state(false),
    [closing, setClosing] = state(false),
    [ownQuality, setOwnQuality] = state(false),
    [localFile, chooseLocal] = state(""),
    [draft, setDraft] = state(""),
    [unread, setUnread] = state(0),
    [bubbles, setBubbles] = state<Row[]>([]),
    [floats, setFloats] = state<Row[]>([]),
    [clock, tick] = state(0);
  const feed = useRef<HTMLDivElement>(null),
    seen = useRef(0);
  const closeInvite = React.useCallback(() => { setInvite(false); try { sessionStorage.removeItem("okima:party-invite"); } catch {} }, []);
  const closePicker = React.useCallback(() => setPicker(false), []);
  const closeConfirm = React.useCallback(() => setClosing(false), []);
  kit.usePageReady(!!room);
  const showId = room?.media.show, mediaId = room?.media.id;
  effect(() => {
    if (!showId) return;
    let live = true, timer = 0;
    const load = () => api("show?id=" + encodeURIComponent(showId))
      .then((s) => { if (live) setShow(s); })
      .catch(() => { if (live) timer = window.setTimeout(load, 3000); });
    load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [showId, mediaId]);
  effect(() => chooseLocal(""), [mediaId]);
  // Re-render while an episode countdown is running.
  const countdown = room?.play.playing && room.play.at - r.now() > 400 ? Math.ceil((room.play.at - r.now()) / 1000) : 0;
  effect(() => {
    if (countdown <= 0) return;
    const timer = window.setTimeout(() => tick(clock + 1), 250);
    return () => window.clearTimeout(timer);
  }, [countdown, clock]);
  effect(() => {
    const last = chat[chat.length - 1];
    if (!last) return;
    const box = feed.current;
    if (box && (box.scrollHeight - box.scrollTop - box.clientHeight < 140 || last.pid === you?.pid || !seen.current)) box.scrollTop = box.scrollHeight;
    if (seen.current && last.id > seen.current && !last.sys && last.pid !== you?.pid) {
      if (tab !== "chat") setUnread((n) => n + 1);
      setBubbles((b) => [...b.slice(-2), last]);
      window.setTimeout(() => setBubbles((b) => b.filter((x) => x.id !== last.id)), 6000);
    }
    seen.current = Math.max(seen.current, last.id);
  }, [chat]);
  effect(() => { if (tab === "chat") { setUnread(0); if (feed.current) feed.current.scrollTop = feed.current.scrollHeight; } }, [tab]);
  effect(() => {
    if (!event) return;
    if (event.t === "react") {
      const item = { key: event.key, e: event.e, name: event.name, x: 8 + Math.random() * 40 };
      setFloats((f) => [...f.slice(-14), item]);
      window.setTimeout(() => setFloats((f) => f.filter((x) => x.key !== item.key)), 2600);
    } else if (event.t === "error") {
      kit.toast(event.code === "slow" ? t("کمی آهسته‌تر.", "Slow down a little.", "تمهّل قليلًا.")
        : event.code === "chat-off" ? t("میزبان گفتگو را بسته است.", "The host turned chat off.", "أوقف المضيف الدردشة.")
        : event.code === "media" ? t("این قسمت قابل پخش نیست.", "That episode can't be played.", "تعذر تشغيل الحلقة.")
        : t("فقط میزبان می‌تواند.", "Only the host can do that.", "للمضيف فقط."));
    } else {
      const verb = ({ play: t("پخش کرد", "started playback", "شغّل"), pause: t("متوقف کرد", "paused", "أوقف مؤقتًا"),
        seek: t("جابه‌جا کرد", "jumped", "قدّم"), rate: t("سرعت را تغییر داد", "changed speed", "غيّر السرعة") } as Row)[event.action];
      if (verb) kit.toast((event.name || t("عضو", "Member", "عضو")) + " " + verb);
    }
  }, [event?.key]);

  const list = useMemo(() => (show && show.id === showId ? show.entries.filter((x: Row) => x.kind === "video").map(kit.unpack) : []), [show, showId]);
  const roomFile = list.find((x: Row) => x.id === mediaId);
  const file = (ownQuality && room?.settings.control !== "all" && !you?.host && list.find((x: Row) => x.id === localFile && x.season === roomFile?.season && x.ep === roomFile?.ep)) || roomFile;
  const sorted = useMemo(() => (show ? episodesOf(kit, show) : []), [show]);
  const nextEpisode = roomFile && sorted.find((x) => x.season > roomFile.season || (x.season === roomFile.season && x.ep > roomFile.ep));
  const displayName = (x: Row) => x.name || t("عضو ", "Member ", "عضو ") + String(x.pid).slice(0, 4);

  if (!room || !you) return <div className="party-wait" role="status">{t("در حال ورود به اتاق…", "Joining the room…", "جارٍ الانضمام…")}</div>;
  const isHost = !!you.host, controls = isHost || room.settings.control === "all";
  const media = room.media;
  const systemText = (m: Row) => {
    const name = displayName(m);
    if (m.sys === "join") return name + " " + t("وارد اتاق شد", "joined", "انضم");
    if (m.sys === "kick") return name + " " + t("از اتاق حذف شد", "was removed", "تمت إزالته");
    if (m.sys === "subtitle") return name + " " + t("زیرنویس اضافه کرد", "added subtitles", "أضاف ترجمة");
    return t("در حال پخش: ", "Now playing: ", "يُعرض الآن: ") + m.title + " · " + episodeName(kit, m);
  };
  const overlay = (
    <>
      <div className="party-bubbles" aria-hidden="true">
        {bubbles.map((m) => <p key={m.id} dir="auto"><b>{displayName(m)}</b> {m.text}</p>)}
      </div>
      <div className="party-floats" aria-hidden="true">
        {floats.map((f) => <span key={f.key} style={{ left: f.x + "%" }}>{f.e}</span>)}
      </div>
      {countdown > 0 && <div className="party-count" role="status">{countdown}</div>}
      {!connected && <div className="party-count party-reconnect" role="status">{t("در حال اتصال دوباره…", "Reconnecting…", "إعادة الاتصال…")}</div>}
    </>
  );
  const link: PartyLink = {
    pid: you.pid, isHost, controls, connected, play: room.play, view: room.view, ownQuality, overlay,
    now: r.now, send, publish: r.publish,
    uploadSub: (name, cues, done) => r.uploadSub(kit, name, cues, done),
    fetchSub: async () => {
      const res = await fetch("/api/party/subtitle?id=" + id, { cache: "no-store" });
      if (!res.ok) throw Error("subtitle");
      return res.json() as Promise<Shared>;
    },
    setOwnQuality: (v) => { setOwnQuality(v); if (!v) chooseLocal(""); },
    chooseLocal,
  };
  const url = location.origin + "/party/" + id;
  const inviteText = t("بیا با هم ببینیم: ", "Watch with me: ", "شاهد معي: ") + media.title + " · " + episodeName(kit, media);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); kit.toast(t("لینک دعوت کپی شد.", "Invite link copied.", "تم نسخ الرابط.")); }
    catch { window.prompt(t("کپی لینک", "Copy link", "انسخ الرابط"), url); }
  };
  const share = async () => {
    try {
      if (await kit.telegramShare(id, inviteText)) return;
      if (navigator.share) await navigator.share({ title: "Okima", text: inviteText, url });
      else await copy();
    } catch (e: any) { if (e?.name !== "AbortError") await copy(); }
  };
  return (
    <div className="party-room" dir={kit.lang === "en" ? "ltr" : "rtl"}>
      <div className="party-bar">
        <div className="party-title">
          {media.cover && <img src={media.cover} alt="" />}
          <i className={connected ? "on" : ""} />
          <div>
            <h1 dir="auto">{room.title || media.title}</h1>
            <small>{room.title ? media.title + " · " : ""}{episodeName(kit, media)} · {members.length} {t("آنلاین", "online", "متصل")} · {isHost ? t("تو میزبانی", "You are the host", "أنت المضيف") : controls ? t("همه کنترل دارند", "Everyone controls", "الجميع يتحكم") : t("میزبان کنترل می‌کند", "Host controls", "المضيف يتحكم")}</small>
          </div>
        </div>
        <div className="party-actions">
          <button className="primary" onClick={() => setInvite(true)}>＋ {t("دعوت", "Invite", "دعوة")}</button>
          {isHost && <button onClick={() => setPicker(true)}>{t("تغییر قسمت", "Change episode", "تغيير الحلقة")}</button>}
          {isHost
            ? <button className="party-danger" onClick={() => setClosing(true)}>{t("بستن اتاق", "Close room", "إغلاق الغرفة")}</button>
            : <a className="party-danger" href="/party">{t("خروج", "Leave", "مغادرة")}</a>}
        </div>
      </div>

      <div className="party-main">
        <section className="party-video" data-party-media={media.id}>
          {file && show ? <PlayerGuard key={file.id} message={t("پخش‌کننده خطا داد.", "The player hit an error.", "حدث خطأ في المشغل.")} retry={t("تلاش دوباره", "Try again", "أعد المحاولة")}><Watch s={show} m={file} list={list} party={link} /></PlayerGuard>
            : <div className="party-wait">{t("در حال آماده‌سازی ویدیو…", "Preparing video…", "جارٍ تجهيز الفيديو…")}</div>}
          <div className="party-reactions" dir="ltr">
            {["❤️", "😂", "😮", "😢", "🔥", "👏"].map((e) => (
              <button key={e} onClick={() => send({ t: "react", e })} aria-label={e}>{e}</button>
            ))}
          </div>
          {room.play.ended && (
            <div className="party-card party-ended" role="status">
              <strong>{t("این قسمت تمام شد", "Episode finished", "انتهت الحلقة")}</strong>
              {isHost ? (
                <div className="party-actions">
                  {nextEpisode && (
                    <button className="primary" onClick={() => send({ t: "media", id: nextEpisode.id })}>
                      <kit.Icon name="play" /> {t("پخش بعدی: ", "Play next: ", "التالي: ")}{episodeName(kit, { ...nextEpisode, movie: media.movie })}
                    </button>
                  )}
                  <button onClick={() => setPicker(true)}>{t("جست‌وجوی قسمت یا انیمهٔ دیگر", "Search another", "ابحث عن آخر")}</button>
                  <button className="party-danger" onClick={() => setClosing(true)}>{t("بستن اتاق", "Close room", "إغلاق الغرفة")}</button>
                </div>
              ) : <span className="party-muted">{t("منتظر انتخاب میزبان باش…", "Waiting for the host…", "بانتظار المضيف…")}</span>}
            </div>
          )}
        </section>

        <aside className="party-side">
          <div className="party-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "chat"} onClick={() => setTab("chat")}>{t("گفتگو", "Chat", "الدردشة")}{unread > 0 && <em>{unread}</em>}</button>
            <button role="tab" aria-selected={tab === "people"} onClick={() => setTab("people")}>{t("اعضا", "People", "الأعضاء")} <span>{members.length}</span></button>
            {isHost && <button role="tab" aria-selected={tab === "room"} onClick={() => setTab("room")}>{t("مدیریت", "Manage", "الإدارة")}</button>}
          </div>
          <div className="party-feed" ref={feed} hidden={tab !== "chat"} aria-live="polite">
            {!chat.length && <p className="party-muted">{t("هنوز پیامی نیست. سلام کن! 👋", "No messages yet. Say hi! 👋", "لا رسائل بعد. ألقِ التحية! 👋")}</p>}
            {chat.map((m) => m.sys ? <p key={m.id} className="party-system" dir="auto">{systemText(m)}</p> : (
              <article key={m.id} className={m.pid === you.pid ? "mine" : ""}>
                <Avatar room={id} pid={m.pid} name={displayName(m)} />
                <div>
                  <small><b dir="auto">{displayName(m)}</b>{m.host && " 👑"} <time>{new Date(m.at).toLocaleTimeString(kit.lang === "fa" ? "fa-IR" : kit.lang, { hour: "2-digit", minute: "2-digit" })}</time></small>
                  <p dir="auto">{m.text}</p>
                </div>
                {isHost && <button className="party-remove" aria-label={t("حذف پیام", "Delete message", "حذف الرسالة")} onClick={() => send({ t: "delete", id: m.id })}>✕</button>}
              </article>
            ))}
          </div>
          {tab === "chat" && (
            <form className="party-compose" onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim() || !connected) return;
              send({ t: "chat", text: draft.trim() });
              setDraft("");
            }}>
              <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} dir="auto" autoComplete="off" enterKeyHint="send"
                disabled={!room.settings.chat && !isHost}
                placeholder={room.settings.chat || isHost ? t("پیام بنویس…", "Message…", "اكتب رسالة…") : t("گفتگو بسته است", "Chat is off", "الدردشة متوقفة")}
                aria-label={t("پیام", "Message", "رسالة")} />
              <button className="primary" disabled={!connected || !draft.trim()}>{t("ارسال", "Send", "إرسال")}</button>
            </form>
          )}
          {tab === "people" && (
            <div className="party-people">
              {members.map((x) => (
                <div key={x.pid}>
                  <Avatar room={id} pid={x.pid} name={displayName(x)} />
                  <span dir="auto">{displayName(x)}{x.pid === you.pid && " (" + t("تو", "you", "أنت") + ")"}</span>
                  {x.host ? <em>👑 {t("میزبان", "Host", "المضيف")}</em>
                    : isHost && <button className="party-danger" onClick={() => send({ t: "kick", pid: x.pid })}>{t("اخراج", "Kick", "طرد")}</button>}
                </div>
              ))}
              {isHost && banned.length > 0 && (
                <>
                  <h3>{t("اخراج‌شده‌ها", "Removed", "المطرودون")}</h3>
                  {banned.map((x) => (
                    <div key={x.pid}>
                      <span dir="auto">{displayName(x)}</span>
                      <button onClick={() => send({ t: "unban", pid: x.pid })}>{t("اجازهٔ ورود", "Allow back", "السماح")}</button>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
          {tab === "room" && isHost && (
            <div className="party-manage">
              <form className="party-rename" key={room.title} onSubmit={(e) => {
                e.preventDefault();
                send({ t: "settings", title: (e.currentTarget.elements.namedItem("title") as HTMLInputElement).value });
              }}>
                <input name="title" defaultValue={room.title || ""} maxLength={60} dir="auto" aria-label={t("اسم اتاق", "Room name", "اسم الغرفة")} placeholder={t("اسم اتاق", "Room name", "اسم الغرفة")} />
                <button>{t("ذخیره", "Save", "حفظ")}</button>
              </form>
              <label className="party-check">
                <input type="checkbox" checked={room.settings.control === "all"} onChange={(e) => send({ t: "settings", control: e.target.checked ? "all" : "host" })} />
                {t("همه بتوانند پخش و مکث کنند", "Everyone can control playback", "يمكن للجميع التحكم")}
              </label>
              <label className="party-check">
                <input type="checkbox" checked={room.settings.locked} onChange={(e) => send({ t: "settings", locked: e.target.checked })} />
                {t("قفل اتاق (فرد جدید وارد نشود)", "Lock room (no newcomers)", "قفل الغرفة")}
              </label>
              <label className="party-check">
                <input type="checkbox" checked={room.settings.chat} onChange={(e) => send({ t: "settings", chat: e.target.checked })} />
                {t("اعضا بتوانند پیام بدهند", "Members can chat", "يمكن للأعضاء الدردشة")}
              </label>
              <p className="party-muted">{t("لینک تا ", "The link expires at ", "ينتهي الرابط في ")}{new Date(room.expires).toLocaleString(kit.lang === "fa" ? "fa-IR" : kit.lang, { weekday: "short", hour: "2-digit", minute: "2-digit" })}{t(" یا تا بستن اتاق معتبر است.", " or when you close the room.", " أو عند إغلاق الغرفة.")}</p>
              <button className="party-danger" onClick={() => setClosing(true)}>{t("بستن اتاق و باطل کردن لینک", "Close room and expire link", "إغلاق الغرفة وإلغاء الرابط")}</button>
            </div>
          )}
        </aside>
      </div>

      {invite && (
        <Dialog title={t("دعوت دوستان", "Invite friends", "دعوة الأصدقاء")} close={closeInvite}>
          <p className="party-muted">{t("هر کسی این لینک را داشته باشد و دعوت را قبول کند وارد اتاق می‌شود.", "Anyone with this link who accepts can join.", "يمكن لمن يملك الرابط الانضمام.")}</p>
          <input className="party-link" readOnly dir="ltr" value={url} onFocus={(e) => e.target.select()} aria-label={t("لینک دعوت", "Invite link", "رابط الدعوة")} />
          <div className="party-actions">
            <button className="primary" onClick={copy}>{t("کپی لینک", "Copy link", "نسخ")}</button>
            <button onClick={share}>{t("ارسال…", "Share…", "مشاركة…")}</button>
            <a href={"https://t.me/share/url?url=" + encodeURIComponent(url) + "&text=" + encodeURIComponent(inviteText)} target="_blank" rel="noopener noreferrer">Telegram</a>
          </div>
        </Dialog>
      )}
      {picker && isHost && (
        <Dialog title={t("انتخاب قسمت بعدی", "Choose what's next", "اختر التالي")} close={closePicker}>
          <Picker kit={kit} initialShow={media.show} current={nextEpisode?.id || media.id}
            action={t("پخش برای همه", "Play for everyone", "تشغيل للجميع")}
            onPick={(next) => { send({ t: "media", id: next }); setPicker(false); }} />
        </Dialog>
      )}
      {closing && (
        <Dialog title={t("اتاق بسته شود؟", "Close this room?", "إغلاق الغرفة؟")} close={closeConfirm}>
          <p>{t("همهٔ اعضا خارج می‌شوند و لینک دعوت برای همیشه منقضی می‌شود.", "Everyone leaves and the link expires for good.", "سيغادر الجميع وينتهي الرابط.")}</p>
          <div className="party-actions">
            <button className="party-danger" onClick={() => send({ t: "close" })}>{t("بله، ببند", "Yes, close", "نعم، أغلق")}</button>
            <button onClick={closeConfirm}>{t("انصراف", "Cancel", "إلغاء")}</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** Invitation screen: nobody enters (or starts audio) without accepting. */
function Invitation({ kit, id }: { kit: Kit; id: string }) {
  const { t } = kit;
  const [info, setInfo] = state<Row | null>(null),
    [joined, join] = state(false),
    [ended, end] = state(""),
    [typed, setTyped] = state<string | null>(() => { try { return localStorage.getItem("okima:party-name"); } catch { return null; } });
  const name: string = typed ?? info?.name ?? "";
  effect(() => {
    let live = true;
    fetch("/api/party/info?id=" + encodeURIComponent(id), { cache: "no-store" })
      .then(async (r) => {
        const data: Row = await r.json().catch(() => ({}));
        if (!live) return;
        if (r.status === 404) end("expired");
        else if (!r.ok) setInfo({ failure: t("دریافت دعوت‌نامه ناموفق بود.", "Could not load the invitation.", "تعذر تحميل الدعوة."), retry: () => location.reload() });
        else if (data.banned) end("kicked");
        else if (data.locked) end("locked");
        else if (data.full) end("full");
        else setInfo(data);
      })
      .catch(() => { if (live) setInfo({ failure: t("ارتباط با سرور برقرار نشد.", "Could not connect.", "تعذر الاتصال."), retry: () => location.reload() }); });
    return () => { live = false; };
  }, [id]);
  kit.usePageReady(!!info);
  if (ended) {
    const [title, text] = endings(kit)[ended] || endings(kit).closed;
    return <Notice kit={kit} title={title} text={text} />;
  }
  if (!info || info.failure) return <kit.Loading v={info} />;
  if (joined) return <Room kit={kit} id={id} onEnd={end} name={name.trim()} />;
  return (
    <section className="party-invite" dir={kit.lang === "en" ? "ltr" : "rtl"}>
      <div className="party-card">
        {info.media.cover && <img src={info.media.cover} alt="" />}
        <small>{info.isHost ? t("اتاق تو آماده است", "Your room is ready", "غرفتك جاهزة")
          : (info.host || t("یک دوست", "A friend", "صديق")) + " " + t("تو را به تماشای گروهی دعوت کرده", "invited you to watch together", "يدعوك للمشاهدة معًا")}</small>
        <h1 dir="auto">{info.title || info.media.title}</h1>
        <p>{info.title ? info.media.title + " · " : ""}{episodeName(kit, info.media)} · {info.online} {t("نفر آنلاین", "online", "متصل")}</p>
        <form onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          try { localStorage.setItem("okima:party-name", name.trim()); } catch {}
          join(true);
        }}>
          <label className="party-field">{t("اسم تو در اتاق", "Your name in the room", "اسمك في الغرفة")}
            <input value={name} onChange={(e) => setTyped(e.target.value)} maxLength={40} required dir="auto" autoComplete="nickname" />
          </label>
          {info.name && info.name !== name && <button type="button" onClick={() => setTyped(info.name)}>{t("استفاده از اسم حساب: ", "Use account name: ", "استخدم اسم الحساب: ")}{info.name}</button>}
          <button className="primary" disabled={!name.trim()}>
          <kit.Icon name="play" /> {info.isHost ? t("ورود به اتاق", "Enter room", "دخول الغرفة") : t("قبول دعوت و ورود", "Accept and join", "قبول الدعوة")}
        </button>
        </form>
        <a href={info.isHost ? "/party" : "/"}>{info.isHost ? t("بازگشت", "Back", "رجوع") : t("رد کردن", "Decline", "رفض")}</a>
      </div>
    </section>
  );
}

export default function PartyPage({ id, kit }: { id: string; kit: Kit }) {
  return id ? <Invitation kit={kit} id={id} /> : <CreateScreen kit={kit} />;
}
