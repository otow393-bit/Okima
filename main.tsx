import React, { useState as state, useEffect as effect, useRef } from "react";
import { createRoot } from "react-dom/client";
import type Hls from "hls.js";
import "./style.css";
type Row = Record<string, any>;
const path = location.pathname.split("/"),
  page = path[1],
  id = path[2],
  params = new URLSearchParams(location.search);
let me: Row = {},
  lang = page === "admin" ? "fa" : localStorage.getItem("language") || "fa";
const t = (fa: string, en: string, ar: string) =>
  lang === "en" ? en : lang === "ar" ? ar : fa;
document.documentElement.dir = lang === "en" ? "ltr" : "rtl";
document.documentElement.lang = lang;
const error = t(
  "درخواست انجام نشد. اتصال و دسترسی را بررسی کن.",
  "Request failed. Check access.",
  "تعذر الاتصال",
);
function toast(msg: string) {
  const el = document.getElementById("notice");
  if (el) {
    el.innerText = msg;
    setTimeout(() => {
      if (el.innerText === msg) el.innerText = "";
    }, 4200);
  }
}
async function api(route: string, body?: any) {
  const r = await fetch(
    "/api/" + route,
    body === undefined
      ? {}
      : body instanceof File
        ? { method: "POST", body }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
  );
  if (r.status === 503 && route === "admin/translate")
    throw Error("برای ترجمه، ابتدا Workers AI را در کلادفلر فعال کن.");
  if (r.status === 413 && route === "admin/image")
    throw Error("حجم تصویر باید حداکثر ۱٫۲ مگابایت باشد.");
  if (!r.ok)
    throw Error(
      r.status === 429
        ? t(
            "کمی صبر کن و دوباره امتحان کن.",
            "Please wait and try again.",
            "انتظر قليلًا ثم حاول مجددًا.",
          )
        : error + " (" + r.status + ")",
    );
  return r.json();
}
window.addEventListener("unhandledrejection", (e) => toast(e.reason.message));
const go = (url: string) => location.assign(url);
function useLoad(url: string) {
  const [v, set] = state<any>(null),
    [n, refresh] = state(0);
  effect(() => {
    let live = true;
    set(null);
    if (url)
      api(url)
        .then((x) => {
          if (live) set(x);
        })
        .catch((e) => {
          if (live) set({ failure: e.message });
        });
    return () => {
      live = false;
    };
  }, [url, n]);
  return [v, () => refresh(n + 1)];
}
function Loading({ v }: any) {
  return v?.failure ? (
    <button onClick={() => location.reload()}>{v.failure} ↻</button>
  ) : (
    <div
      className="loading"
      role="status"
      aria-label={t("در حال بارگذاری", "Loading", "جارٍ التحميل")}
    />
  );
}
const title = (v: Row) => v.title || v.name;
const line = (v: Row) =>
  [
    v.year,
    v.studio,
    v.score ? "★ " + v.score : "",
    Array.isArray(v.genres)
      ? v.genres.join(lang === "en" ? ", " : "، ")
      : String(v.genres || v.info || ""),
  ]
    .filter(Boolean)
    .join("  ·  ");
function Art({ src, hero = false }: any) {
  const [bad, set] = state("");
  return src && bad !== src ? (
    <img
      className={hero ? "wide" : "poster"}
      alt=""
      loading={hero ? "eager" : "lazy"}
      src={src}
      onError={() => set(src)}
    />
  ) : (
    <div className={hero ? "wide blank" : "poster blank"}>O</div>
  );
}
function Cards({ list, grid = false }: any) {
  return (
    <div className={grid ? "grid" : "rail"}>
      {list.map((s: Row) => (
        <a className="card" key={s.id} href={"/anime/" + s.id}>
          <Art src={s.cover} />
          {s.progress > 0 && <progress value={s.progress} max="1" />}
          <strong dir="auto">{title(s)}</strong>
          <small>
            {s.year}{" "}
            {s.movie
              ? t("فیلم", "Movie", "فيلم")
              : t("سریال", "Series", "مسلسل")}{" "}
            {s.score ? " · ★ " + s.score : ""}
          </small>
        </a>
      ))}
    </div>
  );
}
function History({ alerts = false, short = false }) {
  const [rows] = useLoad(alerts ? "alerts" : "history");
  if (!rows || rows.failure) return <Loading v={rows} />;
  const list = short
    ? rows.filter((x: Row) => x.pos / x.duration < 0.96)
    : rows;
  return list.length ? (
    <>
      <h2>
        {alerts
          ? t("قسمت‌های جدید فهرست من", "New episodes", "أحدث الحلقات")
          : short
            ? t("ادامهٔ تماشا", "Continue watching", "متابعة المشاهدة")
            : t("تاریخچه", "History", "السجل")}
      </h2>
      <div className={short ? "rail" : "stack"}>
        {list.map((x: Row, i: number) => (
          <a
            className="box"
            key={i}
            href={
              alerts ? "/anime/" + x.show : "/watch/" + x.show + "/" + x.media
            }
          >
            <bdi>{x.title}</bdi> · {t("فصل", "Season", "الموسم")} {x.season} ·{" "}
            {t("قسمت", "Episode", "الحلقة")} {x.ep}
            {!alerts && <progress max={x.duration} value={x.pos} />}
          </a>
        ))}
      </div>
    </>
  ) : short ? null : (
    <p>{t("هنوز موردی ثبت نشده است.", "Nothing here yet", "لا توجد نتائج")}</p>
  );
}
function HomeResume({catalog}:{catalog:Row[]}) {
  const [rows]=useLoad("history");
  const list=Array.isArray(rows)?rows.filter((x:Row)=>x.duration>0&&x.pos/x.duration<.96):[];
  if(!list.length)return null;
  return <section className="home-shelf"><h2>{t("ادامه تماشا","Continue watching","متابعة المشاهدة")}</h2><div className="home-resume-grid">{list.map((x:Row,i:number)=>{const show=catalog.find(r=>r.id===x.show);return <a className="home-resume" key={i} href={"/watch/"+x.show+"/"+x.media}><div className="home-resume-art"><Art hero src={show?.banner||x.cover||show?.cover}/><span><PlayerIcon name="play"/></span></div><div className="home-resume-copy"><strong dir="auto">{x.title|| (show?title(show):"")}</strong><small>{t("فصل","Season","الموسم")} {x.season} · {t("قسمت","Episode","الحلقة")} {x.ep}</small><progress max={x.duration} value={x.pos}/></div></a>})}</div></section>;
}
function Home() {
  const [rows] = useLoad("list"),
    [series] = useLoad("list?movie=0&sort=score"),
    [movies] = useLoad("list?movie=1&sort=score"),
    [recent] = useLoad("list?sort=latest"),
    [popular] = useLoad("list?sort=popular"),
    [i, slide] = state(0);
  if (!rows || rows.failure) return <Loading v={rows} />;
  const hero = rows.filter((r: Row) => r.featured),
    pool = hero.length ? hero : rows.slice(0, 5),
    v = pool[i];
  if (!v)
    return (
      <h2>
        {t(
          "هنوز اثری منتشر نشده است.",
          "No titles have been published yet.",
          "لم يُنشر أي عمل بعد.",
        )}
      </h2>
    );
  return (
    <div className="home-page">
      <section className="hero home-feature">
        <div className="home-art"><Art hero src={v.banner || v.cover} /></div>
        <div className="home-copy">
          <span className="home-kicker">{t("پیشنهاد اوکیما", "Featured", "مختارات أوكيما")}</span>
          <h1 dir="auto">{title(v)}</h1>
          <div className="home-meta">{v.year && <span>{v.year}</span>}{v.score && <span>★ {v.score}</span>}<span>{v.movie ? t("فیلم","Movie","فيلم") : t("سریال","Series","مسلسل")}</span></div>
          <p dir="auto">{v.desc}</p>
          <a className="primary home-watch" href={"/anime/" + v.id}><PlayerIcon name="play"/>{t("مشاهده اثر", "Watch now", "شاهد الآن")}</a>
          {pool.length > 1 && <div className="dots">{pool.map((_:any,j:number)=><button aria-label={"slide " + (j+1)} aria-pressed={j===i} key={j} onClick={()=>slide(j)} className={j===i?"active":""}/>)}</div>}
        </div>
      </section>
      <HomeResume catalog={rows}/>
      {[
        [t("تازه‌ها", "Latest", "الأحدث"), recent],
        [t("محبوب‌ترین‌ها", "Popular", "الأكثر مشاهدة"), popular],
        [t("فیلم‌های سینمایی", "Movies", "أفلام"), movies],
        [t("سریال‌ها", "Series", "مسلسلات"), series],
      ].map(([label,list])=>Array.isArray(list)&&list.length>0&&<section className="home-shelf" key={label}><h2>{label}</h2><Cards list={list}/></section>)}
    </div>
  );

}
const statuses = {
  FINISHED: t("پایان‌یافته", "Finished", "مكتمل"),
  RELEASING: t("در حال پخش", "Airing", "يُعرض حاليًا"),
  NOT_YET_RELEASED: t("به‌زودی", "Upcoming", "قريبًا"),
  HIATUS: t("توقف موقت", "On hiatus", "متوقف مؤقتًا"),
  CANCELLED: t("لغوشده", "Cancelled", "ملغى"),
};
function Catalog() {
  const initial = new URLSearchParams(params);
  if (!initial.has("sort")) initial.set("sort", "latest");
  const [query, set] = state(initial.toString()),
    [rows, update] = state<Row[]>([]),
    [more, next] = state(false),
    [busy, loading] = state(false);
  const [terms, save] = state<string[]>(() => {
    try {
      const list = JSON.parse(localStorage.getItem("terms") || "[]");
      return Array.isArray(list)
        ? list.filter((x) => typeof x === "string").slice(0, 8)
        : [];
    } catch {
      return [];
    }
  });
  const seq = useRef(0);
  async function load(start: number) {
    const ticket = ++seq.current;
    loading(true);
    try {
      const list = await api("list?" + query + "&offset=" + start);
      if (ticket === seq.current) {
        update(start ? [...rows, ...list] : list);
        next(list.length === 24);
      }
    } finally {
      if (ticket === seq.current) loading(false);
    }
  }
  effect(() => {
    seq.current++;
    const timer = setTimeout(() => load(0), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const filters = {
    q: t("جست‌وجو", "Search", "بحث"),
    genres: t("ژانر", "Genre", "النوع"),
    year: t("سال", "Year", "السنة"),
    quality: t("کیفیت", "Quality", "الجودة"),
    lang: t("زبان", "Language", "اللغة"),
    collection: t("مجموعه", "Collection", "المجموعة"),
  };
  return (
    <>
      <h2>
        {params.has("saved")
          ? t("فهرست من", "My list", "قائمتي")
          : t("کاوش در آرشیو", "Explore", "استكشف")}
      </h2>
      <form
        className="flex"
        onChange={(e) => {
          const p = new URLSearchParams(new FormData(e.currentTarget) as any);
          for (const k of Array.from(p.keys())) if (!p.get(k)) p.delete(k);
          history.replaceState(null, "", "?" + p);
          set(p.toString());
        }}
        onSubmit={(e) => {
          e.preventDefault();
          let term = new URLSearchParams(query).get("q");
          if (term) {
            let items = Array.from(new Set([term, ...terms])).slice(0, 8);
            save(items);
            localStorage.setItem("terms", JSON.stringify(items));
          }
        }}
      >
        {params.has("saved") && <input type="hidden" name="saved" value="1" />}
        {Object.entries(filters).map(([k, v]) => (
          <input
            key={k}
            name={k}
            aria-label={v}
            defaultValue={params.get(k) || ""}
            placeholder={v}
            list={k === "q" ? "suggest" : undefined}
          />
        ))}
        <datalist id="suggest">
          {[...terms, ...rows.map(title)].map((v, i) => (
            <option key={i} value={v} />
          ))}
        </datalist>
        <select
          aria-label={t("نوع اثر", "Format", "نوع العمل")}
          name="movie"
          defaultValue={params.get("movie") || ""}
        >
          <option value="">{t("همه", "All", "الكل")}</option>
          <option value="0">{t("سریال", "Series", "مسلسل")}</option>
          <option value="1">{t("فیلم", "Movie", "فيلم")}</option>
        </select>
        <select
          aria-label={t("وضعیت پخش", "Status", "حالة العرض")}
          name="status"
          defaultValue={params.get("status") || ""}
        >
          <option value="">{t("وضعیت", "Status", "الحالة")}</option>
          {Object.entries(statuses).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label={t("مرتب‌سازی", "Sort by", "ترتيب حسب")}
          name="sort"
          defaultValue={params.get("sort") || ""}
        >
          <option value="latest">{t("تازه‌ها", "Latest", "الأحدث")}</option>
          <option value="name">
            {t("به‌ترتیب حروف الفبا", "A–Z", "أبجديًا")}
          </option>
          <option value="score">{t("امتیاز", "Rating", "التقييم")}</option>
          <option value="popular">{t("محبوب", "Popular", "رائج")}</option>
        </select>
        <button>{t("جست‌وجو", "Search", "بحث")}</button>
      </form>
      <div className="flex">
        {terms.map((v) => (
          <a key={v} href={"/browse?q=" + encodeURIComponent(v)}>
            {v}
          </a>
        ))}
        {!!terms.length && (
          <button
            onClick={() => {
              localStorage.removeItem("terms");
              save([]);
            }}
          >
            {t(
              "پاک کردن سابقهٔ جست‌وجو",
              "Clear search history",
              "مسح سجل البحث",
            )}
          </button>
        )}
      </div>
      <Cards list={rows} grid />
      {busy ? (
        <Loading />
      ) : more ? (
        <button onClick={() => load(rows.length)}>
          {t("بیشتر", "More", "المزيد")}
        </button>
      ) : (
        !rows.length && (
          <p>{t("نتیجه‌ای پیدا نشد.", "No matches", "لا توجد نتائج")}</p>
        )
      )}
    </>
  );
}
function PlayerIcon({name}:{name:string}){const paths:Record<string,string>={play:"M8 5l12 7-12 7Z",pause:"M9 5v14M15 5v14",back:"M8 3 3 8l5 4M3 8h9a8 8 0 1 1-7 12",forward:"m16 3 5 5-5 4m5-4h-9a8 8 0 1 0 7 12",full:"M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5",volume:"M3 9h4l5-4v14l-5-4H3Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",mute:"M3 9h4l5-4v14l-5-4H3Zm13 0 6 6m0-6-6 6",upload:"M3 7h7l2 2h9v11H3ZM12 12v6m-3-3h6"};return <svg viewBox="0 0 24 24" fill={name==="play"?"currentColor":"none"} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/>{(name==="back"||name==="forward")&&<text x="12" y="17" textAnchor="middle" fontSize="7" stroke="none" fill="currentColor">10</text>}</svg>}
function decodeSubtitle(buffer:ArrayBuffer, encoding="auto"):string {
  const b=new Uint8Array(buffer);
  if(encoding!=="auto") return new TextDecoder(encoding).decode(b);
  if(b[0]===255&&b[1]===254) return new TextDecoder("utf-16le").decode(b);
  if(b[0]===254&&b[1]===255) return new TextDecoder("utf-16be").decode(b);
  let even=0,odd=0; const n=Math.min(b.length,4096);
  for(let i=0;i<n;i++) if(b[i]===0) {if(i%2)odd++;else even++;}
  if(odd>n/8&&odd>even*3) return new TextDecoder("utf-16le").decode(b);
  if(even>n/8&&even>odd*3) return new TextDecoder("utf-16be").decode(b);
  try{return new TextDecoder("utf-8",{fatal:true}).decode(b);}catch{}
  return new TextDecoder("windows-1256").decode(b);
}
function Watch({ s, m, list }: any) {
  const ref = useRef<HTMLVideoElement>(null),
    [failed, fail] = state(false),
    [attempt, retry] = state(0),
    [engine, engineSet] = state<Hls | null>(null),
    [time, seek] = state(0), [duration, setDuration] = state(0), [playing, setPlaying] = state(false),
    [cues, setCues] = state<{start:number;end:number;text:string}[]>([]), [offset,setOffset]=state(0), [font,setFont]=state(22), [color,setColor]=state("#ffffff"), [position,setPosition]=state(12), [subName,setSubName]=state(""), [subOpen,setSubOpen]=state(false), [rate,setRate]=state(1), [muted,setMuted]=state(false);
  const stage=useRef<HTMLDivElement>(null), tap=useRef({at:0,side:0});
  const jump=(n:number)=>{const v=ref.current; if(v) v.currentTime=Math.max(0,Math.min(v.duration||Infinity,v.currentTime+n));};
  const toggle=()=>{const v=ref.current; if(v) {if(v.paused) v.play().catch(()=>{}); else v.pause();}};
  const clock=(n:number)=>Number.isFinite(n)?`${Math.floor(n/60)}:${String(Math.floor(n%60)).padStart(2,"0")}`:"0:00";
  const [subEncoding,setSubEncoding]=state("auto"), subFile=useRef<File|null>(null);
  async function loadSub(file:File, encoding=subEncoding){
    if(file.size>5*1024*1024){toast("حجم زیرنویس بیش از ۵ مگابایت است");return;}
    const raw=decodeSubtitle(await file.arrayBuffer(),encoding).replace(/^\uFEFF/,"").replace(/\r/g,"");
    const sec=(v:string)=>v.trim().replace(",",".").split(":").reduce((a,b)=>a*60+Number(b),0);
    const out:{start:number;end:number;text:string}[]=[];
    if(/\.ass$/i.test(file.name)){
      let fields:string[]=[]; let events=false;
      for(const line of raw.split("\n")) {if(line.startsWith("[")) events=/^\[Events\]/i.test(line); if(!events)continue;
        if(/^Format:/i.test(line)) fields=line.slice(7).split(",").map(x=>x.trim().toLowerCase());
        if(/^Dialogue:/i.test(line)&&fields.length){const parts=line.slice(9).split(","); const ti=fields.indexOf("text"), si=fields.indexOf("start"), ei=fields.indexOf("end"); if(ti<0||si<0||ei<0)continue; out.push({start:sec(parts[si]||""),end:sec(parts[ei]||""),text:parts.slice(ti).join(",").replace(/\{[^}]*\}/g,"").replace(/\\[Nn]/g,"\n")});}
      }
    }else for(const block of raw.split(/\n\s*\n/)){const lines=block.split("\n"), i=lines.findIndex(x=>x.includes("-->")); if(i<0)continue; const [a,b]=lines[i].split("-->");out.push({start:sec(a),end:sec(b.trim().split(/\s+/)[0]),text:lines.slice(i+1).join("\n").replace(/<[^>]*>/g,"")});}
    const valid=out.filter(x=>Number.isFinite(x.start)&&Number.isFinite(x.end)&&x.end>x.start); if(!valid.length){toast("زیرنویس قابل خواندن نیست");return;} subFile.current=file;setCues(valid);setSubName(file.name); if(ref.current) for(const tr of Array.from(ref.current.textTracks))tr.mode="disabled";
  }
  const ep = list.filter((x: Row) => x.ep === m.ep && x.season === m.season),
    firstNext = list.find(
      (x: Row) => x.season > m.season || (x.season === m.season && x.ep > m.ep),
    ),
    next =
      list.find(
        (x: Row) =>
          x.season === firstNext?.season &&
          x.ep === firstNext?.ep &&
          x.version === m.version,
      ) || firstNext;
  const [downloadOpen,setDownloadOpen]=state(false), [downloadBusy,setDownloadBusy]=state(false);
  const downloadable=ep.filter((x:Row)=>/\.(mp4|m4v|mov|webm|mkv)$/i.test(x.name||""));
  async function downloadVideo(x:Row){
    setDownloadBusy(true);
    try {const {url}=await api("ticket",{id:x.id}); const a=document.createElement("a"); a.href=url+"?download=1"; a.download=""; document.body.appendChild(a); a.click(); a.remove();} catch {toast("دریافت لینک دانلود ناموفق بود");} finally {setDownloadBusy(false);}
  }
  const link = (x: Row) => "/watch/" + s.id + "/" + x.id;
  const marks = s.marks.find(
    (x: Row) => x.season === m.season && x.ep === m.ep,
  );
  const subs = s.entries.filter(
    (x: Row) => x.kind === "sub" && x.ep === m.ep && x.season === m.season,
  );
  effect(() => {
    let live = true,
      h: Hls | undefined,
      last = 0,
      fallback = false;
    const v = ref.current!;
    const persist = () => {
      if (v.currentTime > 0 && Number.isFinite(v.duration))
        fetch("/api/progress", {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: m.id,
            pos: v.currentTime,
            duration: v.duration,
          }),
        });
    };
    v.onloadedmetadata = () => {
      setDuration(v.duration);
      if (m.pos && m.pos / m.duration < 0.96) v.currentTime = m.pos;
      v.playbackRate = +me.profile.speed || 1;
    };
    v.ontimeupdate = () => {
      seek(v.currentTime);
      if (Date.now() - last > 15000) {
        last = Date.now();
        persist();
      }
    };
    v.onpause = persist;
    v.onended = () => {
      persist();
      if (next && me.profile.auto !== false) go(link(next));
    };
    window.addEventListener("pagehide", persist);
    async function init() {
      const { url } = await api("ticket", { id: m.id });
      if (!live) return;
      const Player = m.name.endsWith(".m3u8")
        ? (await import("hls.js")).default
        : null;
      if (Player?.isSupported()) {
        h = new Player();
        h.on(Player.Events.ERROR, (_, x) => {
          if (!x.fatal) return;
          if (!fallback) {
            fallback = true;
            if (x.type === Player.ErrorTypes.MEDIA_ERROR) {
              h!.recoverMediaError();
              return;
            }
            if (x.type === Player.ErrorTypes.NETWORK_ERROR) {
              h!.startLoad();
              return;
            }
          }
          fail(true);
        });
        h.on(Player.Events.MANIFEST_PARSED, () => {
          engineSet(h!);
          const i = h!.levels.findIndex(
            (l) => l.height === +me.profile.quality,
          );
          if (i >= 0) h!.currentLevel = i;
          const a = h!.audioTracks.findIndex(
            (l) => l.lang === me.profile.audio,
          );
          if (a >= 0) h!.audioTrack = a;
        });
        h.loadSource(url);
        h.attachMedia(v);
      } else v.src = url;
      for (const sub of subs) {
        const src = (await api("ticket", { id: sub.id })).url;
        if (!live) return;
        const tr = document.createElement("track");
        tr.kind = "subtitles";
        tr.label = sub.version + " " + sub.name;
        tr.src = src;
        tr.default = !!me.profile.sub && sub.name.includes(me.profile.sub);
        v.append(tr);
      }
    }
    init().catch(() => fail(true));
    return () => {
      live = false;
      window.removeEventListener("pagehide", persist);
      persist();
      h?.destroy();
      v.replaceChildren();
    };
  }, [attempt]);
  return (
    <div className="ok-watch">
      <a className="ok-back" href={"/anime/" + s.id}>‹ بازگشت به جزئیات</a>
      <div className="ok-player" ref={stage} onDoubleClick={e=>{if(e.target!==ref.current)return;const r=e.currentTarget.getBoundingClientRect();jump(e.clientX-r.left<r.width/2?-10:10);}} onTouchEnd={e=>{if(e.target!==ref.current)return;const r=e.currentTarget.getBoundingClientRect(), side=e.changedTouches[0].clientX-r.left<r.width/2?-1:1;const now=Date.now();if(now-tap.current.at<320&&tap.current.side===side){e.preventDefault();jump(side*10);tap.current.at=0;}else tap.current={at:now,side};}}>
      <video
        ref={ref}
        onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)}
        playsInline
        autoPlay
        controlsList="nodownload"
        onError={() => fail(true)}
      />
      <div className="ok-cues" style={{fontSize:font,color,bottom:position+"%"}}>{cues.filter(c=>time-offset>=c.start&&time-offset<c.end).map((c,i)=><div key={i} dir="auto">{c.text}</div>)}</div>
      <div className="ok-center"><button aria-label="۱۰ ثانیه عقب" onClick={()=>jump(-10)}><PlayerIcon name="back"/></button><button aria-label={playing?"توقف":"پخش"} onClick={toggle}><PlayerIcon name={playing?"pause":"play"}/></button><button aria-label="۱۰ ثانیه جلو" onClick={()=>jump(10)}><PlayerIcon name="forward"/></button></div>
      <div className="ok-bar" dir="ltr"><button aria-label="تمام صفحه" onClick={()=>{const el=stage.current;const v=ref.current as any;if(document.fullscreenElement)document.exitFullscreen();else if(el?.requestFullscreen)el.requestFullscreen().catch(()=>v?.webkitEnterFullscreen?.());else v?.webkitEnterFullscreen?.();}}><PlayerIcon name="full"/></button><button aria-label="صدا" onClick={()=>{if(ref.current){ref.current.muted=!ref.current.muted;setMuted(ref.current.muted);}}}><PlayerIcon name={muted?"mute":"volume"}/></button><span>{clock(time)} / {clock(duration)}</span><input aria-label="زمان پخش" type="range" min="0" max={duration||1} step="0.1" value={time} onChange={e=>{if(ref.current)ref.current.currentTime=+e.target.value;seek(+e.target.value);}}/></div></div>
      <div className="ok-heading"><h2 dir="auto">{title(s)}</h2><span>قسمت {m.ep}</span></div>
      {failed && (
        <p>
          {t(
            "پخش انجام نشد. نسخهٔ دیگری انتخاب کن یا",
            "Playback failed. Select another version or",
            "تعذّر التشغيل. اختر نسخة أخرى أو",
          )}{" "}
          <button
            onClick={() => {
              fail(false);
              retry(attempt + 1);
            }}
          >
            {t("دوباره تلاش کن", "try again", "حاول مجددًا")}
          </button>
        </p>
      )}
      <div className="flex">
        {ep.map((x: Row) => (
          <a key={x.id} className={x === m ? "primary" : "box"} href={link(x)}>
            {String(x.version||"").match(/(?:2160|1080|720|480|360)p/i)?.[0] || `نسخه ${ep.indexOf(x)+1}`}
          </a>
        ))}
        {engine && (
          <>
            <select
              aria-label={t("کیفیت پخش", "Quality", "جودة التشغيل")}
              onChange={(e) => (engine.currentLevel = +e.target.value)}
            >
              <option value="-1">{t("خودکار", "Auto", "تلقائي")}</option>
              {engine.levels.map((l, i) => (
                <option value={i} key={i}>
                  {l.height}p
                </option>
              ))}
            </select>
            {!!engine.audioTracks.length && (
              <select
                aria-label={t("زبان صدا", "Audio", "لغة الصوت")}
                onChange={(e) => (engine.audioTrack = +e.target.value)}
              >
                {engine.audioTracks.map((l, i) => (
                  <option key={i} value={i}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
        {marks && time >= marks.start && time < marks.stop && (
          <button onClick={() => (ref.current!.currentTime = marks.stop)}>
            {t("رد کردن تیتراژ آغازین", "Skip intro", "تخطي المقدمة")}
          </button>
        )}
        {next && (
          <a className="primary" href={link(next)}>
            {marks?.ending && time >= marks.ending
              ? t("رد کردن تیتراژ پایانی", "Skip credits", "تخطي شارة النهاية")
              : t("قسمت بعد", "Next episode", "التالي")}{" "}
            ◀
          </a>
        )}
      </div>
      <section className="ok-download"><button className="ok-download-toggle" aria-expanded={downloadOpen} onClick={()=>setDownloadOpen(!downloadOpen)}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg> دانلود قسمت {m.ep}</button>{downloadOpen&&<div className="ok-download-list">{downloadable.length?downloadable.map((x:Row,i:number)=><button key={x.id} disabled={downloadBusy} onClick={()=>downloadVideo(x)}><span>{String(x.version||"").match(/(?:2160|1080|720|480|360)p/i)?.[0]||`نسخه ${i+1}`} · {String(x.name).split(".").pop()?.toUpperCase()}</span><small>{Number(x.size)>0?(Number(x.size)/1073741824).toFixed(2)+" GB":"حجم نامشخص"}</small><strong>دانلود</strong></button>):<p>نسخه قابل دانلود مستقیم موجود نیست (HLS).</p>}</div>}</section>
      <div className="ok-speed"><strong>سرعت پخش</strong><div className="ok-rates" dir="ltr">{[.5,.75,1,1.25,1.5,2].map(x=><button key={x} aria-pressed={rate===x} onClick={()=>{setRate(x);if(ref.current)ref.current.playbackRate=x;}}>{x}×</button>)}</div></div>
      <div className="ok-sub"><button className="ok-sub-head" aria-expanded={subOpen} onClick={()=>setSubOpen(!subOpen)}><span>زیرنویس</span><span>CC {subOpen?"⌃":"⌄"}</span></button>{subOpen&&<div className="ok-sub-body"><label className="ok-upload"><PlayerIcon name="upload"/><strong>افزودن زیرنویس</strong><small>از گوشی یا کامپیوتر · SRT / VTT / ASS</small><input aria-label="انتخاب فایل زیرنویس" type="file" accept=".srt,.vtt,.ass" onChange={e=>{const f=e.target.files?.[0];if(f)loadSub(f).catch(()=>toast("خطا در خواندن زیرنویس"));}}/></label>{subName&&<div className="ok-file"><bdi>{subName}</bdi><button onClick={()=>{subFile.current=null;setCues([]);setSubName("");}}>حذف</button></div>}
      <label className="ok-setting"><span>کدگذاری متن</span><select value={subEncoding} onChange={e=>{const enc=e.target.value;setSubEncoding(enc);if(subFile.current)loadSub(subFile.current,enc).catch(()=>toast("خطا در خواندن زیرنویس"));}}><option value="auto">تشخیص خودکار</option><option value="utf-8">UTF-8</option><option value="windows-1256">فارسی / عربی (1256)</option><option value="utf-16le">UTF-16 LE</option><option value="utf-16be">UTF-16 BE</option><option value="windows-1252">Windows-1252</option></select></label><div className="ok-setting"><span>هماهنگی زیرنویس</span><div className="ok-step" dir="ltr"><button aria-label="کاهش تأخیر" onClick={()=>setOffset(x=>Math.round((x-.25)*100)/100)}>−</button><button aria-label="بازنشانی زمان" onClick={()=>setOffset(0)}>{offset.toFixed(2)}s</button><button aria-label="افزایش تأخیر" onClick={()=>setOffset(x=>Math.round((x+.25)*100)/100)}>+</button></div></div>
      <label className="ok-setting"><span>اندازه <small>{font}px</small></span><input type="range" min="12" max="42" value={font} onChange={e=>setFont(+e.target.value)}/></label><div className="ok-setting"><span>رنگ زیرنویس</span><div className="ok-colors">{["#ffffff","#ffe45e","#ff9c54","#a5e7ff"].map(c=><button key={c} aria-label={c} aria-pressed={color===c} style={{background:c}} onClick={()=>setColor(c)}/>)}<input aria-label="رنگ دلخواه" type="color" value={color} onChange={e=>setColor(e.target.value)}/></div></div><label className="ok-setting"><span>موقعیت <small>{position}%</small></span><input type="range" min="5" max="75" value={position} onChange={e=>setPosition(+e.target.value)}/></label><div className="ok-preview" style={{color,fontSize:Math.min(font,26)}}>پیش‌نمایش زیرنویس</div></div>}</div>
      <h3>قسمت‌ها</h3><div className="ok-episodes">{list.filter((x:Row,i:number)=>list.findIndex((y:Row)=>y.ep===x.ep&&y.season===x.season)===i).map((x:Row)=><a key={x.id} href={link(x)}><Art src={x.thumbnail||x.cover||s.cover} hero/><div><strong>قسمت {x.ep}</strong><small>فصل {x.season}</small></div><span className="ok-episode-play"><PlayerIcon name="play"/></span></a>)}</div>
    </div>
  );
}
function Details() {
  const [s] = useLoad("show?id=" + id),
    [season, change] = state<number | null>(null),
    [saved, save] = state<boolean | null>(null),
    [expanded, setExpanded] = state(false);
  if (!s || s.failure) return <Loading v={s} />;
  const list = s.entries.filter((x: Row) => x.kind === "video"),
    m = list.find((x: Row) => x.id === path[3]);
  if (m) return <Watch s={s} m={m} list={list} />;
  const on = saved ?? s.saved,
    seasons = Array.from(new Set<number>(list.map((x: Row) => x.season)));
  const current = season ?? seasons[0];
  const eps = list.filter((x: Row) => x.season === current);
  const preferred = (x: Row) =>
    me.profile.quality && String(x.version || "").includes(me.profile.quality + "p");
  const chosen = eps
    .filter(
      (x: Row, i: number) => eps.findIndex((v: Row) => v.ep === x.ep) === i,
    )
    .map((x: Row) => eps.find((v: Row) => v.ep === x.ep && preferred(v)) || x);
  const first = chosen.find((x: Row) => x.pos > 0 && (!x.duration || x.pos < x.duration * .96)) || chosen[0];
  return (
    <section className="show-page">
      <div className="show-hero">
        <div className="show-backdrop"><Art hero src={s.banner || s.cover}/></div>
        <div className="show-intro">
          <Art src={s.cover}/>
          <div className="show-copy">
            <h1 dir="auto">{title(s)}</h1>
            <div className="show-meta">{s.year && <span>{s.year}</span>}{s.score && <span>★ {s.score}</span>}{(Array.isArray(s.genres)?s.genres:typeof s.genres === "string"?s.genres.split(/[,،]/):[]).slice(0,3).map((g:string,i:number)=><span key={i}>{g}</span>)}</div>
            <div className="show-actions">
              {first && <a className="primary" href={"/watch/"+id+"/"+first.id}>▶ {first.pos>0?t("ادامه تماشا","Continue watching","متابعة المشاهدة"):t("شروع تماشا","Watch now","شاهد الآن")}</a>}
              <button aria-pressed={on} onClick={async()=>{await api("favorite",{id,on:!on});save(!on);}}>{on?"✓":"＋"} {t("فهرست من","My list","قائمتي")}</button>
            </div>
            {s.desc && <div className="show-summary"><p dir="auto" className={expanded?"":"show-clamp"}>{s.desc}</p><button onClick={()=>setExpanded(!expanded)} aria-expanded={expanded}>{expanded?t("کمتر","Less","أقل"):t("بیشتر","More","المزيد")}</button></div>}
          </div>
        </div>
      </div>
      <div className="show-section"><h2>{t("قسمت‌ها","Episodes","الحلقات")}</h2><div className="show-seasons">{seasons.map(n=><button key={n} className={n===current?"primary":""} onClick={()=>change(n)}>{t("فصل","Season","الموسم")} {n}</button>)}</div></div>
      <div className="show-episodes">{chosen.map((x:Row)=><a key={x.id} href={"/watch/"+id+"/"+x.id} className="show-episode"><div className="show-thumb"><Art hero src={x.thumbnail||x.cover||s.banner||s.cover}/><span>▶</span></div><div><strong>{s.movie?t("تماشای فیلم","Watch movie","شاهد الفيلم"):t("قسمت","Episode","الحلقة")+" "+x.ep}</strong>{x.duration>0&&<small>{Math.floor(x.duration/60)} {t("دقیقه","min","دقيقة")}</small>}{x.pos>0&&x.duration>0&&<progress max={x.duration} value={x.pos}/>}</div></a>)}</div>
      {!chosen.length&&<p>{t("هنوز قسمتی منتشر نشده است.","No episodes available yet.","لا توجد حلقات بعد.")}</p>}
      {Array.isArray(s.related)&&s.related.length>0&&<><h2>{t("عناوین مرتبط","Related titles","عناوين ذات صلة")}</h2><div className="flex">{s.related.map((x:string,i:number)=><a className="box" key={i} href={"/browse?q="+encodeURIComponent(x)}>{x}</a>)}</div></>}
    </section>
  );
}
function AccountIcon({name}: {name:string}) {
 const paths: Record<string,string> = {bell:"M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4",home:"M3 10 12 3l9 7v11h-6v-7H9v7H3Z",search:"M21 21l-6-6 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",list:"M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1",user:"M20 21H4v-2a8 8 0 0 1 16 0ZM12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8",bookmark:"M6 3h12v18l-6-4-6 4Z",history:"M3 11a9 9 0 1 1 3 7M3 4v7h7M12 7v5l4 2",edit:"M4 20l5-1L20 8l-5-5L4 14ZM13 5l5 5",play:"M8 5l12 7-12 7Z",globe:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2c-6 6-6 14 0 20M12 2c6 6 6 14 0 20",logout:"M10 3H4v18h6M10 12h12m-5-5 5 5-5 5",chevron:"M15 5l-7 7 7 7"};
 return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
function ProfileAvatar({value}: {value?: string}) {
 return value === "/api/avatar" ? <img className="profile-avatar-image" src={value} alt=""/> : <>{value || <AccountIcon name="user"/>}</>;
}
function AvatarEditor() {
 const [source,setSource]=state<HTMLImageElement|null>(null), [zoom,setZoom]=state(1), [x,setX]=state(0), [y,setY]=state(0), [busy,setBusy]=state(false);
 const canvas=useRef<HTMLCanvasElement>(null);
 effect(()=>{if(!source || !canvas.current)return; const c=canvas.current.getContext("2d"); if(!c)return; const scale=Math.max(320/source.width,320/source.height)*zoom; const w=source.width*scale,h=source.height*scale; c.fillStyle="#222";c.fillRect(0,0,320,320);c.drawImage(source,(320-w)*(x+1)/2,(320-h)*(y+1)/2,w,h);},[source,zoom,x,y]);
 async function save(remove=false){setBusy(true);try{const body=remove?undefined:await new Promise<Blob|null>(resolve=>canvas.current?.toBlob(resolve,"image/jpeg",.86));if(!remove&&!body)throw Error();const r=await fetch("/api/avatar",{method:"POST",headers:{"Content-Type":remove?"application/json":"image/jpeg"},body:remove?JSON.stringify({remove:true}):body});if(!r.ok)throw Error();location.reload();}catch{toast(error);setBusy(false);}}
 return <div className="avatar-editor"><label>{t("انتخاب عکس پروفایل","Choose profile photo","اختيار صورة الحساب")}<input type="file" accept="image/*" disabled={busy} onChange={async e=>{const file=e.target.files?.[0];if(!file)return; if(file.size>25000000){toast(error);return;}const url=URL.createObjectURL(file);try{const img=new Image();img.src=url;await img.decode();setSource(img);setZoom(1);setX(0);setY(0);}catch{toast(error);}finally{URL.revokeObjectURL(url);}}}/></label>
 {source&&<><canvas ref={canvas} width={320} height={320}/>{[[t("بزرگنمایی","Zoom","تكبير"),zoom,setZoom,1,3],[t("افقی","Horizontal","أفقي"),x,setX,-1,1],[t("عمودی","Vertical","عمودي"),y,setY,-1,1]].map(([label,value,set,min,max])=><label key={String(label)}>{String(label)}<input type="range" min={Number(min)} max={Number(max)} step=".01" value={Number(value)} onChange={e=>(set as (v:number)=>void)(Number(e.target.value))}/></label>)}<button type="button" className="primary" disabled={busy} onClick={()=>save()}>{t("ذخیره عکس","Save photo","حفظ الصورة")}</button></>}
 {me.profile.avatar&&<button type="button" disabled={busy} onClick={()=>save(true)}>{t("حذف عکس","Remove photo","حذف الصورة")}</button>}</div>;
}
function Account() {
 const [rows] = useLoad("history"), [catalog] = useLoad("list"), [editing,setEditing] = state(false);
 const settingsRef = useRef<HTMLDivElement>(null);
 effect(()=>{if(!editing)return; const frame=requestAnimationFrame(()=>settingsRef.current?.scrollIntoView({block:"start",behavior:"auto"}));return ()=>cancelAnimationFrame(frame);},[editing]);
 const recent = Array.isArray(rows) ? rows.find((x:Row)=>x.duration>0 && x.pos/x.duration<.96) : null;
 const cover = recent && (recent.cover || (Array.isArray(catalog) && catalog.find((x:Row)=>x.id===recent.show)?.cover));
 return <section className="account-dashboard">
 <div className="account-identity"><button type="button" className="account-avatar" aria-label={t("تغییر عکس پروفایل","Change profile photo","تغيير الصورة")} onClick={()=>setEditing(!editing)}><ProfileAvatar value={me.profile.avatar}/></button><strong>{me.profile.name || me.email.split("@")[0]}</strong><button type="button" className="account-edit" aria-expanded={editing} aria-controls="account-profile-settings" style={{minWidth:44,minHeight:44,touchAction:"manipulation"}} aria-label={t("ویرایش حساب","Edit account","تعديل الحساب")} onClick={()=>setEditing(!editing)}><AccountIcon name="edit"/></button></div>
 {editing && <div id="account-profile-settings" ref={settingsRef} className="account-settings" style={{scrollMarginTop:90}}><button type="button" onClick={()=>setEditing(false)} style={{minHeight:44,touchAction:"manipulation"}}>{t("بستن ویرایش","Close editor","إغلاق التعديل")}</button><AccountSettings/></div>}
 <div className="account-tiles"><a className="account-tile saved" href="/browse?saved=1"><AccountIcon name="bookmark"/><strong>{t("فهرست من","My list","قائمتي")}</strong></a><a className="account-tile history" href="/history"><AccountIcon name="history"/><strong>{t("تاریخچه","History","السجل")}</strong></a></div>
 <div className="account-section-title"><strong>{t("ادامه تماشا","Continue watching","متابعة المشاهدة")}</strong><a href="/history" aria-label={t("تاریخچه","History","السجل")}><AccountIcon name="chevron"/></a></div>
 {recent ? <a className="account-resume" href={"/watch/"+recent.show+"/"+recent.media}><div className="account-thumb"><Art src={cover}/><span><AccountIcon name="play"/></span></div><div><strong>{recent.title}</strong><small>{t("قسمت","Episode","الحلقة")} {recent.ep}</small><progress max={recent.duration} value={recent.pos}/></div></a> : <div className="account-empty">{!rows ? t("در حال بارگذاری…","Loading…","جار التحميل…") : rows.failure ? rows.failure : t("هنوز تماشایی برای ادامه وجود ندارد.","Nothing to resume yet.","لا توجد مشاهدة للمتابعة.")}</div>}
 <div className="account-options">
 <label className="account-option"><AccountIcon name="globe"/><span>{t("زبان سایت","Language","اللغة")}</span><select aria-label="Language" value={lang} onChange={e=>{localStorage.setItem("language",e.target.value);location.reload();}}><option value="fa">فارسی</option><option value="en">English</option><option value="ar">العربية</option></select></label>
 <form method="post" action="/api/logout"><button className="account-option"><AccountIcon name="logout"/><span>{t("خروج از حساب","Sign out","تسجيل الخروج")}</span><AccountIcon name="chevron"/></button></form></div>

 </section>;
}
function AccountSettings() {
  const [sessions] = useLoad("sessions");
  return (
    <>
      <h2>{me.email}</h2>
      <AvatarEditor/>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          await api("account", {
            ...Object.fromEntries(new FormData(e.currentTarget)),
          });
          location.reload();
        }}
      >
        <label>
          {t("نام نمایشی", "Name", "الاسم")}
          <input name="name" type="text" defaultValue={me.profile.name || ""}/>
        </label>
        <button className="primary">{t("ذخیره", "Save", "حفظ")}</button>
      </form>
      <h2>{t("نشست‌های فعال", "Active sessions", "الجلسات النشطة")}</h2>
      {Array.isArray(sessions) &&
        sessions.map((x, i) => (
          <p key={i}>
            {x.current
              ? t("این نشست", "Current session", "الجلسة الحالية")
              : t("نشست دیگر", "Other session", "جلسة أخرى")}{" "}
            · {t("معتبر تا", "Expires", "تنتهي في")}{" "}
            {new Date(x.expires).toLocaleString(lang)} <small>{x.agent}</small>
          </p>
        ))}
      <div className="flex">
        <form method="post" action="/api/logout">
          <button>{t("خروج", "Sign out", "تسجيل الخروج")}</button>
        </form>
        {["logoutAll", "remove"].map((action) => (
          <button
            key={action}
            onClick={async () => {
              if (
                confirm(
                  action === "remove"
                    ? t(
                        "حساب کاربری و سابقهٔ تماشایت حذف می‌شوند. ادامه می‌دهی؟",
                        "Delete your account and viewing history?",
                        "هل تريد حذف حسابك وسجل المشاهدة؟",
                      )
                    : t(
                        "از حساب خود در همهٔ دستگاه‌ها خارج می‌شوی؟",
                        "Sign out on all devices?",
                        "هل تريد تسجيل الخروج من جميع الأجهزة؟",
                      ),
                )
              ) {
                await api("account", { action });
                go("/");
              }
            }}
          >
            {action === "remove"
              ? t("حذف حساب", "Delete account", "حذف الحساب")
              : t(
                  "خروج از همهٔ دستگاه‌ها",
                  "Sign out everywhere",
                  "تسجيل الخروج من جميع الأجهزة",
                )}
          </button>
        ))}
      </div>
    </>
  );
}
function Users() {
  const [query,setQuery]=state(""); const [filter,setFilter]=state("all");
  const [users, refresh] = useLoad("admin/users?" + params);
  if (!users || users.failure) return <Loading v={users} />;
  const offset = Number(params.get("offset") || 0);
  return (
    <>
      <div className="flex">
        {offset > 0 && (
          <a href={"/admin/users?offset=" + (offset - 500)}>قبلی</a>
        )}
        {users.length === 500 && (
          <a href={"/admin/users?offset=" + (offset + 500)}>بعدی</a>
        )}
      </div>
      {users.length === 0 && <p>کاربری برای نمایش وجود ندارد.</p>}
      <div className="admin-user-filter"><input placeholder="جست‌وجوی ایمیل" value={query} onChange={e=>setQuery(e.target.value)}/><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">همه کاربران</option><option value="pending">در انتظار تأیید</option><option value="blocked">مسدود</option><option value="active">فعال</option></select></div>
      <p>در انتظار تأیید در این صفحه: {users.filter((u:Row)=>!u.role&&!u.blocked).length}</p>
      {users.filter((u:Row)=>String(u.email).toLowerCase().includes(query.toLowerCase())&&(filter==="all"||(filter==="pending"&&!u.role&&!u.blocked)||(filter==="blocked"&&u.blocked)||(filter==="active"&&u.role&&!u.blocked))).map((u: Row) => (
        <div className="admin-user-card box" key={u.id}>
          <bdi>{u.email}</bdi>
          <small>
            {u.blocked
              ? "مسدودشده"
              : u.role === "editor"
                ? "ویرایشگر"
                : u.role
                  ? "عضو"
                  : "بدون نقش"}
          </small>
          {me.email !== u.email && (
            <>
              {!u.role && (
                <button
                  onClick={async () => {
                    await api("admin/user", { id: u.id, role: "member" });
                    refresh();
                  }}
                >
                  تأیید عضویت
                </button>
              )}
              <button
                onClick={async () => {
                  await api("admin/user", { ...u, blocked: !u.blocked });
                  refresh();
                }}
              >
                {u.blocked ? "رفع مسدودی" : "مسدود کردن"}
              </button>
              <button
                onClick={async () => {
                  if (confirm("سطح دسترسی تغییر کند؟")) {
                    await api("admin/user", {
                      ...u,
                      role: u.role === "editor" ? "member" : "editor",
                    });
                    refresh();
                  }
                }}
              >
                {u.role === "editor"
                  ? "لغو دسترسی ویرایش"
                  : "اعطای دسترسی ویرایش"}
              </button>
            </>
          )}
        </div>
      ))}
    </>
  );
}
function Editor() {
  const [s] = useLoad("admin/show?id=" + id),
    [ed, set] = state<Row>({}),
    [hits, results] = state<Row[]>([]),
    [preview, show] = state(false);
  if (!s || s.failure) return <Loading v={s} />;
  const v = { ...s, ...ed },
    update = (k: string, value: any) => set((old) => ({ ...old, [k]: value }));
  const fields = {
    title: "عنوان",
    aliases: "نام‌های دیگر و مخفف‌ها",
    year: "سال",
    genres: "ژانر",
    score: "امتیاز",
    count: "تعداد قسمت‌ها",
    studio: "استودیو",
    status: "وضعیت",
    collection: "مجموعه",
    cover: "پوستر",
    banner: "بنر",
    desc: "خلاصه",
  };
  const available = s.entries.filter((x: Row) => x.kind === "video");
  return (
    <>
      <a href="/admin">‹ مدیریت</a>
      <h2>{s.name}</h2>
      <form
        className="flex"
        onSubmit={async (e) => {
          e.preventDefault();
          const query = new URLSearchParams(new FormData(e.currentTarget) as any);
          try {
            const found = await api("admin/search?" + query);
            results(found);
            if (!found.length) toast("نتیجه قطعی پیدا نشد؛ نام دقیق اثر را بررسی کن.");
          } catch { toast("جست‌وجو ناموفق بود؛ اطلاعات قبلی حفظ شد."); }
        }}
      >
        <input name="q" defaultValue={s.name} required />
        <input type="hidden" name="source" value="auto" />
        <button>جست‌وجوی اطلاعات</button>
      </form>
      {hits.map((x, i) => (
        <button
          key={i}
          onClick={() => {
            set(old => ({ ...old, ...Object.fromEntries(Object.entries(x).filter(([,value]) => value != null && value !== "" && (!Array.isArray(value) || value.length > 0))) }));
            results([]);
          }}
        >
          <bdi>{x.title}</bdi>
          {x.year ? " · " + x.year : ""}
        </button>
      ))}
      <div className="edit">
        {Object.entries(fields).map(([k, label]) => (
          <label key={k}>
            {label}
            {k === "status" ? (
              <select
                value={v.status || ""}
                onChange={(e) => update(k, e.target.value)}
              >
                <option value="">نامشخص</option>
                {Object.entries(statuses).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            ) : k === "desc" ? (
              <textarea
                rows={6}
                value={v[k] || ""}
                onChange={(e) => update(k, e.target.value)}
              />
            ) : (
              <input
                dir="auto"
                inputMode={
                  ["score", "year", "count"].includes(k) ? "numeric" : "text"
                }
                value={String(v[k] ?? "")}
                onChange={(e) =>
                  update(
                    k,
                    ["score", "count", "year"].includes(k)
                      ? e.target.value
                          .replace(/[۰-۹٠-٩]/g, (c) =>
                            String(c.charCodeAt(0) % 16),
                          )
                          .replace("٫", ".")
                      : e.target.value,
                  )
                }
              />
            )}
            {["cover", "banner"].includes(k) && (
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) update(k, (await api("admin/image", file)).url);
                }}
              />
            )}
          </label>
        ))}
      </div>
      <div className="flex">
        {Object.entries({
          movie: "فیلم",
          hidden: "پیش‌نویس",
          featured: "بنر منتخب",
        }).map(([k, label]) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={!!v[k]}
              onChange={(e) => update(k, e.target.checked)}
            />
            {label}
          </label>
        ))}
        <button
          onClick={async () =>
            update(
              "desc",
              (await api("admin/translate", { text: v.desc })).text,
            )
          }
        >
          ترجمه با Workers AI
        </button>
        <button onClick={() => show(!preview)}>
          {preview ? "بستن پیش‌نمایش" : "پیش‌نمایش"}
        </button>
        <button
          className="primary"
          onClick={async () => {
            const data: any = {
              id,
              hidden: v.hidden,
              featured: v.featured,
              movie: v.movie,
              related: v.related,
              info: v.info,
              aniId: v.aniId,
            };
            for (const k in fields) data[k] = v[k];
            if (!data.title?.trim()) return toast("عنوان را وارد کن.");
            data.title = data.title.trim();
            for (const k of ["year", "count", "score"]) {
              if (data[k] == null || String(data[k]).trim() === "") {
                delete data[k];
                continue;
              }
              const n = Number(data[k]);
              if (
                !Number.isFinite(n) ||
                n < 0 ||
                (k === "score" ? n > 100 : !Number.isInteger(n))
              )
                return toast(
                  "مقدار «" +
                    fields[k as keyof typeof fields] +
                    "» معتبر نیست.",
                );
              data[k] = n;
            }
            await api("admin/save", data);
            go("/admin");
          }}
        >
          ذخیرهٔ عنوان
        </button>
      </div>
      {preview && (
        <div className="detail">
          <Art src={v.cover} />
          <div>
            <h2>{v.title}</h2>
            <Art hero src={v.banner} />
            <p>{v.desc}</p>
          </div>
        </div>
      )}
      <h2>فایل‌ها و زمان تیتراژ (برحسب ثانیه)</h2>
      {Array.from(new Set<number>(available.map((x: Row) => x.season))).map(
        (n) => {
          const eps = available
            .filter((x: Row) => x.season === n)
            .map((x: Row) => x.ep);
          return (
            <p key={n}>
              فصل {n} · قسمت‌های موجود در آرشیو: {new Set(eps).size} · شمارهٔ
              قسمت‌های گمشده:{" "}
              {Array.from(
                {
                  length: Math.min(
                    5000,
                    Math.max(...eps, n === 1 ? +v.count || 0 : 0),
                  ),
                },
                (_, i) => i + 1,
              )
                .filter((e) => !eps.includes(e))
                .join("، ") || "موردی پیدا نشد"}
            </p>
          );
        },
      )}
      {s.entries.map((x: Row) => {
        const marks =
          s.marks.find((a: Row) => a.season === x.season && a.ep === x.ep) ||
          {};
        return (
          <details key={x.id}>
            <summary>
              {x.kind === "sub"
                ? "زیرنویس"
                : x.kind === "video"
                  ? "ویدیو"
                  : "فایل آرشیوی"}{" "}
              · فصل {x.season} · قسمت {x.ep} · <bdi>{x.name}</bdi>
            </summary>
            <form
              className="flex"
              onSubmit={async (e) => {
                e.preventDefault();
                const data: any = Object.fromEntries(
                  new FormData(e.currentTarget),
                );
                data.season = +data.season;
                data.ep = +data.ep;
                if (data.ep < 1 || data.season < 0)
                  return toast(
                    "شمارهٔ قسمت باید حداقل ۱ و شمارهٔ فصل باید حداقل صفر باشد.",
                  );
                if (+data.start > +data.stop)
                  return toast(
                    "زمان پایان تیتراژ آغازین باید بعد از زمان شروع آن باشد.",
                  );
                await api("admin/media", { ...data, id: x.id });
                if (x.kind === "video")
                  await api("admin/marks", { ...data, id });
                toast("ذخیره شد");
              }}
            >
              {Object.entries({
                season: "فصل",
                ep: "قسمت",
                version: "نسخه",
                descr: "مشخصات فنی",
                ...(x.kind === "video"
                  ? {
                      start: "شروع تیتراژ آغازین",
                      stop: "پایان تیتراژ آغازین",
                      ending: "شروع تیتراژ پایانی",
                    }
                  : {}),
              }).map(([k, label]) => (
                <label key={k}>
                  {label}
                  <input
                    name={k}
                    min={k === "ep" ? 1 : 0}
                    required={k === "ep" || k === "season"}
                    defaultValue={x[k] ?? marks[k]}
                    type={["version", "descr"].includes(k) ? "text" : "number"}
                  />
                </label>
              ))}
              <button>ذخیرهٔ فایل</button>
            </form>
          </details>
        );
      })}
    </>
  );
}
function AdminNavigation(){
 const tab=params.get("tab")||"dashboard";
 const links=[["/admin","داشبورد","home"],["/admin?tab=content","انیمه‌ها","list"],["/admin?tab=drive","گوگل درایو","history"],["/admin?tab=reports","گزارش‌ها","list"]];
 if(me.role==="owner")links.splice(1,0,["/admin/users","کاربران","user"]);
 return <aside className="admin-sidebar"><strong>پنل مدیریت</strong>{links.map(([url,label,icon])=><button type="button" key={url} className={(id==="users"?url==="/admin/users":!id&&(url==="/admin"?tab==="dashboard":url.endsWith("="+tab)))?"admin-active":""} onClick={()=>location.assign(url)}><AccountIcon name={icon}/>{label}</button>)}</aside>;
}
function Admin() {
  const [stats, refresh] = useLoad("admin/stats"),
    [selected, pick] = state<string[]>([]),
    [rows, reload] = useLoad("admin/list?" + params);
  const tab=params.get("tab")||"dashboard";
  if (id === "users") return <><h1>مدیریت کاربران</h1><Users /></>;
  if (id) return <Editor />;
  if (!stats || stats.failure || !rows || rows.failure)
    return <Loading v={stats?.failure ? stats : rows} />;
  return (
    <>
      <div className="admin-heading">
        <div><small>OKIMA / ADMIN</small><h1>{({dashboard:"داشبورد",content:"مدیریت انیمه‌ها",drive:"گوگل درایو",reports:"گزارش فعالیت‌ها"} as Record<string,string>)[tab]||"داشبورد"}</h1></div>
        <button
          onClick={async () => {
            await api("admin/sync", {});
            refresh();
            reload();
          }}
        >
          همگام‌سازی درایو
        </button>
      </div>
      <div className="admin-metrics">
        {Object.entries({
          shows: "عنوان",
          files: "فایل",
          users: "کاربر",
          plays: "رکورد تماشا",
          pending: "در صف",
          bytes: "گیگابایت",
        }).map(([k, label]) => (
          <div className="box" key={k}>
            <b>
              {k === "bytes"
                ? (stats.stats[k] / 1e9).toFixed(2)
                : stats.stats[k]}
            </b>{" "}
            {label}
          </div>
        ))}
      </div>
      {(tab==="dashboard"||tab==="drive")&&<details className="admin-panel" open>
        <summary>صف پردازش و خطاها</summary>
        {!stats.jobs.length && <p>صف پردازش خالی است.</p>}
        {stats.jobs.map((j: Row) => (
          <p key={j.id}>
            {j.task === "scan"
              ? "بررسی پوشه"
              : j.task === "meta"
                ? "دریافت اطلاعات"
                : "بررسی فایل"}{" "}
            · شناسهٔ {j.id} · تعداد تلاش ناموفق: {j.tries}{" "}
            {j.error && (
              <bdi>
                {j.error === "Manual review" ? "نیاز به بررسی دستی" : j.error}
              </bdi>
            )}{" "}
            {j.error && (
              <button
                onClick={async () => {
                  await api("admin/retry", { id: j.id });
                  refresh();
                }}
              >
                تلاش دوباره
              </button>
            )}
          </p>
        ))}
      </details>}
      {(tab==="dashboard"||tab==="reports"||tab==="drive")&&<details className="admin-panel" open={tab!=="dashboard"}>
        <summary>فایل‌های تکراری و گزارش فعالیت‌ها</summary>
        {!stats.duplicates.length && <p>فایل تکراری پیدا نشد.</p>}
        {stats.duplicates.map((x: Row, i: number) => (
          <p key={i}>
            {x.name} ×{x.n}
          </p>
        ))}
        {stats.logs.map((x: Row, i: number) => (
          <p key={i} dir="ltr">
            {new Date(x.stamp).toLocaleString()} {x.actor} {x.action} {x.detail}
          </p>
        ))}
      </details>}
      {(tab==="dashboard"||tab==="content")&&<section className="admin-panel"><h2>کتابخانه انیمه</h2><form className="flex">
        <input type="hidden" name="tab" value={tab}/>
        <input
          name="q"
          placeholder="جست‌وجو"
          defaultValue={params.get("q") || ""}
        />
        <label>
          <input
            type="checkbox"
            name="draft"
            defaultChecked={params.has("draft")}
          />{" "}
          پیش‌نویس
        </label>
        <button>فیلتر</button>
      </form>
      <div className="flex">
        {[true, false].map((hidden) => (
          <button
            key={+hidden}
            disabled={!selected.length}
            onClick={async () => {
              await api("admin/bulk", { ids: selected, hidden });
              pick([]);
              reload();
            }}
          >
            {hidden ? "مخفی کردن" : "انتشار گروهی"} ({selected.length})
          </button>
        ))}
      </div>
      {rows.map((s: Row) => (
        <div className="admin-show box" key={s.id}>
          <Art src={s.cover}/>
          <input
            aria-label={s.name}
            type="checkbox"
            checked={selected.includes(s.id)}
            onChange={(e) =>
              pick(
                e.target.checked
                  ? [...selected, s.id]
                  : selected.filter((x) => x !== s.id),
              )
            }
          />
          <a href={"/admin/" + s.id}>
            <bdi>{s.title}</bdi> · {s.hidden ? "پیش‌نویس" : "منتشرشده"}　←
            ویرایش
          </a>
        </div>
      ))}
      <div className="flex">
        {[-24, 24].map((n) => (
          <button
            key={n}
            disabled={n < 0 ? !Number(params.get("offset")) : rows.length < 24}
            onClick={() => {
              params.set("offset", String(Number(params.get("offset")) + n));
              go("/admin?" + params);
            }}
          >
            {n < 0 ? "قبلی" : "بعدی"}
          </button>
        ))}
      </div></section>}
    </>
  );
}
function App() {
  const [user] = useLoad("me");
  if (!user || user.failure) return <Loading v={user} />;
  if (user.pending)
    return (
      <main>
        <h2>
          {t(
            "حسابت در انتظار تأیید مدیر است.",
            "Your account is awaiting administrator approval.",
            "حسابك بانتظار موافقة المسؤول.",
          )}
        </h2>
        <form method="post" action="/api/logout">
          <button>{t("خروج", "Sign out", "تسجيل الخروج")}</button>
        </form>
      </main>
    );
  me = user;
  return (
    <>
      <header className={page === "account" ? "account-header" : ""}>
        <a className="logo" href="/" dir="ltr">
          <img src="/icon192.png" alt="" />
          Okima
        </a>
        {user.email && (
          <nav className={page === "account" ? "account-nav" : ""}>
            {[
              ["/", t("خانه", "Home", "الرئيسية")],
              ["/browse", t("جست‌وجو", "Explore", "بحث")],
              ["/browse?saved=1", t("فهرست من", "My list", "قائمتي")],
              ["/history", t("تاریخچه", "History", "السجل")],
              ["/alerts", t("اعلان‌ها", "Alerts", "إشعارات")],
              ["/account", t("پروفایل", "Profile", "الملف الشخصي")],
            ].map(([url, label]) => (
              <a
                className={
                  (page === "browse"
                    ? params.has("saved")
                      ? "/browse?saved=1"
                      : "/browse"
                    : location.pathname) === url
                    ? "active"
                    : ""
                }
                key={url}
                href={url}
              >
                <span className="account-nav-icon"><AccountIcon name={url === "/" ? "home" : url === "/browse" ? "search" : url === "/account" ? "user" : url === "/history" ? "history" : url === "/alerts" ? "bell" : "bookmark"}/></span>{label}
              </a>
            ))}
          </nav>
        )}
        <select
          aria-label="Language"
          value={lang}
          onChange={(e) => {
            localStorage.setItem("language", e.target.value);
            location.reload();
          }}
        >
          <option value="fa">FA</option>
          <option value="en">EN</option>
          <option value="ar">AR</option>
        </select>

        {user.email && (
          <a href="/account">
            <span className="header-avatar"><ProfileAvatar value={user.profile.avatar}/></span>{" "}
            {user.profile.name || t("حساب من", "Account", "الحساب")}
          </a>
        )}
      </header>
      <main>
        {!user.email ? (
          <section className="hero">
            <Art hero />
            <div>
              <b>OKIMA / 03</b>
              <h1>{t("آرشیو انیمه", "Anime library", "مكتبة الأنمي")}</h1>
              <a className="primary" href="/api/login">
                {t(
                  "ورود با گوگل",
                  "Sign in with Google",
                  "تسجيل الدخول عبر Google",
                )}
              </a>
            </div>
          </section>
        ) : page === "account" ? (
          <Account />
        ) : page === "browse" ? (
          <Catalog />
        ) : page === "alerts" || page === "history" ? (
          <History alerts={page === "alerts"} />
        ) : ["anime", "watch"].includes(page) ? (
          <Details />
        ) : (
          <Home />
        )}
      </main>
      <aside id="notice" role="status" />
    </>
  );
}
function AdminPage() {
  const [session] = useLoad("admin/session");
  const [message, set] = state(""),
    [busy, pending] = state(false);
  effect(() => {
    document.title = "Okima | مدیریت";
    document.documentElement.dir = "rtl";
    document.documentElement.lang = "fa";
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) location.reload();
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);
  if (!session || session.failure) return <Loading v={session} />;
  if (!session.admin)
    return (
      <main className="owner">
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            pending(true);
            set("");
            try {
              const response = await fetch("/api/owner/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(Object.fromEntries(new FormData(form))),
              });
              if (response.ok) {
                location.replace(location.pathname + location.search);
                return;
              }
              set(
                response.status === 429
                  ? "یک دقیقه صبر کن و دوباره امتحان کن."
                  : response.status === 503
                    ? "ورود مدیر هنوز در کلادفلر تنظیم نشده است."
                    : "نام کاربری یا رمز عبور درست نیست.",
              );
            } catch {
              set("اتصال برقرار نشد. دوباره تلاش کن.");
            } finally {
              pending(false);
            }
          }}
        >
          <div className="logo" dir="ltr">
            <img src="/icon192.png" alt="" />
            Okima
          </div>
          <h2>ورود به پنل مدیریت</h2>
          <label>
            نام کاربری
            <input
              name="username"
              dir="auto"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={100}
              required
            />
          </label>
          <label>
            رمز عبور
            <input
              dir="ltr"
              type="password"
              name="password"
              autoComplete="current-password"
              maxLength={256}
              required
            />
          </label>
          <div role="alert">{message}</div>
          <button disabled={busy} className="primary">
            {busy ? "در حال ورود…" : "ورود مدیر"}
          </button>
          <a href="/">بازگشت به سایت</a>
        </form>
      </main>
    );
  me = session;
  return (
    <>
      <header className="office">
        <a className="logo" href="/admin" dir="ltr">
          <img src="/icon192.png" alt="" />
          Okima
        </a>
        <a href="/">سایت</a>
        {session.role === "owner" ? (
          <button
            onClick={async () => {
              await api("owner/logout", {});
              location.replace("/admin");
            }}
          >
            خروج مدیر
          </button>
        ) : (
          <form action="/api/logout" method="post">
            <button>خروج ویرایشگر</button>
          </form>
        )}
      </header>
      <main className="admin-shell">
        <AdminNavigation/><section className="admin-workspace"><Admin /></section>
      </main>
      <aside id="notice" role="status" />
    </>
  );
}
createRoot(document.querySelector("#root")!).render(
  page === "admin" ? <AdminPage /> : <App />,
);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
