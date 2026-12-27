import {canonicalStatus} from "./library-rules.mjs";
import "./member-upgrade.css";
import { pendingPositions, sendPosition, flushPositions, clearPositions, serverNow, clockedFetch } from "./watch-save.mjs";
import "./metadata-search.css";
import DriveManager from "./drive-manager.tsx";
import React, { useState as state, useEffect as effect, useRef } from "react";
import { createRoot } from "react-dom/client";
import type Hls from "hls.js";
import { loadShaka } from "./shaka-loader";
import "./style.css";
import "./telegram.css";
import "./performance.css";
import "./party.css";
import "./account.css";
import PartyPage, { usePartySync, type PartyLink } from "./party.tsx";
import { installPageLoader, pageContentReady, setPageLoaderLanguage, assignPage, replacePage, reloadPage } from "./page-loader";
import { requestJSON, RequestFailure, recoverable } from "./network.mjs";
import { miniContext, miniSignedOut, clearMiniSignedOut, activateMini, currentTelegram, miniStartPath, rememberMiniPath, takeMiniPath, miniLogout, botLink } from "./telegram-client";
type Row = Record<string, any>;
const path = location.pathname.split("/"),
  page = path[1],
  id = path[2],
  params = new URLSearchParams(location.search);
const stored=(key:string,session=false)=>{try{return (session?sessionStorage:localStorage).getItem(key)||"";}catch{return "";}};
const storeValue=(key:string,value:string,session=false)=>{try{(session?sessionStorage:localStorage).setItem(key,value);}catch{}};
const clearValue=(key:string,session=false)=>{try{(session?sessionStorage:localStorage).removeItem(key);}catch{}};
let me: Row = {},
  lang = page === "admin" ? "fa" : (["en","ar"].includes(stored("language"))?stored("language"):"fa");
const t = (fa: string, en: string, ar: string) =>
  lang === "en" ? en : lang === "ar" ? ar : fa;
document.documentElement.dir = lang === "en" ? "ltr" : "rtl";
document.documentElement.lang = lang;
const countLabel=(value:number)=>value?.toLocaleString(lang==="fa"?"fa-IR":lang==="ar"?"ar-EG":"en-US",{useGrouping:false});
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
const connectionMessage = (code:string) => ({
  offline: t("اتصال اینترنت قطع شده است.", "You're offline.", "لا يوجد اتصال بالإنترنت."),
  timeout: t("پاسخ سرور طول کشید. دوباره تلاش کن.", "The server took too long. Try again.", "تأخر رد الخادم. حاول مجددًا."),
  network: t("ارتباط با سرور برقرار نشد.", "Could not connect to the server.", "تعذر الاتصال بالخادم."),
  invalid_response: t("پاسخ سرور معتبر نبود.", "Invalid server response.", "استجابة الخادم غير صالحة.")
} as Record<string,string>)[code] || error;
async function api(route: string, body?: any, signal?: AbortSignal) {
  let r;
  try {
    r = await requestJSON(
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
      { signal, fetcher: clockedFetch, timeout: body === undefined ? 10000 : 60000,
        retries: body === undefined && !route.startsWith("admin/") ? 1 : 0 },
    );
  } catch(e) {
    if (e instanceof RequestFailure) e.message = connectionMessage(e.code);
    throw e;
  }
  if(r.status===403 && r.data?.error==="admin_session")window.dispatchEvent(new Event("admin-expired"));
  if(r.data?.error==="marks_conflict")throw Error("قسمت مقصد زمان‌بندی دارد. ابتدا اطلاعات مقصد را بررسی کن.");
  if (r.status === 503 && route === "admin/translate")
    throw Error("برای ترجمه، ابتدا Workers AI را در کلادفلر فعال کن.");
  if (r.status === 403 && route === "admin/user")
    throw Error("اجازهٔ تغییر این حساب را نداری.");
  if (r.status === 413 && route === "admin/image")
    throw Error("حجم تصویر باید حداکثر ۱٫۲ مگابایت باشد.");
  if (!r.ok)
    throw Error(
      typeof r.data?.error === "string" && route === "admin/save" ? r.data.error :
      r.status === 429
        ? t(
            "کمی صبر کن و دوباره امتحان کن.",
            "Please wait and try again.",
            "انتظر قليلًا ثم حاول مجددًا.",
          )
        : error + " (" + r.status + ")",
    );
  return r.data;
}
window.addEventListener("unhandledrejection", (e) => {
  if(e.reason?.code !== "cancelled") toast(e.reason?.message || error);
});
const go = assignPage;
// Only the route's primary data dismisses the initial overlay. Secondary shelves
// and background refreshes keep their existing local skeletons.
function usePageReady(ready:boolean){
  React.useLayoutEffect(()=>{if(ready)pageContentReady();},[ready]);
}
function useLoad(url: string): [any, () => void] {
  const [v, set] = state<any>(null), [n, refresh] = state(0);
  const retry = React.useCallback(() => refresh(x => x + 1), []);
  effect(() => {
    const controller = new AbortController();
    let interrupted = false;
    set(null);
    const online = () => { if (interrupted) retry(); };
    window.addEventListener("online", online);
    if (url) api(url, undefined, controller.signal)
      .then(x => { if (!controller.signal.aborted) set(x); })
      .catch(e => {
        if (controller.signal.aborted) return;
        interrupted = recoverable(e);
        set({ failure: e.message, retry });
      });
    return () => { controller.abort(); window.removeEventListener("online", online); };
  }, [url, n, retry]);
  return [v, retry];
}
// useLoad plus silent refreshes (timer or changed stamp) without a skeleton flash.
function useLive(url: string, every = 0, stamp: unknown = 0): [any, () => void] {
  const [first, again] = useLoad(url);
  const [next, setNext] = state<{ url: string; data: any } | null>(null);
  const serial=useRef(0);
  const manual=useRef<AbortController|null>(null);
  const poll = React.useCallback((signal: AbortSignal) => {
    if (!url || document.hidden) return;
    const seq=++serial.current;
    void api(url, undefined, signal)
      .then((data) => { if (!signal.aborted && seq===serial.current) setNext({ url, data }); })
      .catch(() => {});
  }, [url]);
  effect(() => {
    if (!every) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => poll(controller.signal), every);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [poll, every]);
  effect(() => {
    if (!stamp) return;
    const controller = new AbortController();
    poll(controller.signal);
    return () => controller.abort();
  }, [stamp]);
  const reload=React.useCallback(()=>{
    if(!first||first.failure){setNext(null);again();return;}
    manual.current?.abort();manual.current=new AbortController();poll(manual.current.signal);
  },[first,again,poll]);
  effect(()=>()=>manual.current?.abort(),[url]);
  return [next?.url === url ? next.data : first, reload];
}
function Loading({ v, kind = "panel" }: any) {
  if (v?.failure) return (
    <section className="load-error" role="alert">
      <span>{v.failure}</span>
      <button type="button" onClick={v.retry || (() => reloadPage())}>{t("تلاش دوباره", "Try again", "حاول مجددًا")} ↻</button>
    </section>
  );
  return <section className={"okima-skeleton sk-" + kind} role="status" aria-busy="true"
    aria-label={t("در حال بارگذاری", "Loading", "جارٍ التحميل")}>
    {kind === "boot" ? <><Brand/><p>{t("در حال آماده‌سازی اوکیما…", "Preparing Okima…", "جارٍ إعداد أوكيما…")}</p></>
    : kind === "home" ? <><div className="sk-hero sk-block"/><div className="sk-line sk-block"/><SkeletonCards/></>
    : kind === "cards" ? <SkeletonCards/> : kind === "show" ? <><div className="sk-video sk-block"/><div className="sk-line sk-block"/><div className="sk-line short sk-block"/></>
    : <><div className="sk-line sk-block"/><div className="sk-line short sk-block"/><div className="sk-line sk-block"/></>}
  </section>;
}
function SkeletonCards(){
  return <div className="sk-cards" aria-hidden="true">{Array.from({length:6}, (_, i) =>
    <div key={i}><div className="sk-block sk-poster"/><div className="sk-block sk-line short"/></div>)}</div>;
}
function ConnectionBanner(){
  const [offline, setOffline] = state(navigator.onLine === false);
  effect(() => {
    const update = () => setOffline(navigator.onLine === false);
    window.addEventListener("online", update); window.addEventListener("offline", update);
    return () => {window.removeEventListener("online", update);window.removeEventListener("offline", update);};
  }, []);
  return offline ? <div className="connection-banner" role="status">{t("اینترنت قطع است · پس از اتصال دوباره تلاش می‌کنیم", "Offline · reconnect to continue", "لا يوجد اتصال · أعد الاتصال للمتابعة")}</div> : null;
}
const title = (v: Row) => v.title || v.name;
const line = (v: Row) =>
  [
    v.year,
    v.studio,
    v.score ? "★ " + v.score / 10 : "",
    Array.isArray(v.genres)
      ? v.genres.join(lang === "en" ? ", " : "، ")
      : String(v.genres || v.info || ""),
  ]
    .filter(Boolean)
    .join("  ·  ");
// Reserve the same artwork geometry while fetching; only the real hero is eager.
const Art = React.memo(function Art({ src, hero = false, priority = false }: any) {
  const [bad, set] = state("");
  const [loaded, ready] = state("");
  const classes = hero ? "wide" : "poster";
  return src && bad !== src ? (
    <img
      className={classes + (loaded === src ? " art-ready" : " art-loading")}
      alt=""
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      fetchPriority={priority ? "high" : "low"}
      src={src}
      onLoad={() => ready(src)}
      onError={() => set(src)}
    />
  ) : (
    <div className={classes + " blank"} aria-hidden="true" />
  );
});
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
            {s.score ? " · ★ " + Number((s.score / 10).toFixed(1)) : ""}
          </small>
        </a>
      ))}
    </div>
  );
}
function History({ alerts = false }) {
  return alerts ? <AlertHistory/> : <Account/>;
}
const alertKey=()=> "okima:alerts:"+me.historyKey;
function AlertHistory(){
  const [rows]=useLoad("alerts");
  effect(()=>{if(Array.isArray(rows)&&rows.length&&me.historyKey)storeValue(alertKey(),String(Math.max(Number(stored(alertKey()))||0,...rows.map(x=>Number(x.added)||0))));},[rows]);
  usePageReady(!!rows);
  if(!rows||rows.failure)return <Loading v={rows}/>;
  return <>
    <h2>{t("قسمت‌های جدید فهرست من","New episodes","أحدث الحلقات")}</h2>
    {rows.length ? <div className="stack">{rows.map((x:Row,i:number)=>
      <a className="box" key={i} href={"/anime/"+x.show}><bdi>{x.title}</bdi> · {seasonLabel} {x.season} · {epLabel} {x.ep}</a>
    )}</div> : <p>{t("هنوز موردی ثبت نشده است.","Nothing here yet","لا توجد نتائج")}</p>}
  </>;
}
function About({a,full=false}:{a?:Row;full?:boolean}){
  if(!a)return null;
  const status=a.status==="RELEASING"?t("در حال پخش","Airing","يُعرض الآن"):a.status==="FINISHED"?t("پایان‌یافته","Finished","منتهٍ"):"";
  const facts=[a.year,a.movie?t("فیلم","Movie","فيلم"):a.count?a.count+" "+epLabel:"",a.score?"★ "+a.score/10:"",status,a.studio].filter(Boolean);
  const genres:string[]=Array.isArray(a.genres)?a.genres.slice(0,3):[];
  return <>
    {facts.length>0&&<span className="ac-facts">{facts.map((f,i)=><bdi key={i}>{f}</bdi>)}</span>}
    {genres.length>0&&<span className="ac-genres">{genres.map(g=><i key={g}>{g}</i>)}</span>}
    {full&&a.desc&&<span className="ac-desc" dir="auto">{a.desc}</span>}
  </>;
}
function ViewingHistory(){
  const [index,setIndex]=state(0);
  const pageSize=12;
  const [rows,refresh]=useLoad("history?"+new URLSearchParams({limit:String(pageSize+1),offset:String(index*pageSize)}));
  effect(()=>{
    let live=true;
    if(me.historyKey&&pendingPositions(me.historyKey).length){
      void flushPositions(me.historyKey).then(()=>{if(live)refresh();});
    }
    return()=>{live=false;};
  },[refresh]);
  const list=Array.isArray(rows)?rows.slice(0,pageSize):[];
  const more=Array.isArray(rows)&&rows.length>pageSize;
  return <section className="viewing-history history-profile">
    {!rows||rows.failure?<Loading v={rows}/>:list.length?<div className="stack vh-list">
    {list.map((x:Row)=>{
      const pct=x.duration>0?Math.min(100,Math.max(0,Math.floor(100*x.pos/x.duration))):0;
      const done=x.duration>0&&x.pos/x.duration>=0.96;
      return <a className="vh-item" key={x.media} href={"/watch/"+encodeURIComponent(x.show)+"/"+encodeURIComponent(x.media)}>
        <div className="vh-art"><Art hero src={x.banner||x.cover}/><span className={done?"vh-completed":""}><PlayerIcon name={done?"check":"play"}/></span></div>
        <div className="vh-info"><strong dir="auto">{x.title||x.name}</strong><small>{seasonLabel} {x.season} · {epLabel} {x.ep}{x.version?" · "+x.version:""}</small>
            <About a={x.about}/>
        <div className="vh-progress"><progress max={100} value={pct}/><small>{pct}%</small></div>
        <div className="vh-meta"><span className={done?"vh-done":""}>{!done&&!!x.watched?t("بازتماشا · ","Rewatch · ","إعادة المشاهدة · "):""}{done?t("دوباره تماشا","Watch again","شاهد مجددًا"):t("ادامه از","Resume at","استئناف من")+" "+secondsLabel(x.pos)}</span>
        {Number.isFinite(Number(x.stamp))&&Number(x.stamp)>0&&<time dateTime={new Date(Number(x.stamp)).toISOString()}>{new Date(Number(x.stamp)).toLocaleDateString(lang==="fa"?"fa-IR":lang==="ar"?"ar":"en-US",{month:"short",day:"numeric",year:"numeric"})}</time>}</div></div>
      </a>;
    })}
    </div>:<p className="vh-empty">{t("هنوز موردی در این بخش ثبت نشده است.","Nothing here yet.","لا يوجد سجل في هذا القسم.")}</p>}
    {(index>0||more)&&<div className="vh-pagination"><button type="button" disabled={!rows||index===0} onClick={()=>setIndex(i=>i-1)}>{t("قبلی","Previous","السابق")}</button><small>{t("صفحه","Page","صفحة")} {index+1}</small><button type="button" disabled={!more} onClick={()=>setIndex(i=>i+1)}>{t("بعدی","Next","التالي")}</button></div>}
  </section>;
}
function UserStats(){
  const [data,reload]=useLoad("stats"),[recent,reloadRecent]=useLoad("history?limit=8"),
    [tab,setTab]=state(location.pathname==="/history"?"history":"watching");
  effect(()=>{
    let live=true;
    if(me.historyKey&&pendingPositions(me.historyKey).length)
      void flushPositions(me.historyKey).then(()=>{if(live){reload();reloadRecent();}});
    return()=>{live=false;};
  },[reload,reloadRecent]);
  if(!data||data.failure)return <Loading v={data}/>;
  const num=(n:number)=>n.toLocaleString(lang==="fa"?"fa-IR":lang==="ar"?"ar-EG":"en-US");
  const done=data.shows.filter((x:Row)=>x.done>=x.total),watching=data.shows.filter((x:Row)=>x.done<x.total);
  const shows=tab==="done"?done:watching;
  return <div className="us">
    <section className="us-hero">
      <h2>{t("زمان تماشای تو","Your watch time","وقت مشاهدتك")}</h2>
      <p className="us-time"><b>{num(Math.floor(data.seconds/3600))}</b> {t("ساعت","hours","ساعة")} <b>{num(Math.floor(data.seconds%3600/60))}</b> {t("دقیقه","minutes","دقيقة")}</p>
      <dl>{[
        [data.episodes,t("قسمت دیده‌شده","Episodes watched","حلقة شوهدت")],
        [done.length,t("انیمهٔ تمام‌شده","Anime finished","أنمي مكتمل")],
        [watching.length,t("در حال دیدن","Watching","قيد المشاهدة")],
        [data.downloads,t("دانلود","Downloads","تنزيل")],
      ].map(([n,label])=><div key={String(label)}><dt>{label}</dt><dd>{num(Number(n))}</dd></div>)}</dl>
    </section>
    {Array.isArray(recent)&&recent.length>0&&<section>
      <h3>{t("آخرین قسمت‌هایی که دیدی","Last watched episodes","آخر الحلقات")}</h3>
      <div className="us-film ac-list">{recent.slice(0,4).map((x:Row)=>{
        const left=x.duration>0?Math.max(0,Math.round((x.duration-x.pos)/60)):0;
        return <a className="ac-row" key={x.media} href={"/watch/"+encodeURIComponent(x.show)+"/"+encodeURIComponent(x.media)}>
          <Art src={x.cover||x.banner}/>
          <span className="ac-body">
            <strong dir="auto">{x.title||x.name}</strong>
            <b>{seasonLabel} {num(x.season)} · {epLabel} {num(x.ep)}</b>
            <About a={x.about}/>
            <progress max={x.duration||1} value={x.pos}/>
            <small>{x.duration>0&&x.pos/x.duration>=0.96?t("دیده شد","Watched","تمت المشاهدة"):left?num(left)+" "+t("دقیقه مانده","minutes left","دقيقة متبقية"):""}{Number(x.stamp)>0?" · "+new Date(Number(x.stamp)).toLocaleDateString(lang==="fa"?"fa-IR":lang):""}</small>
          </span>
        </a>;})}</div>
    </section>}
    <div className="us-tabs" role="group">{[
      ["watching",t("در حال دیدن","Watching","قيد المشاهدة")],
      ["done",t("تمام‌شده","Finished","مكتمل")],
      ["history",t("تاریخچهٔ تماشا","Watch history","سجل المشاهدة")],
    ].map(([v,label])=><button key={v} type="button" aria-pressed={tab===v} onClick={()=>setTab(v)}>{label}</button>)}</div>
    {tab==="history"?<ViewingHistory/>:shows.length?<div className="us-grid ac-list">{shows.map((x:Row)=><a className="ac-row" key={x.id} href={"/anime/"+x.id}>
        <Art src={x.cover}/>
        <span className="ac-body">
          <strong dir="auto">{x.title}</strong>
          <About a={x.about} full/>
          <progress max={x.total} value={x.done}/>
          <small>{num(x.done)} / {num(x.total)} {epLabel}</small>
        </span></a>)}</div>
    :<p className="us-empty">{tab==="done"?t("هنوز انیمه‌ای را کامل ندیده‌ای.","No finished anime yet.","لا يوجد أنمي مكتمل بعد."):t("انیمه‌ای را شروع کن تا اینجا دیده شود.","Start an anime and it will appear here.","ابدأ أنمي ليظهر هنا.")} <a href="/browse">{t("مرور انیمه‌ها","Browse anime","تصفح الأنمي")}</a></p>}
  </div>;
}
function ExploreIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    action:
      "M4 2h3l10 12-3 3L4 5zM13 18l5-5m-2 3 5 5M17 2h3v3l-5 5-2-2zM9 14l-2 3-3 3m2-7 5 5",
    adventure:
      "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM17 7l-3 7-7 3 3-7zM10 10l4 4",
    fantasy:
      "M9.5 4c1.2 5.3 2.5 6.6 7.5 8-5 1.3-6.3 2.7-7.5 8C8.1 14.7 7 13.3 2 12c5-1.4 6.1-2.7 7.5-8ZM19 2v6m-3-3h6m-3 11v5m-2.5-2.5h5",
    romance: "M12 21 3.5 12C-2 5 7 .2 12 6.5 17 .2 26 5 20.5 12z",
    mystery:
      "M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-2 6 6 6M8 8c0-3 5-3 4 0 0 1-2 1-2 3m0 3h.1",
    comedy:
      "M3 4q9 3 18 0v6q0 8-9 12-9-4-9-12ZM6 10q2-3 4 0m4 0q2-3 4 0m-10 4q4 6 8 0",
    drama:
      "M4 3c5 3 11 3 16 0v7c0 6-4 10-8 12-4-2-8-6-8-12ZM7 10l3 1m4 0 3-1m-8 7q3-4 6 0",
    scifi:
      "M3 12a9 9 0 0 1 17-4M21 12A9 9 0 0 1 4 16M6 9c-13 10 6 7 14 2 5-4 0-5-6-3",
    horror: "M4 21V10a8 8 0 0 1 16 0v11l-4-2-4 2-4-2zM9 9v2m6-2v2m-4 4h2",
    crime:
      "M5 12V9a7 7 0 0 1 14 0v3M5 12c-4 0-3 5 1 5h2v4h8v-4h2c4 0 5-5 1-5Zm3-2v2m8-2v2m-4 5v4",
    sports:
      "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2v20M5 5q10 7 0 14m14 0Q9 12 19 5",
    music:
      "M9 18V6l12-3v12M9 18a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0Zm12-3a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0Z",
    other: "M3 4h18v16H3ZM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4M7 12h10",
    filter:
      "M3 6h5m4 0h9M3 12h10m4 0h4M3 18h3m4 0h11M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM10 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  };
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      <path d={Object.hasOwn(paths, name) ? paths[name] : paths.other} />
    </svg>
  );
}
const genreName = (x: Row) => x[lang] || x.fa;
const byGenre = t("انیمه بر اساس ژانر", "Anime by genre", "الأنمي حسب النوع");
const aiLabel = t("جست‌وجوی هوشمند", "Smart search", "بحث ذكي");
function GenreShelf() {
  const [genres] = useLoad("genres"),
    [open, expand] = state(false);
  if (!genres) return null;
  if (genres.failure) return <Loading v={genres} />;
  return (
    <section className="home-shelf genres">
      <div className="genre-top">
        <h2>{byGenre}</h2>
        {genres.length > 8 && (
          <button aria-expanded={open} onClick={() => expand(!open)}>
            {open
              ? t("کمتر", "Show less", "عرض أقل")
              : t("همهٔ ژانرها", "All genres", "كل الأنواع")}
            <AccountIcon name="chevron" />
          </button>
        )}
      </div>
      {genres.length ? (
        <div className="genre-grid">
          {genres.slice(0, open ? genres.length : 8).map((g: Row) => (
            <a key={g.key} href={"/browse?genres=" + encodeURIComponent(g.key)}>
              <ExploreIcon name={g.key} />
              <span>
                <strong>{genreName(g)}</strong>
                <small>
                  {Number(g.count).toLocaleString(lang)}{" "}
                  {t("عنوان", g.count === 1 ? "title" : "titles", "عمل")}
                </small>
              </span>
              <AccountIcon name="chevron" />
            </a>
          ))}
        </div>
      ) : (
        <p>
          {t(
            "هنوز برای آثار منتشرشده ژانری ثبت نشده است.",
            "No genres available yet.",
            "لا توجد أنواع مسجّلة بعد.",
          )}
        </p>
      )}
    </section>
  );
}
function SoloCard({ item }: { item: Row }) {
  return (
    <a className="card single-card" href={"/anime/" + item.id}>
      <Art src={item.cover} />
      <div>
        <strong dir="auto">{title(item)}</strong>
        <small>
          {[
            item.year,
            item.movie
              ? t("فیلم", "Movie", "فيلم")
              : t("سریال", "Series", "مسلسل"),
            item.studio,
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
        {item.desc && <p dir="auto">{item.desc}</p>}
        {item.progress > 0 && <progress value={item.progress} max="1" />}
      </div>
      <PlayerIcon name="play" />
    </a>
  );
}
function Shelf({
  label,
  list,
  skip,
}: {
  label: string;
  list: Row[];
  skip?: Row[];
}) {
  if (!list || (list as any).failure) return <section className="home-shelf"><h2>{label}</h2><Loading v={list} kind="cards"/></section>;
  if (!Array.isArray(list) || !list.length) return null;
  if (
    skip &&
    skip.length === list.length &&
    list.every((x) => skip.some((y) => x.id === y.id))
  )
    return null;
  return (
    <section className="home-shelf">
      <h2>{label}</h2>
      {list.length === 1 ? <SoloCard item={list[0]} /> : <Cards list={list} />}
    </section>
  );
}

function Home() {
  const [rows] = useLoad("list"),
    [series] = useLoad("list?movie=0&sort=score"),
    [movies] = useLoad("list?movie=1&sort=score"),
    [recent] = useLoad("list?sort=latest"),
    [i, slide] = state(0);
  usePageReady(!!rows);
  if (!rows || rows.failure) return <Loading v={rows} kind="home" />;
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
        <div className="home-art">
          <Art hero priority src={v.banner || v.cover} />
        </div>
        <div className="home-copy">
          <span className="home-kicker">
            {t("پیشنهاد اوکیما", "Featured", "مختارات أوكيما")}
          </span>
          <h1 dir="auto">{title(v)}</h1>
          <div className="home-meta">
            {v.year && <span>{v.year}</span>}
            {!!v.score && <span>★ {v.score / 10}</span>}
            <span>
              {v.movie
                ? t("فیلم", "Movie", "فيلم")
                : t("سریال", "Series", "مسلسل")}
            </span>
          </div>
          <p dir="auto">{v.desc}</p>
          <a className="primary home-watch" href={"/anime/" + v.id}>
            <PlayerIcon name="play" />
            {t("مشاهدهٔ اثر", "Watch now", "شاهد الآن")}
          </a>
          {pool.length > 1 && (
            <div className="dots">
              {pool.map((_: any, j: number) => (
                <button
                  aria-label={t("اسلاید ", "Slide ", "شريحة ") + (j + 1)}
                  aria-pressed={j === i}
                  key={j}
                  onClick={() => slide(j)}
                  className={j === i ? "active" : ""}
                />
              ))}
            </div>
          )}
        </div>
      </section>
      <Shelf label={t("تازه‌ها", "Latest", "الأحدث")} list={recent} />
      <GenreShelf />
      <Shelf
        label={t("فیلم‌های سینمایی", "Movies", "أفلام")}
        list={movies}
        skip={recent}
      />
      <Shelf
        label={t("سریال‌ها", "Series", "مسلسلات")}
        list={series}
        skip={recent}
      />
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
  const [genres] = useLoad("genres");
  const [input, change] = state(() => Object.fromEntries(params));
  const [advanced, open] = state(false);
  const [rows, update] = state<Row[]>([]),
    [more, next] = state(false),
    [shown, show] = state(24);
  const [busy, loading] = state(true),
    [mode, status] = state(""),
    [failure, fail] = state("");
  usePageReady(!busy);
  const [request, run] = state(() => ({
    filter: input,
    smart: params.has("q") && params.get("smart") === "1",
  }));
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
  const serial = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);
  const { filter, smart } = request;
  const ranked = !!(filter.q?.trim() || filter.genres);
  const saved = !!input.saved;
  const available: Row[] = Array.isArray(genres) ? genres : [];
  const picked = available.find(
    (g) => g.key === input.genres || [g.fa, g.en, g.ar].includes(input.genres),
  );
  const select = (name: string) => ({
    name,
    value: input[name] || "",
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      patch(name, e.currentTarget.value),
  });
  const filters = {
    year: t("سال", "Year", "السنة"),
    quality: t("کیفیت", "Quality", "الجودة"),
    lang: t("زبان", "Language", "اللغة"),
    collection: t("مجموعه", "Collection", "المجموعة"),
  };
  const options = { ...filters, movie: "", status: "", sort: "", genres: "" };
  const count = Object.keys(options).filter(
    (k) => input[k] && k !== "genres",
  ).length;
  function search(data: Record<string, string>, ai: boolean) {
    const cleaned = Object.fromEntries(
      Object.entries(data).filter(
        ([k, v]) =>
          v.trim() && ["q", "saved", ...Object.keys(options)].includes(k),
      ),
    );
    const url = new URLSearchParams(cleaned);
    if (ai && cleaned.q) url.set("smart", "1");
    history.replaceState(
      null,
      "",
      location.pathname + (url.size ? "?" + url : ""),
    );
    serial.current++;
    activeRequest.current?.abort();
    change(data);
    run({ filter: cleaned, smart: ai && !!cleaned.q });
    fail("");
    loading(true);
    status("");
    next(false);
    show(24);
    update([]);
  }
  function patch(k: string, v: string) {
    search({ ...input, [k]: v }, k !== "q" && smart);
  }
  function submit(q = input.q || "") {
    const value = q.trim().slice(0, 320);
    if (value) {
      const items = Array.from(new Set([value, ...terms])).slice(0, 8);
      save(items);
      try {
        localStorage.setItem("terms", JSON.stringify(items));
      } catch {}
    }
    search({ ...input, q: value }, !!value);
  }
  async function load(start: number) {
    const seq = ++serial.current;
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    loading(true);
    fail("");
    try {
      if (ranked) {
        const result = await api("search", { ...filter, smart }, controller.signal);
        if (seq === serial.current) {
          update(result.items);
          status(result.mode);
          next(false);
        }
      } else {
        const url = new URLSearchParams(filter);
        url.set("offset", String(start));
        if (!url.has("sort")) url.set("sort", "latest");
        const list = await api("list?" + url, undefined, controller.signal);
        if (seq === serial.current) {
          update((old) => (start ? [...old, ...list] : list));
          next(list.length === 24);
        }
      }
    } catch (err: any) {
      if (seq === serial.current) fail(err.message || error);
    } finally {
      if (seq === serial.current) loading(false);
    }
  }
  effect(() => {
    const timer = setTimeout(() => load(0), !smart && filter.q ? 340 : 0);
    return () => {
      clearTimeout(timer);
      serial.current++;
      activeRequest.current?.abort();
    };
  }, [request]);
  const hints = [
    t("شبیه وان پیس", "Something like One Piece", "شيء مثل ون بيس"),
    t("اکشن بدون ترس", "Action without horror", "أكشن بدون رعب"),
    t(
      "معمایی با پایان غافلگیرکننده",
      "Mystery with a twist",
      "غموض بنهاية مفاجئة",
    ),
  ];
  const alerts: Record<string, string> = {
    ai: t("نتایج جست‌وجوی هوشمند", "AI search results", "نتائج البحث الذكي"),
    preview: t("نتایج اولیه", "Quick results", "نتائج أولية"),
    limited: t(
      "سهمیهٔ جست‌وجوی هوشمند فعلاً پر شده. نتایج از آرشیو سایت هستند.",
      "AI limit reached. Showing local matches.",
      "تم بلوغ حد البحث الذكي. هذه نتائج محلية.",
    ),
    unavailable: t(
      "Gemini فعلاً در دسترس نیست. نتایج از آرشیو سایت هستند.",
      "Gemini is unavailable. Showing local matches.",
      "خدمة Gemini غير متاحة. هذه نتائج محلية.",
    ),
    unconfigured: t(
      "جست‌وجوی هوشمند فعال نشده. نتایج از آرشیو سایت هستند.",
      "AI is not configured. Showing local matches.",
      "البحث الذكي غير مفعّل. هذه نتائج محلية.",
    ),
  };
  return (
    <SiteLayout
      catalog={{
        value: input.q || "",
        edit: (value) => patch("q", value),
        submit: () => submit(),
        busy: smart && busy,
      }}
    >
      <section className="finder">
        <form
          className="search-panel"
          onSubmit={(e) => {
            e.preventDefault();
            if (!input.q?.trim()) {
              document.querySelector<HTMLInputElement>(".quick input")?.focus();
              return;
            }
            submit();
          }}
        >
          <div className="search-line">
            <h1>{saved ? t("فهرست من", "My list", "قائمتي") : aiLabel}</h1>
            <button className="primary find-submit" disabled={smart && busy}>
              <ExploreIcon name="fantasy" />
              {t("جست‌وجو", "Search", "بحث")}
            </button>
            <button
              type="button"
              className="filter-toggle"
              aria-expanded={advanced}
              aria-controls="filters"
              onClick={() => open(!advanced)}
            >
              <ExploreIcon name="filter" />
              {t("فیلترها", "Filters", "عوامل التصفية")}
              {count ? " (" + count + ")" : ""}
            </button>
          </div>
          <div id="filters" hidden={!advanced}>
            <label>
              {t("ژانر", "Genre", "النوع")}
              <select {...select("genres")}>
                <option value="">
                  {t("همهٔ ژانرها", "All genres", "كل الأنواع")}
                </option>
                {input.genres &&
                  !available.some((g) => g.key === input.genres) && (
                    <option value={input.genres}>{input.genres}</option>
                  )}
                {available.map((g) => (
                  <option key={g.key} value={g.key}>
                    {genreName(g)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("نوع اثر", "Format", "نوع العمل")}
              <select {...select("movie")}>
                <option value="">{t("همه", "All", "الكل")}</option>
                <option value="0">{t("سریال", "Series", "مسلسل")}</option>
                <option value="1">{t("فیلم", "Movie", "فيلم")}</option>
              </select>
            </label>
            <label>
              {t("وضعیت پخش", "Status", "حالة العرض")}
              <select {...select("status")}>
                <option value="">{t("همه", "All", "الكل")}</option>
                {Object.entries(statuses).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("مرتب‌سازی", "Order", "الترتيب")}
              <select {...select("sort")}>
                <option value="">
                  {ranked
                    ? t("مرتبط‌ترین", "Relevance", "الأكثر صلة")
                    : t("پیش‌فرض", "Default", "افتراضي")}
                </option>
                <option value="latest">
                  {t("تازه‌ها", "Latest", "الأحدث")}
                </option>
                <option value="score">
                  {t("امتیاز", "Rating", "التقييم")}
                </option>
                <option value="name">{t("نام", "Title", "الاسم")}</option>
              </select>
            </label>
            {Object.entries(filters).map(([k, label]) => (
              <label key={k}>
                {label}
                <input
                  {...select(k)}
                  placeholder={t("همه", "Any", "الكل")}
                  maxLength={80}
                  inputMode={k === "year" ? "numeric" : "text"}
                />
              </label>
            ))}
            <button
              type="button"
              onClick={() =>
                search({ q: input.q || "", saved: input.saved || "" }, smart)
              }
            >
              {t("پاک کردن فیلترها", "Reset filters", "مسح الفلاتر")}
            </button>
          </div>
          {input.genres && (
            <button
              className="genre-chip"
              type="button"
              onClick={() => patch("genres", "")}
            >
              <ExploreIcon name={picked?.key || "other"} />
              {picked ? genreName(picked) : input.genres}
              <PlayerIcon name="close" />
            </button>
          )}
          {!input.q && !saved && !input.genres && (
            <div className="hints">
              {hints.map((v) => (
                <button type="button" key={v} onClick={() => submit(v)}>
                  {v}
                </button>
              ))}
            </div>
          )}
          <small className="ai-note">
            {t(
              "با انتخاب «جست‌وجو» فقط متن درخواست به Gemini ارسال می‌شود.",
              "Only your submitted query is sent to Gemini.",
              "عند البحث يُرسل نص طلبك فقط إلى Gemini.",
            )}
          </small>
        </form>
        {!input.q && !!terms.length && (
          <div className="hints history-terms">
            {terms.map((v) => (
              <button key={v} onClick={() => submit(v)}>
                {v}
              </button>
            ))}
            <button
              onClick={() => {
                save([]);
                clearValue("terms");
              }}
            >
              {t("پاک کردن سابقه", "Clear history", "مسح السجل")}
            </button>
          </div>
        )}
        <div className="search-status" role="status" aria-live="polite">
          {busy ? (
            smart ? (
              t(
                "در حال بررسی درخواستت…",
                "Understanding your query…",
                "جارٍ تحليل طلبك…",
              )
            ) : (
              t("در حال جست‌وجو…", "Searching…", "جارٍ البحث…")
            )
          ) : failure ? (
            <button onClick={() => load(0)}>{failure} ↻</button>
          ) : (
            ranked && (
              <>
                <span>{alerts[mode] || t("نتایج", "Results", "النتائج")}</span>
                <span>
                  {rows.length.toLocaleString(lang)}{" "}
                  {t("عنوان", "titles", "عمل")}
                </span>
              </>
            )
          )}
        </div>
        {busy && rows.length === 0 ? <Loading kind="cards"/> : rows.length === 1 ? (
          <div className="home-shelf single-result">
            <SoloCard item={rows[0]} />
          </div>
        ) : (
          <Cards list={ranked ? rows.slice(0, shown) : rows} grid />
        )}
        {!busy &&
          !failure &&
          ((ranked ? shown < rows.length : more) ? (
            <button
              className="more-results"
              onClick={() => (ranked ? show(shown + 24) : load(rows.length))}
            >
              {t("نمایش بیشتر", "Show more", "المزيد")}
            </button>
          ) : (
            !rows.length && (
              <p>
                {t(
                  "اثری با این مشخصات پیدا نشد.",
                  "No matching titles.",
                  "لم يتم العثور على نتائج.",
                )}
              </p>
            )
          ))}
      </section>
    </SiteLayout>
  );
}
function PlayerIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    gear: "M9 4l.5-2h5l.5 2 2 1.2 2.1-.6 2.5 4.2-1.6 1.5v3.4l1.6 1.5-2.5 4.2-2.1-.6-2 1.2-.5 2h-5L9 20l-2-1.2-2.1.6-2.5-4.2L4 13.7v-3.4L2.4 8.8l2.5-4.2 2.1.6ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
    quality: "M3 5h18v13H3zM8 21h8",
    cc: "M2 5h20v14H2ZM10 10a2.5 2.5 0 1 0 0 4m8-4a2.5 2.5 0 1 0 0 4",
    pip: "M3 18V4h18v5M10 11h12v9H10Z",
    cast: "M3 9V4h18v15h-6M2 12a9 9 0 0 1 9 9M2 16a5 5 0 0 1 5 5M2 20h1",
    speed: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 6v6l4 2",
    check: "m4 12 5 5 11-11",
    plus: "M12 4v16M4 12h16",
    close: "M5 5l14 14M19 5 5 19",
    film: "M3 4h18v16H3ZM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4M7 12h10",
    download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    share:
      "M9 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM21 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM9 11l6-4M9 13l6 4",
    play: "M6 4l14 8-14 8Z",
    pause: "M7 4h2v16H7zM15 4h2v16h-2z",
    back: "M8 3 3 8l5 4M3 8h9a8 8 0 1 1-7 12",
    forward: "m16 3 5 5-5 4m5-4h-9a8 8 0 1 0 7 12",
    full: "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5",
    volume: "M3 9h4l5-4v14l-5-4H3Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
    mute: "M3 9h4l5-4v14l-5-4H3Zm13 0 6 6m0-6-6 6",
    upload: "M3 7h7l2 2h9v11H3ZM12 12v6m-3-3h6",
  };
  return (
    <svg
      viewBox="0 0 24 24"
      fill={["play", "pause"].includes(name) ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
      {(name === "back" || name === "forward") && (
        <text
          x="12"
          y="17"
          textAnchor="middle"
          fontSize="7"
          stroke="none"
          fill="currentColor"
        >
          10
        </text>
      )}
    </svg>
  );
}
function decodeSubtitle(buffer: ArrayBuffer, encoding = "auto"): string {
  const b = new Uint8Array(buffer);
  if (encoding !== "auto") return new TextDecoder(encoding).decode(b);
  if (b[0] === 255 && b[1] === 254)
    return new TextDecoder("utf-16le").decode(b);
  if (b[0] === 254 && b[1] === 255)
    return new TextDecoder("utf-16be").decode(b);
  let even = 0,
    odd = 0;
  const n = Math.min(b.length, 4096);
  for (let i = 0; i < n; i++)
    if (b[i] === 0) {
      if (i % 2) odd++;
      else even++;
    }
  if (odd > n / 8 && odd > even * 3)
    return new TextDecoder("utf-16le").decode(b);
  if (even > n / 8 && even > odd * 3)
    return new TextDecoder("utf-16be").decode(b);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {}
  return new TextDecoder("windows-1256").decode(b);
}
function Watch({ s, m, list, party }: { s: Row; m: Row; list: Row[]; party?: PartyLink }) {
  // In a watch party the shared settings belong to the room, not to this device.
  const locked = !!party && !party.controls;
  const partyRef = useRef(party);
  partyRef.current = party;
  const subKey = useRef("");
  const prefKey="okima:player:"+(me.historyKey||"guest");
  const [prefs]=state<Row>(()=>{try{const v=JSON.parse(stored(prefKey));return v&&typeof v==="object"?v:{};}catch{return {};}});
  const subController=useRef<AbortController|null>(null);
  const saveChain=useRef(Promise.resolve());
  function prefer(k:string,v:string|boolean){
    me.profile[k]=v;
    prefs[k]=v;storeValue(prefKey,JSON.stringify(prefs));
    if(!me.guest)saveChain.current=saveChain.current.then(async()=>{
      const response=await clockedFetch("/api/account",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({[k]:v}),keepalive:true,signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error("preferences");
    }).catch(()=>toast(t("تنظیم فقط روی این دستگاه ذخیره شد.","Saved on this device only.","حُفظ على هذا الجهاز فقط.")));
  }
  const shakaRef = useRef<any>(null),
    [embedded, setEmbedded] = state<any[]>([]),
    [embeddedId, setEmbeddedId] = state(-1),
    ref = useRef<HTMLVideoElement>(null),
    resumeAt = useRef(0),
    cleanupMedia = useRef<Promise<void>>(Promise.resolve()),
    [failed, fail] = state(false),
    [attempt, retry] = state(0),
    [engine, engineSet] = state<Hls | null>(null),
    [time, seek] = state(0),
    [duration, setDuration] = state(0),
    [playing, setPlaying] = state(false),
    [cues, setCues] = state<{ start: number; end: number; text: string }[]>([]),
    [offset, setOffset] = state(()=>party ? Number(party.view?.offset)||0 : Number(stored(prefKey+":offset:"+m.id))||0),
    [font, setFont] = state<number>(prefs.font||22),
    [color, setColor] = state<string>(prefs.color||"#ffffff"),
    [position, setPosition] = state<number>(prefs.position||12),
    [subName, setSubName] = state(""),
    [rate, setRate] = state(1),
    [muted, setMuted] = state(false);
  effect(()=>{if(locked)return;Object.assign(prefs,{font,color,position});storeValue(prefKey,JSON.stringify(prefs));},[font,color,position]);
  effect(()=>()=>subController.current?.abort(),[]);
  effect(()=>{if(!party)storeValue(prefKey+":offset:"+m.id,String(offset));},[offset,m.id]);
  const stage = useRef<HTMLDivElement>(null),
    tap = useRef({ at: 0, side: 0 });
  const hostOnly = () =>
    message(t("پخش را میزبان کنترل می‌کند.", "The host controls playback.", "المضيف يتحكم بالتشغيل."));
  const jump = (n: number) => {
    const v = ref.current;
    if (v) {
      v.currentTime = Math.max(
        0,
        Math.min(v.duration || Infinity, v.currentTime + n),
      );
      sync.seek(v.currentTime);
    }
  };
  const toggle = () => {
    if (locked) return hostOnly();
    const v = ref.current;
    if (v) {
      if (v.paused)
        v.play().catch(() =>
          message(t("پخش انجام نشد.", "Unable to play.", "تعذر التشغيل.")),
        );
      else v.pause();
    }
  };
  const [subEncoding, setSubEncoding] = state("auto"),
    subFile = useRef<File | null>(null);
  async function loadSub(file: File, encoding = subEncoding, signal?:AbortSignal) {
    if(!signal)subController.current?.abort();
    if (file.size > 5 * 1024 * 1024) {
      message(
        t(
          "حداکثر حجم زیرنویس ۵ مگابایت است.",
          "Maximum subtitle size is 5 MB.",
          "الحجم الأقصى للترجمة ٥ ميغابايت.",
        ),
      );
      return;
    }
    const raw = decodeSubtitle(await file.arrayBuffer(), encoding)
      .replace(/^\uFEFF/, "")
      .replace(/\r/g, "");
    if(signal?.aborted)return;
    const sec = (v: string) =>
      v
        .trim()
        .replace(",", ".")
        .split(":")
        .reduce((a, b) => a * 60 + Number(b), 0);
    const out: { start: number; end: number; text: string }[] = [];
    if (/\.ass$/i.test(file.name)) {
      let fields: string[] = [];
      let events = false;
      for (const line of raw.split("\n")) {
        if (line.startsWith("[")) events = /^\[Events\]/i.test(line);
        if (!events) continue;
        if (/^Format:/i.test(line))
          fields = line
            .slice(7)
            .split(",")
            .map((x) => x.trim().toLowerCase());
        if (/^Dialogue:/i.test(line) && fields.length) {
          const parts = line.slice(9).split(",");
          const ti = fields.indexOf("text"),
            si = fields.indexOf("start"),
            ei = fields.indexOf("end");
          if (ti < 0 || si < 0 || ei < 0) continue;
          out.push({
            start: sec(parts[si] || ""),
            end: sec(parts[ei] || ""),
            text: parts
              .slice(ti)
              .join(",")
              .replace(/\{[^}]*\}/g, "")
              .replace(/\\[Nn]/g, "\n"),
          });
        }
      }
    } else
      for (const block of raw.split(/\n\s*\n/)) {
        const lines = block.split("\n"),
          i = lines.findIndex((x) => x.includes("-->"));
        if (i < 0) continue;
        const [a, b] = lines[i].split("-->");
        out.push({
          start: sec(a),
          end: sec(b.trim().split(/\s+/)[0]),
          text: lines
            .slice(i + 1)
            .join("\n")
            .replace(/<[^>]*>/g, ""),
        });
      }
    const valid = out
      .map((x) => ({ ...x, text: x.text.trim() }))
      .filter(
        (x) =>
          Number.isFinite(x.start) && Number.isFinite(x.end) && x.end > x.start,
      );
    if (!valid.length) {
      message(
        t(
          "زیرنویس قابل خواندن نیست.",
          "Invalid subtitles.",
          "ملف الترجمة غير صالح.",
        ),
      );
      return;
    }
    shakaRef.current?.selectTextTrack(null);
    setEmbeddedId(-1);
    subFile.current = file;
    setCues(valid);
    enable(true);
    setSubName(file.name);
    if (ref.current)
      for (const tr of Array.from(ref.current.textTracks)) tr.mode = "disabled";
    return valid;
  }
  // A subtitle chosen by a controller is shown to everyone in the room.
  const shareSub = async (file: File, encoding?: string) => {
    const valid = await loadSub(file, encoding);
    if (valid && partyRef.current?.controls) await partyRef.current.uploadSub(file.name, valid, (v) => { subKey.current = "upload:" + v; });
  };
  const {ep,next,marks,subs}=React.useMemo(()=>{
    const ep=list.filter((x:Row)=>x.ep===m.ep&&x.season===m.season),
      firstNext=list.find((x:Row)=>x.season>m.season||(x.season===m.season&&x.ep>m.ep));
    return {ep,next:list.find((x:Row)=>x.season===firstNext?.season&&x.ep===firstNext?.ep&&x.version===m.version)||firstNext,
      marks:s.marks.find((x:Row)=>x.season===m.season&&x.ep===m.ep),
      subs:s.entries.filter((x:Row)=>x.kind==="sub"&&x.ep===m.ep&&x.season===m.season)};
  },[s,m,list]);
  const link = (x: Row) => "/watch/" + s.id + "/" + x.id;
  effect(() => {
    let live = true,
      h: Hls | undefined,
      sh: any,
      last = 0,
      fallback = false;
    const v = ref.current!;
    const controller = new AbortController();
    let lastSaved=-1, lastQueued=-1, lastStamp=0, attempted=false;
    const account=String(me.historyKey||"");
    const persist = (force=false) => {
      if(!account||!Number.isFinite(v.duration)||v.duration<=0||v.currentTime<=0||
         (!attempted&&!force))return;
      const pos=Math.min(v.duration,v.currentTime);
      if((lastQueued>0&&Math.abs(lastQueued-pos)<0.25) || (!force&&Math.abs(lastSaved-pos)<1))return;
      const stamp=Math.max(serverNow(),lastStamp+1);lastStamp=stamp;lastQueued=pos;
      void sendPosition(account,{id:m.id,pos,duration:v.duration,at:stamp}).then((ok:boolean)=>{
        if(ok)lastSaved=pos;
        else if(stamp===lastStamp)lastQueued=-1;
      });
    };
    let ticket="",renewAt=0,renewing=false;
    async function renew(){
      if(!live||!ticket||renewing||document.hidden||serverNow()<renewAt)return;
      renewing=true;
      try{await api("ticket",{id:m.id,renew:ticket},controller.signal);renewAt=serverNow()+7200000;}
      catch{if(live&&navigator.onLine&&serverNow()>renewAt+7100000){resumeAt.current=v.currentTime;ticket="";retry(n=>n+1);}}
      finally{renewing=false;}
    }
    const renewal=window.setInterval(renew,60000);
    document.addEventListener("visibilitychange",renew);
    const persistOnHide=()=>{if(document.hidden&&attempted)persist(true);};
    const persistOnExit=()=>{if(attempted)persist(true);};
    const persistOnOnline=()=>{void flushPositions(account);if(attempted)persist(true);};
    v.onloadedmetadata = () => {
      setDuration(v.duration);
      const at = Number(stored("continue:" + m.id,true));
      clearValue("continue:" + m.id,true);
      const pending=pendingPositions(account).find((x:Row)=>x.id===m.id&&x.at>Number(m.progressStamp||0));
      const remote=Number(m.pos)||0;
      const saved=pending?pending.pos:remote;
      const savedDuration=pending?pending.duration:Number(m.duration)||v.duration;
      if(partyRef.current){resumeAt.current=0;sync.apply(true);}
      else if(resumeAt.current>0 && resumeAt.current<v.duration){v.currentTime=resumeAt.current;resumeAt.current=0;}
      else if (at > 0 && at < v.duration) v.currentTime = at;
      else if (saved>0 && saved<v.duration && saved/savedDuration<0.96) v.currentTime=saved;
      lastSaved=v.currentTime;
      lastQueued=v.currentTime;
      v.playbackRate = [0.5,0.75,1,1.25,1.5,1.75,2].includes(+me.profile.speed)?+me.profile.speed:1;
      setRate(v.playbackRate);
    };
    v.ontimeupdate = () => {
      seek(v.currentTime);
      if(!v.paused){
        attempted=true;
        if(serverNow()-last>10000){last=serverNow();persist(true);}
      }
    };
    const markPlaying=()=>{attempted=true;};
    v.addEventListener("playing",markPlaying);
    v.onpause = () => {if(attempted)persist(true);};
    v.onseeked = () => {if(attempted)persist(true);};
    v.onended = () => {
      persist(true);
      if (partyRef.current) sync.ended();
      else if (next && me.profile.auto !== false) go(link(next));
    };
    window.addEventListener("pagehide", persistOnExit);
    document.addEventListener("visibilitychange",persistOnHide);
    window.addEventListener("online",persistOnOnline);
    async function init() {
      await cleanupMedia.current;
      if(!live)return;
      const { url } = await api("ticket", { id: m.id }, controller.signal);
      if (!live) return;
      ticket=url.split("/")[3];renewAt=serverNow()+7200000;
      if (/\.mkv$/i.test(m.name)) {
        try {
          const lib = await loadShaka();
          if (!live) return;
          lib.polyfill.installAll();
          if (!lib.Player.isBrowserSupported()) throw Error("Unsupported browser");
          sh = new lib.Player();
          shakaRef.current = sh;
          sh.configure({streaming:{bufferingGoal:22,rebufferingGoal:2,bufferBehind:15}});
          await sh.attach(v);
          if (!live) return;
          await sh.load(new URL(url, location.origin).href, undefined, "video/x-matroska");
          if (!live) return;
          fail(false);
          const variants = sh.getVariantTracks();
          const audioVariants = variants.filter((x: any, i: number) => variants.findIndex((y: any) => (y.audioId ?? y.language) === (x.audioId ?? x.language)) === i);
          const adapter = { audioLanguages:audioVariants.map((x:any)=>x.language),levels: [], currentLevel: -1,
            get audioTrack() { return audioVariants.findIndex((x: any) => sh.getVariantTracks().some((y: any) => y.active && (y.audioId ?? y.language) === (x.audioId ?? x.language))); },
            set audioTrack(i: number) { if (audioVariants[i]) sh.selectVariantTrack(audioVariants[i], true); }
          };
          engineSet(adapter as any);
          setTracks(audioVariants.map((x: any) => x.label || x.language || sourceLabel));
          const preferred = audioVariants.findIndex((x: any) => x.language === me.profile.audio);
          if (preferred >= 0) adapter.audioTrack = preferred;
          setAudio(adapter.audioTrack);
          const textTracks=sh.getTextTracks();
          setEmbedded(textTracks);
          const preferredText=textTracks.find((x:any)=>me.profile.sub==="embedded:"+x.language);
          sh.selectTextTrack(preferredText??null);
          if(preferredText)setEmbeddedId(preferredText.id);
          sh.addEventListener("error", (e: any) => { if (live && e.detail?.severity === 2) fail(true); });
          return;
        } catch (e) {
          console.warn("Okima MKV playback:", e);
          if (sh) { await sh.destroy().catch(() => {}); sh = undefined; }
          if (!live) return;
          shakaRef.current = null;
          v.src = url;
          return;
        }
      }
      const Player = m.name.toLowerCase().endsWith(".m3u8")
        ? (await import("hls.js")).default
        : null;
      if (!live) return;
      if (Player?.isSupported()) {
        h = new Player({maxBufferLength:25,maxMaxBufferLength:45,backBufferLength:20,maxBufferSize:32*1024*1024,capLevelToPlayerSize:true});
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
          if (i >= 0) {
            h!.currentLevel = i;
            setLevel(i);
          }
          const a = h!.audioTracks.findIndex(
            (l) => l.lang === me.profile.audio,
          );
          if (a >= 0) h!.audioTrack = a;
          setTracks(h!.audioTracks.map((x) => x.name || x.lang || sourceLabel));
          setAudio(a >= 0 ? a : h!.audioTrack);
        });
        h.on(Player.Events.AUDIO_TRACKS_UPDATED, () =>
          setTracks(h!.audioTracks.map((x) => x.name || x.lang || sourceLabel)),
        );
        h.on(Player.Events.AUDIO_TRACK_SWITCHED, (_, data) =>
          setAudio(data.id),
        );
        h.loadSource(url);
        h.attachMedia(v);
      } else v.src = url;
    }
    init().catch(() => {if(live)fail(true);});
    return () => {
      live = false;
      controller.abort();
      window.clearInterval(renewal);
      document.removeEventListener("visibilitychange",renew);
      window.removeEventListener("pagehide", persistOnExit);
      document.removeEventListener("visibilitychange",persistOnHide);
      window.removeEventListener("online",persistOnOnline);
      if(attempted)persist(true);
      v.removeEventListener("playing",markPlaying);
      v.onpause = null;
      v.onseeked = null;
      v.ontimeupdate = null;
      v.onended = null;
      v.onloadedmetadata = null;
      shakaRef.current = null;
      h?.destroy();
      v.pause();
      // Release decoder, source buffers and network activity before attaching a new engine.
      cleanupMedia.current=Promise.resolve(sh?sh.destroy():undefined).catch(()=>{}).then(()=>{
        v.removeAttribute("src");
        v.load();
      });
    };
  }, [attempt]);
  const [menu, setMenu] = state(""),
    [visible, show] = state(true),
    [full, setFull] = state(false),
    [cinema, setCinema] = state(false);
  const [audio, setAudio] = state(-1),
    [level, setLevel] = state(-1),
    [nativeTracks, setNativeTracks] = state<string[]>([]),
    [tracks, setTracks] = state<string[]>([]);
  const [feedback, say] = state(""),
    [buffering, wait] = state(true),
    [slow, setSlow] = state(false),
    [subActive, enable] = state(true),
    [remote, busy] = state(false);
  effect(()=>{
    setSlow(false);
    if(!buffering||failed)return;
    const timer=window.setTimeout(()=>setSlow(true),12000);
    return()=>window.clearTimeout(timer);
  },[buffering,failed,attempt]);
  const resetPlayback=()=>{
    if(ref.current?.currentTime && Number.isFinite(ref.current.currentTime))resumeAt.current=ref.current.currentTime;
    fail(false);wait(true);setSlow(false);engineSet(null);setTracks([]);setEmbedded([]);setEmbeddedId(-1);setLevel(-1);retry(n=>n+1);
  };
  const hide = useRef(0),
    hint = useRef(0),
    tapTimer = useRef(0);
  const wake = () => {
    show(true);
    window.clearTimeout(hide.current);
    hide.current = window.setTimeout(() => {
      if (!ref.current?.paused) show(false);
    }, 3200);
  };
  const message = (msg: string) => {
    say(msg);
    window.clearTimeout(hint.current);
    hint.current = window.setTimeout(() => say(""), 1400);
  };
  const hidden = playing && !visible && !menu;
  const seekBy = (n: number) => {
    if (locked) return hostOnly();
    jump(n);
    message((n > 0 ? "+" : "−") + Math.abs(n) + "s");
    wake();
  };
  const press = (e: React.MouseEvent<HTMLVideoElement>) => {
    if (menu) {
      setMenu("");
      wake();
      return;
    }
    const r = e.currentTarget.getBoundingClientRect(),
      side = e.clientX - r.left < r.width / 2 ? -1 : 1,
      now = Date.now();
    window.clearTimeout(tapTimer.current);
    if (now - tap.current.at < 310 && tap.current.side === side) {
      seekBy(side * 10);
      tap.current.at = 0;
      return;
    }
    tap.current = { at: now, side };
    const isTouch =
      (e.nativeEvent as PointerEvent).pointerType === "touch" ||
      matchMedia("(pointer:coarse)").matches;
    if (isTouch && playing) {
      if (visible) show(false);
      else wake();
      return;
    }
    tapTimer.current = window.setTimeout(() => {
      if (!locked) toggle();
      wake();
    }, 315);
  };
  const fullscreen = async () => {
    if (cinema) {
      setCinema(false);
      return;
    }
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    try {
      await stage.current!.requestFullscreen();
    } catch {
      setCinema(true);
    }
  };
  effect(() => {
    const onFull = () => setFull(document.fullscreenElement === stage.current);
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu("");
        setCinema(false);
      }
    };
    document.addEventListener("fullscreenchange", onFull);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("fullscreenchange", onFull);
      document.removeEventListener("keydown", onEsc);
      for (const timer of [hint, hide, tapTimer])
        window.clearTimeout(timer.current);
    };
  }, []);
  effect(()=>{
    if(!miniContext()||(!cinema&&!full))return;
    const tg=currentTelegram();
    try{tg?.disableVerticalSwipes?.();tg?.enableClosingConfirmation?.();}catch{}
    return()=>{try{tg?.enableVerticalSwipes?.();tg?.disableClosingConfirmation?.();}catch{}};
  },[cinema,full]);
  effect(() => {
    if (!cinema) return;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = old;
    };
  }, [cinema]);
  effect(() => {
    const v = ref.current as any;
    const read = () => {
      const a = Array.from(v.audioTracks || []) as any[];
      setNativeTracks(
        a.map((x, i) => x.label || x.language || audioLabel + " " + (i + 1)),
      );
      if (!engine){
        const index=a.findIndex(x=>x.language && x.language===me.profile.audio);
        if(index>=0&&!a[index].enabled)a.forEach((track,i)=>track.enabled=i===index);
        setAudio(a.findIndex((x) => x.enabled));
      }
    };
    v.addEventListener("loadedmetadata", read);
    v.audioTracks?.addEventListener("addtrack", read);
    read();
    return () => {
      v.removeEventListener("loadedmetadata", read);
      v.audioTracks?.removeEventListener("addtrack", read);
    };
  }, [engine]);
  const serverSub = async (sub: Row, i: number, manual=true) => {
    subController.current?.abort();
    const c=new AbortController();subController.current=c;
    const timer=window.setTimeout(()=>c.abort(),15000);
    busy(true);
    try {
      const { url } = await api("ticket", { id: sub.id },c.signal);
      const r = await fetch(url,{signal:c.signal});
      if (!r.ok) throw Error();
      const f = new File([await r.blob()], subLabel + " " + (i + 1) + ".vtt");
      if(c.signal.aborted)return;
      setSubEncoding("auto");
      await loadSub(f, "auto",c.signal);
      if(manual&&!c.signal.aborted)prefer("sub",String(sub.version||sub.name));
    } catch {
      if(subController.current!==c)return;
      message(
        t(
          "دریافت زیرنویس ناموفق بود.",
          "Could not load subtitles.",
          "تعذر تحميل الترجمة.",
        ),
      );
    } finally {
      window.clearTimeout(timer);
      if(subController.current===c)busy(false);
    }
  };
  effect(() => {
    const i = subs.findIndex(
      (x: Row) => me.profile.sub && (x.version===me.profile.sub||x.name.includes(me.profile.sub)),
    );
    // Followers take the host's choice; a new room starts from the host's own.
    // The host also picks the preferred file again for each newly chosen episode.
    if (party && (!party.isHost || party.view?.sub)) return;
    if (i >= 0) serverSub(subs[i], i,false);
    if (!party) return;
    const chosen = i >= 0 ? { sub: { type: "server", value: subs[i].id }, subOn: true } : {};
    if (i >= 0) subKey.current = "server:" + subs[i].id;
    party.publish(party.view ? chosen : { font, color, position, offset, subOn: true, quality: String(me.profile.quality || ""), audio: String(me.profile.audio || ""), ...chosen });
  }, []);
  const sync = usePartySync(ref, partyRef);
  // Apply the room's shared settings (from the host or another controller).
  effect(() => {
    const view = party?.view;
    if (!view) return;
    if (view.font) setFont(view.font);
    if (view.color) setColor(view.color);
    if (view.position) setPosition(view.position);
    if (view.offset != null) setOffset(view.offset);
    if (view.subOn != null) enable(view.subOn);
    // Shaka 5 has no setTextTrackVisibility: selecting a track shows it, null hides it.
    shakaRef.current?.selectTextTrack(view.subOn !== false && view.sub?.type === "embedded"
      ? embedded.find((x: any) => (x.language || x.label) === view.sub!.value) ?? null : null);
    if (view.quality != null && !party!.ownQuality && engine?.levels.length) {
      const i = engine.levels.findIndex((l) => String(l.height) === view.quality);
      if (engine.currentLevel !== i) { engine.currentLevel = i; setLevel(i); }
    }
    if (view.audio) {
      const native = Array.from((ref.current as any)?.audioTracks || []) as any[];
      const langs: any[] = (engine as any)?.audioTracks?.map((x: any) => x.lang || x.name) || (engine as any)?.audioLanguages || [];
      const i = langs.length ? langs.indexOf(view.audio) : native.findIndex((x) => x.language === view.audio);
      if (i >= 0) {
        if (langs.length) { if (engine!.audioTrack !== i) engine!.audioTrack = i; }
        else native.forEach((track, n) => (track.enabled = n === i));
        setAudio(i);
      }
    }
    const want = view.sub ? view.sub.type + ":" + view.sub.value : "";
    if (!want || want === subKey.current) return;
    const clear = () => { subController.current?.abort(); busy(false); setCues([]); setSubName(""); subFile.current = null; };
    const track = view.sub!.type === "embedded" ? embedded.find((x: any) => (x.language || x.label) === view.sub!.value) : null;
    if (view.sub!.type === "embedded" && !track) return; // the video is still loading
    subKey.current = want;
    if (view.sub!.type === "off") { clear(); shakaRef.current?.selectTextTrack(null); setEmbeddedId(-1); }
    else if (track) {
      clear();
      shakaRef.current.selectTextTrack(view.subOn !== false ? track : null);
      setEmbeddedId(track.id);
    } else if (view.sub!.type === "server") {
      const i = subs.findIndex((x: Row) => x.id === view.sub!.value);
      if (i >= 0) void serverSub(subs[i], i, false);
    } else {
      void party!.fetchSub().then((shared) => {
        if (subKey.current !== want) return;
        subController.current?.abort();
        shakaRef.current?.selectTextTrack(null);
        setEmbeddedId(-1);
        subFile.current = null;
        setCues(shared.cues);
        setSubName(shared.name);
      }).catch(() => { if (subKey.current === want) { subKey.current = ""; message(error); } });
    }
  }, [party?.view, party?.ownQuality, engine, embedded, tracks, nativeTracks]);
  const updateMenu = (key: string) => {
    setMenu(menu === key ? "" : key);
    wake();
  };
  const captions = () => setMenu("sub");
  const control = (
    name: string,
    label: string,
    act: () => void,
    active = false,
  ) => (
    <button
      aria-label={label}
      title={label}
      className={"ctrl " + name + (active ? " selected" : "")}
      onClick={act}
    >
      <PlayerIcon name={name} />
    </button>
  );
  const pip = !!document.pictureInPictureEnabled;
  const airplay =
    typeof (ref.current as any)?.webkitShowPlaybackTargetPicker === "function";
  const playSpeed =
    rate.toFixed(Number.isInteger(rate) ? 1 : 2).replace(/(\.\d)0$/, "$1") +
    "×";
  const quality =
    level >= 0 && engine?.levels[level]
      ? engine.levels[level].height + "p"
      : engine?.levels.length
        ? autoLabel
        : versionLabel(m, ep.indexOf(m), ep.length);
  const languages = tracks.length ? tracks : nativeTracks;
  const off = t("خاموش", "Off", "إيقاف");
  const row = (key: string, label: string, value: string, icon: string) => (
    <button onClick={() => setMenu(key)}>
      <PlayerIcon name={icon} />
      {label}
      <bdi>{value}</bdi>
      <AccountIcon name="chevron" />
    </button>
  );
  const options: Row = {
    quality: qualityLabel,
    audio: audioLabel,
    speed: speedLabel,
    sub: subLabel,
  };
  const panel = menu && (
    <div
      key={menu}
      className={"options opt-" + menu}
      dir={direction}
      role="group"
      aria-label={t("تنظیمات پخش", "Playback settings", "إعدادات التشغيل")}
    >
      {locked ? (
        <div className="party-locked">
          <strong>{t("تنظیمات را میزبان کنترل می‌کند", "Settings follow the host", "الإعدادات يتحكم بها المضيف")}</strong>
          <p>{t("زیرنویس، کیفیت، صدا و سرعت برای همه یکسان است.", "Subtitles, quality, audio and speed are shared.", "الترجمة والجودة والصوت والسرعة مشتركة.")}</p>
          <label className="party-check">
            <input type="checkbox" checked={party!.ownQuality} onChange={(e) => party!.setOwnQuality(e.target.checked)} />
            {t("اینترنتم ضعیف است؛ کیفیت را خودم انتخاب می‌کنم", "Slow connection: let me pick quality", "اتصالي ضعيف: أختار الجودة بنفسي")}
          </label>
          {party!.ownQuality && (
            <>
              {!!engine?.levels.length &&
                [-1, ...engine.levels.map((_, i) => i)].map((i) => (
                  <button key={i} aria-pressed={level === i} onClick={() => { engine.currentLevel = i; setLevel(i); }}>
                    {i < 0 ? autoLabel : engine.levels[i].height + "p"}
                  </button>
                ))}
              {ep.length > 1 && ep.map((x: Row, i: number) => (
                <button key={x.id} aria-pressed={x === m} onClick={() => party!.chooseLocal(x.id)}>
                  {versionLabel(x, i, ep.length)}
                </button>
              ))}
            </>
          )}
        </div>
      ) : menu === "main" ? (
        <>
          {row("quality", qualityLabel, quality, "quality")}
          {row("audio", audioLabel, languages[audio] || sourceLabel, "volume")}
          {row(
            "sub",
            subLabel,
            subName && subActive
              ? subLabel + " · " + subName.split(".").pop()?.toUpperCase()
              : off,
            "cc",
          )}
          {row("speed", speedLabel, playSpeed, "speed")}
        </>
      ) : (
        <>
          <div className="sheet-title">
            <button
              onClick={() => setMenu("main")}
              aria-label={t("بازگشت", "Back", "رجوع")}
            >
              <AccountIcon name="chevron" />
            </button>
            <strong>{options[menu]}</strong>
            <button aria-label={closeLabel} onClick={() => updateMenu(menu)}>
              <PlayerIcon name="close" />
            </button>
          </div>
          {menu === "speed" && (
            <div className="rates" dir="ltr">
              {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((x) => (
                <button
                  key={x}
                  aria-pressed={rate === x}
                  onClick={() => {
                    ref.current!.playbackRate = x;
                    setRate(x);
                    if (party) party.send({ t: "rate", rate: x, media: m.id });
                    else prefer("speed",String(x));
                    updateMenu(menu);
                  }}
                >
                  {x}×
                </button>
              ))}
            </div>
          )}
          {menu === "quality" && (
            <>
              {!!engine?.levels.length &&
                [-1, ...engine.levels.map((_, i) => i)].map((i) => (
                  <button
                    key={i}
                    aria-pressed={level === i}
                    onClick={() => {
                      engine.currentLevel = i;
                      setLevel(i);prefer("quality",i<0?"":String(engine.levels[i].height));
                      party?.publish({ quality: i < 0 ? "" : String(engine.levels[i].height) });
                      updateMenu(menu);
                    }}
                  >
                    {i < 0 ? autoLabel : engine.levels[i].height + "p"}
                  </button>
                ))}
              {(!engine?.levels.length || ep.length > 1) &&
                ep.map((x: Row, i: number) => (
                  <a
                    key={x.id}
                    aria-current={x === m ? "true" : undefined}
                    href={link(x)}
                    onClick={(e) => {
                      if (party) {
                        e.preventDefault();
                        if (x !== m) party.send({ t: "version", id: x.id });
                        updateMenu(menu);
                      } else if (x === m) {
                        e.preventDefault();
                        updateMenu(menu);
                      } else {
                        const q=String(x.version).match(/(\d{3,4})p/i);
                        if(q)prefer("quality",q[1]);
                        storeValue("continue:" + x.id,String(ref.current!.currentTime),true);
                      }
                    }}
                  >
                    <bdi>{versionLabel(x, i, ep.length)}</bdi>
                    <small>{x.name.split(".").pop().toUpperCase()}</small>
                  </a>
                ))}
            </>
          )}
          {menu === "audio" &&
            (languages.length ? (
              languages.map((name, i) => (
                <button
                  key={i}
                  aria-pressed={i === audio}
                  onClick={() => {
                    if (engine && tracks.length) engine.audioTrack = i;
                    else {
                      const a = (ref.current as any).audioTracks;
                      for (let j = 0; j < a.length; j++) a[j].enabled = i === j;
                    }
                    setAudio(i);
                    const chosen = (engine as any)?.audioTracks?.[i]?.lang || (engine as any)?.audioLanguages?.[i] || (ref.current as any)?.audioTracks?.[i]?.language || name;
                    prefer("audio", chosen);
                    party?.publish({ audio: String(chosen) });
                    updateMenu(menu);
                  }}
                >
                  {name}
                </button>
              ))
            ) : (
              <p>
                {t(
                  "فقط صدای اصلی در دسترس است.",
                  "Only the original audio is available.",
                  "الصوت الأصلي فقط متاح.",
                )}
              </p>
            ))}
          {menu === "sub" && (
            <div className="sub-tools">
              {embedded.map((track: any) => (
                <button key={track.id} aria-pressed={embeddedId === track.id} onClick={() => {
                  const player = shakaRef.current;
                  if (!player) return;
                  subController.current?.abort();if(embeddedId===track.id)prefer("sub","");
                  setCues([]); setSubName(""); subFile.current = null;
                  const shared = embeddedId === track.id ? { type: "off", value: "" } : { type: "embedded", value: String(track.language || track.label) };
                  subKey.current = shared.type + ":" + shared.value;
                  party?.publish({ sub: shared, subOn: true });
                  if (embeddedId === track.id) { player.selectTextTrack(null); setEmbeddedId(-1); }
                  else { prefer("sub","embedded:"+track.language);player.selectTextTrack(track); setEmbeddedId(track.id); }
                }}>{track.label || track.language || subLabel} · MKV</button>
              ))}
              {subs.map((x: Row, i: number) => (
                <button
                  key={x.id}
                  disabled={remote}
                  onClick={() => {
                    subKey.current = "server:" + x.id;
                    party?.publish({ sub: { type: "server", value: x.id }, subOn: true });
                    void serverSub(x, i);
                  }}
                >
                  {subLabel} {i + 1} ·{" "}
                  <bdi>
                    {String(x.version || x.name.split(".").pop()).slice(0, 22)}
                  </bdi>
                </button>
              ))}
              <label className="upload">
                <PlayerIcon name="upload" />
                {t("افزودن زیرنویس", "Add subtitles", "إضافة ترجمة")}
                <small dir="ltr">SRT · VTT · ASS</small>
                <input
                  aria-label={t(
                    "انتخاب فایل زیرنویس",
                    "Choose subtitle file",
                    "اختر ملف الترجمة",
                  )}
                  type="file"
                  disabled={remote}
                  accept=".srt,.vtt,.ass"
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0];
                    e.currentTarget.value = "";
                    if (f) shareSub(f).catch(() => message(error));
                  }}
                />
              </label>
              {subName && (
                <div className="setting">
                  <bdi>{subName}</bdi>
                  <button onClick={() => {enable(!subActive);party?.publish({subOn:!subActive});shakaRef.current?.selectTextTrack(!subActive?embedded.find((x:any)=>x.id===embeddedId)??null:null);prefer("sub",subActive?"":String(subs.find((_:Row,i:number)=>subName.endsWith(" "+(i+1)+".vtt"))?.version||""));}}>
                    {subActive
                      ? t("خاموش کردن", "Disable", "إيقاف")
                      : t("فعال کردن", "Enable", "تشغيل")}
                  </button>
                </div>
              )}
              <label className="setting">
                {t("کدگذاری متن", "Encoding", "الترميز")}
                <select
                  value={subEncoding}
                  onChange={(e) => {
                    const enc = e.target.value;
                    setSubEncoding(enc);
                    if (subFile.current)
                      shareSub(subFile.current, enc).catch(() => message(error));
                  }}
                >
                  <option value="auto">{autoLabel}</option>
                  {[
                    "utf-8",
                    "windows-1256",
                    "utf-16le",
                    "utf-16be",
                    "windows-1252",
                  ].map((enc) => (
                    <option value={enc} key={enc}>
                      {enc.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              <div className="setting">
                {t("هماهنگی زیرنویس", "Sync", "التوقيت")}
                <div className="step" dir="ltr">
                  <button
                    aria-label={t("کاهش تأخیر", "Earlier", "تقديم")}
                    onClick={() => {setOffset(offset - 0.25);party?.publish({offset:offset - 0.25});}}
                  >
                    −
                  </button>
                  <button
                    aria-label={t("بازنشانی زمان", "Reset", "إعادة التعيين")}
                    onClick={() => {setOffset(0);party?.publish({offset:0});}}
                  >
                    {offset.toFixed(2)}s
                  </button>
                  <button
                    aria-label={t("افزایش تأخیر", "Later", "تأخير")}
                    onClick={() => {setOffset(offset + 0.25);party?.publish({offset:offset + 0.25});}}
                  >
                    +
                  </button>
                </div>
              </div>
              <label className="setting">
                {t("اندازه", "Size", "الحجم")} · {font}px
                <input
                  dir="ltr"
                  type="range"
                  min="12"
                  max="46"
                  value={font}
                  onChange={(e) => {setFont(+e.target.value);party?.publish({font:+e.target.value});}}
                />
              </label>
              <div className="setting">
                {t("رنگ", "Color", "اللون")}
                <div className="swatches">
                  {["#ffffff", "#ffe45e", "#98faff"].map((c) => (
                    <button
                      key={c}
                      aria-label={c}
                      aria-pressed={color === c}
                      style={{ background: c }}
                      onClick={() => {setColor(c);party?.publish({color:c});}}
                    />
                  ))}
                  <input
                    aria-label={t("رنگ دلخواه", "Custom color", "لون مخصص")}
                    type="color"
                    value={color}
                    onChange={(e) => {setColor(e.target.value);party?.publish({color:e.target.value});}}
                  />
                </div>
              </div>
              <label className="setting">
                {t("موقعیت", "Position", "الموقع")} · {position}%
                <input
                  dir="ltr"
                  type="range"
                  min="3"
                  max="75"
                  value={position}
                  onChange={(e) => {setPosition(+e.target.value);party?.publish({position:+e.target.value});}}
                />
              </label>
              <div
                className="sample"
                style={{ color, fontSize: Math.min(font, 26) }}
              >
                {t("پیش‌نمایش زیرنویس", "Subtitle preview", "معاينة الترجمة")}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
  const player = (
    <>
      <div
        ref={stage}
        dir="ltr"
        tabIndex={0}
        className={
          "stage" +
          (hidden ? " idle" : "") +
          (cinema || full ? " expanded" : "")
        }
        onPointerMove={(e) => {
          if (e.pointerType === "mouse") wake();
        }}
        onFocus={(e) => {
          if (e.target !== e.currentTarget) wake();
        }}
        onKeyDown={(e) => {
          if ((e.target as HTMLElement).closest("button, a, input, select"))
            return;
          if (![" ", "ArrowRight", "ArrowLeft", "f", "k", "m"].includes(e.key))
            return;
          e.preventDefault();
          wake();
          if (e.key === "ArrowRight" || e.key === "ArrowLeft")
            seekBy(e.key === "ArrowRight" ? 10 : -10);
          else if (e.key === "f") fullscreen();
          else if (e.key === "m") ref.current!.muted = !ref.current!.muted;
          else toggle();
        }}
      >
        <div className="frame">
          <video
            ref={ref}
            playsInline
            autoPlay={!party}
            preload="metadata"
            poster={s.banner || s.cover || undefined}
            onError={() => fail(true)}
            onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
            onWaiting={() => wait(true)}
            onStalled={() => {if(ref.current && ref.current.readyState<3)wait(true);}}
            onCanPlay={() => wait(false)}
            onLoadedData={()=>wait(false)}
            onClick={press}
            onPlaying={() => {
              wait(false);
              setPlaying(true);
              wake();
            }}
            onPlay={() => {
              setPlaying(true);
              wake();
            }}
            onPause={() => {
              setPlaying(false);
              show(true);
            }}
          />
          {buffering && !failed && <span className="spinner" />}
          {subActive && (
            <div
              className="cues"
              style={
                {
                  fontSize: font,
                  color,
                  bottom: position + "%",
                  "--caption-y": position + "%",
                } as React.CSSProperties
              }
            >
              {cues
                .filter(
                  (c) => time - offset >= c.start && time - offset < c.end,
                )
                .map((c, i) => (
                  <div key={i} dir="auto">
                    {c.text}
                  </div>
                ))}
            </div>
          )}
          {feedback && (
            <div dir="auto" className="feedback">
              {feedback}
            </div>
          )}
          {sync.blocked && (
            <button className="party-unmute" dir={direction} onClick={() => sync.unblock()}>
              <PlayerIcon name="play" />
              {t("برای همراه شدن با اتاق لمس کن", "Tap to join playback", "اضغط للانضمام")}
            </button>
          )}
          {party?.overlay}
          <div className="tools">
            {airplay &&
              control("cast", "AirPlay", () =>
                (ref.current as any).webkitShowPlaybackTargetPicker(),
              )}
            {control(
              "full",
              t("تغییر اندازهٔ پخش", "Toggle fullscreen", "ملء الشاشة"),
              fullscreen,
            )}
          </div>
          <div className="transport">
            <input
              aria-label={t("زمان پخش", "Seek", "الوقت")}
              type="range"
              className="scrub"
              min={0}
              max={duration || 1}
              step=".1"
              value={time}
              disabled={locked}
              dir="ltr"
              style={
                {
                  "--played": (duration ? (time / duration) * 100 : 0) + "%",
                } as React.CSSProperties
              }
              onChange={(e) => {
                ref.current!.currentTime = +e.target.value;
                seek(+e.target.value);
                sync.seek(+e.target.value);
                wake();
              }}
            />
            <div className={"buttons" + (duration >= 3600 ? " hours" : "")}>
              {control(
                playing ? "pause" : "play",
                playing
                  ? t("مکث", "Pause", "إيقاف مؤقت")
                  : t("پخش", "Play", "تشغيل"),
                toggle,
              )}
              {control(
                "back",
                t("۱۰ ثانیه عقب", "Back 10 seconds", "رجوع ١٠ ثوانٍ"),
                () => seekBy(-10),
              )}
              {control(
                "forward",
                t("۱۰ ثانیه جلو", "Forward 10 seconds", "تقديم ١٠ ثوانٍ"),
                () => seekBy(10),
              )}
              {control(
                muted ? "mute" : "volume",
                t("صدا", "Mute or unmute", "الصوت"),
                () => {
                  ref.current!.muted = !ref.current!.muted;
                },
              )}
              <span className="time">
                {secondsLabel(time)} / {secondsLabel(duration)}
              </span>
              <i />
              {control(
                "gear",
                t("تنظیمات پخش", "Settings", "الإعدادات"),
                () => updateMenu("main"),
                !!menu,
              )}
              {control(
                "cc",
                subLabel,
                () => (menu === "sub" ? updateMenu("sub") : captions()),
                !!subName && subActive,
              )}
              {pip &&
                control(
                  "pip",
                  t("تصویر در تصویر", "Picture in picture", "صورة داخل صورة"),
                  async () => {
                    try {
                      if (document.pictureInPictureElement)
                        await document.exitPictureInPicture();
                      else await ref.current!.requestPictureInPicture();
                    } catch {
                      message(
                        t(
                          "تصویر در تصویر در دسترس نیست.",
                          "Picture in picture unavailable.",
                          "الميزة غير متاحة.",
                        ),
                      );
                    }
                  },
                )}
              {control(
                "full",
                cinema || full
                  ? t("خروج از تمام‌صفحه", "Exit fullscreen", "خروج")
                  : t("تمام‌صفحه", "Fullscreen", "ملء الشاشة"),
                fullscreen,
              )}
            </div>
          </div>
          {!locked && marks && time >= marks.start && time < marks.stop && (
            <button
              dir={direction}
              className="skip"
              onClick={() => {ref.current!.currentTime = marks.stop;sync.seek(marks.stop);}}
            >
              {t("رد کردن تیتراژ", "Skip intro", "تخطي المقدمة")}
            </button>
          )}
          {party?.isHost && next && !!marks?.ending && time >= marks.ending && (
            <button dir={direction} className="skip" onClick={() => party.send({ t: "media", id: next.id })}>
              {t("قسمت بعدی برای همه", "Next episode for all", "الحلقة التالية للجميع")}
            </button>
          )}
          {!party && next && !!marks?.ending && time >= marks.ending && (
            <a className="skip" href={link(next)}>
              {t("قسمت بعدی", "Next episode", "الحلقة التالية")}
            </a>
          )}
        </div>
        {panel}
      </div>
      {(failed||slow) && (
        <div className="retry" role="status">
          {failed?t("پخش این نسخه ممکن نیست.","Unable to play this version.","تعذر تشغيل هذه النسخة."):
            <span className="slow-message">{t("بارگذاری ویدیو طول کشیده؛ در صورت نیاز با حفظ موقعیت پخش دوباره تلاش کن.","Video is taking longer than expected. Retry from your current position.","استغرق الفيديو وقتًا أطول. أعد المحاولة من موضعك الحالي.")}</span>}
          <button onClick={resetPlayback}>
            {t("تلاش دوباره", "Retry", "إعادة المحاولة")}
          </button>
        </div>
      )}
      <div className="now-playing">
        <span>
          {seasonLabel} {m.season} · {epLabel} {m.ep}
        </span>
        {!party && next && (
          <a href={link(next)}>
            {t("قسمت بعدی", "Next episode", "الحلقة التالية")}{" "}
            <AccountIcon name="chevron" />
          </a>
        )}
      </div>
    </>
  );
  if (party) return player;
  return (
    <Show
      {...{ s, list, m, player, toggle, playing }}
      started={time > 0.1 || m.pos > 0}
    />
  );
}
const direction = lang === "en" ? "ltr" : "rtl";
const speedLabel = t("سرعت پخش", "Speed", "السرعة"),
  subLabel = t("زیرنویس", "Subtitles", "الترجمة"),
  qualityLabel = t("کیفیت", "Quality", "الجودة"),
  audioLabel = t("زبان صدا", "Audio", "الصوت"),
  autoLabel = t("خودکار", "Auto", "تلقائي"),
  sourceLabel = t("اصلی", "Original", "أصلي");
const seasonLabel = t("فصل", "Season", "الموسم"),
  epLabel = t("قسمت", "Episode", "الحلقة"),
  downloadLabel = t("دانلود", "Download", "تنزيل"),
  closeLabel = t("بستن", "Close", "إغلاق");
const watchLink = (s: Row, x: Row) => "/watch/" + s.id + "/" + x.id;
const secondsLabel = (n: number) =>
  Number.isFinite(n)
    ? (n >= 3600 ? Math.floor(n / 3600) + ":" : "") +
      String(Math.floor(n / 60) % 60).padStart(2, "0") +
      ":" +
      String(Math.floor(n % 60)).padStart(2, "0")
    : "00:00";
const sameEpisode = (a: Row, b?: Row) =>
  a.ep === b?.ep && a.season === b?.season;
const downloadOK = (x: Row) => me.downloadEnabled!==false && /\.(mp4|m4v|mov|webm|mkv)$/i.test(x.name || "");
const versionLabel = (x: Row, i: number, count: number) =>
  ((x.version || "") + " " + x.name).match(
    /(?:4320|2160|1440|1080|720|576|540|480|360|240|180)p/i,
  )?.[0] ||
  (count > 1 ? t("نسخه", "Version", "نسخة") + " " + (i + 1) : sourceLabel);
function unpack(x: Row) {
  if (typeof x.descr !== "string" || !x.descr.startsWith("OKIMA1:")) return x;
  try {
    const [descr, caption, summary, thumbnail, runtime] = JSON.parse(
      x.descr.slice(7),
    );
    if (
      [descr, caption, summary, thumbnail, runtime].every(
        (a) => typeof a === "string",
      )
    )
      return {
        ...x,
        descr,
        caption,
        summary,
        thumbnail: /^\/api\/image\/[a-f0-9-]+$/.test(thumbnail)
          ? thumbnail
          : "",
        runtime: Number(runtime) || 0,
      };
  } catch {}
  return x;
}
function EpisodeFields({ file }: { file: Row }) {
  const [url, setURL] = state(file.thumbnail || ""),
    [uploading, busy] = state(false);
  return (
    <fieldset className="ep-fields">
      <legend>نمایش در فهرست قسمت‌ها</legend>
      <label>
        عنوان قسمت
        <input name="caption" defaultValue={file.caption} maxLength={120} />
      </label>
      <label>
        مدت به ثانیه
        <input
          name="runtime"
          defaultValue={file.runtime || ""}
          min="1"
          type="number"
        />
      </label>
      <label>
        خلاصهٔ قسمت
        <textarea name="summary" defaultValue={file.summary} maxLength={500} />
      </label>
      <label>
        تصویر قسمت
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={uploading}
          onChange={async (e) => {
            const f = e.currentTarget.files?.[0];
            if (!f) return;
            const btn =
              e.currentTarget.form?.querySelector<HTMLButtonElement>(
                "button.primary",
              );
            if (btn) btn.disabled = true;
            busy(true);
            try {
              setURL((await api("admin/image", f)).url);
            } finally {
              busy(false);
              if (btn) btn.disabled = false;
            }
          }}
        />
      </label>
      <input name="thumbnail" type="hidden" value={url} />
      {uploading && <span>در حال بارگذاری…</span>}
      {url && (
        <div>
          <img className="ep-preview" alt="تصویر قسمت" src={url} />
          <button type="button" onClick={() => setURL("")}>
            حذف تصویر
          </button>
        </div>
      )}
    </fieldset>
  );
}
function Downloads({ items, close }: { items: Row[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null),
    [busy, setBusy] = state(false),
    [warning, setWarning] = state("");
  effect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const files = items.filter(downloadOK);
  async function download(x: Row) {
    setBusy(true);
    setWarning("");
    try {
      const { url } = await api("ticket", { id: x.id, download: true });
      const a = document.createElement("a");
      const dest = new URL(url, location.href);
      dest.searchParams.set("download", "1");
      a.href = dest.href;
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      setWarning(
        t(
          "دریافت لینک دانلود ناموفق بود.",
          "Could not get a download link.",
          "تعذّر الحصول على رابط التنزيل.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      className="downloads"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section>
        <div className="sheet-title">
          <strong>
            {downloadLabel} · {seasonLabel} {items[0].season} · {epLabel}{" "}
            {items[0].ep}
          </strong>
          <button aria-label={closeLabel} onClick={close}>
            <PlayerIcon name="close" />
          </button>
        </div>
        {files.length ? (
          files.map((x, i) => (
            <button key={x.id} disabled={busy} onClick={() => download(x)}>
              <bdi>{versionLabel(x, i, files.length)}</bdi>
              <small dir="ltr">
                {String(x.name).split(".").pop()?.toUpperCase()}{" "}
                {Number(x.size) > 0
                  ? " · " +
                    (x.size >= 1073741824
                      ? (x.size / 1073741824).toFixed(2) + " GB"
                      : (x.size / 1048576).toFixed(1) + " MB")
                  : ""}
              </small>
              <PlayerIcon name="download" />
            </button>
          ))
        ) : (
          <p>
            {t(
              "دانلود مستقیم برای این قسمت در دسترس نیست.",
              "No direct download available.",
              "التنزيل المباشر غير متاح.",
            )}
          </p>
        )}
        {warning && <p role="alert">{warning}</p>}
      </section>
    </dialog>
  );
}
const EpisodeList = React.memo(function EpisodeList({
  s,
  list,
  current,
  download,
}: {
  s: Row;
  list: Row[];
  current: Row;
  download: (n: Row) => void;
}) {
  const [season, change] = state(current?.season),
    [pick, picking] = state(false);
  const seasons = React.useMemo(()=>{
    const map = new Map<number, Map<number, Row[]>>();
    for(const x of list){
      if(!map.has(x.season))map.set(x.season,new Map());
      const group=map.get(x.season)!;
      if(!group.has(x.ep))group.set(x.ep,[]);
      group.get(x.ep)!.push(x);
    }
    return map;
  },[list]);
  const group = seasons.get(season),
    episodes = React.useMemo(()=>Array.from(group?.values() || []),[group]),
    perPage = 48,
    [batch,setBatch]=state(()=>Math.max(0,Math.floor(episodes.findIndex(v=>v.some(x=>x.id===current?.id))/perPage))),
    pageCount=Math.max(1,Math.ceil(episodes.length/perPage)),
    chunk=Math.min(batch,pageCount-1),
    box = useRef<HTMLDivElement>(null),
    nav = useRef<HTMLDivElement>(null);
  effect(() => {
    const el = nav.current,
      active = el?.querySelector<HTMLElement>("button[aria-pressed=true]");
    if (el && active) {
      el.scrollTop = Math.max(0, active.offsetTop - el.clientHeight / 2);
      el.scrollLeft = Math.max(
        0,
        active.offsetLeft - el.clientWidth / 2 + active.offsetWidth / 2,
      );
    }
  }, [season, pick]);
  effect(() => {
    const el = box.current,
      active = el?.querySelector<HTMLElement>(".now");
    if (el) el.scrollTop = active ? Math.max(0, active.offsetTop - 90) : 0;
  }, [season, pick, chunk]);
  if (!list.length)
    return (
      <p>
        {t(
          "هنوز قسمتی منتشر نشده است.",
          "No episodes available yet.",
          "لا توجد حلقات بعد.",
        )}
      </p>
    );
  return (
    <section className={"episodes panel" + (pick ? " picking" : "")}>
      <div className="ep-tabs" dir="ltr">
        <button aria-pressed={pick} onClick={() => picking(true)}>
          {t("فصل‌ها", "Seasons", "المواسم")}
        </button>
        <button aria-pressed={!pick} onClick={() => picking(false)}>
          {t("قسمت‌ها", "Episodes", "الحلقات")}
        </button>
        <span dir={direction}>
          {seasonLabel} {countLabel(season)} · {countLabel(group?.size||0)} {epLabel}
        </span>
      </div>
      <div className="ep-content" dir="ltr">
        <div className="seasons" ref={nav}>
          {Array.from(seasons, ([n, map]) => (
            <button
              key={n}
              aria-pressed={season === n}
              dir={direction}
              onClick={() => {
                change(n);
                setBatch(n===current?.season?Math.max(0,Math.floor(Array.from(map.values()).findIndex(v=>v.some(x=>x.id===current?.id))/perPage)):0);
                picking(false);
              }}
            >
              <strong>
                {seasonLabel} {countLabel(n)}
              </strong>
              <small>
                {countLabel(map.size)} {epLabel}
              </small>
            </button>
          ))}
        </div>
        {!pick && (
          <div className="ep-rows" ref={box}>
            {pageCount>1 && <div className="ep-pages">
              <button type="button" disabled={chunk===0} onClick={()=>setBatch(chunk-1)} aria-label={t("قسمت‌های قبلی","Previous episodes","الحلقات السابقة")}>‹</button>
              <select aria-label={t("بازه قسمت‌ها","Episode range","نطاق الحلقات")} value={chunk} onChange={e=>setBatch(+e.target.value)}>
                {Array.from({length:pageCount},(_,i)=><option key={i} value={i}>{episodes[i*perPage][0].ep} – {episodes[Math.min(episodes.length-1,(i+1)*perPage-1)][0].ep}</option>)}
              </select>
              <button type="button" disabled={chunk===pageCount-1} onClick={()=>setBatch(chunk+1)} aria-label={t("قسمت‌های بعدی","More episodes","الحلقات التالية")}>›</button>
            </div>}
            {episodes.slice(chunk*perPage,(chunk+1)*perPage).map((variants) => {
              const active = variants.find((x) => x.id === current?.id),
                x =
                  active ||
                  variants.find(
                    (v) => v.pos > 0 && v.pos / v.duration < 0.96,
                  ) ||
                  variants.find(
                    (v) => current?.version && v.version === current.version,
                  ) ||
                  variants[0];
              const data = (key: string) =>
                  x[key] || variants.find((v) => v[key])?.[key],
                dur = data("duration") || data("runtime");
              const label =
                s.movie && group?.size === 1
                  ? t("فیلم", "Movie", "فيلم")
                  : epLabel + " " + countLabel(x.ep);
              return (
                <div key={x.id} className={"ep-row" + (active ? " now" : "")}>
                  <a
                    href={watchLink(s, x)}
                    aria-current={active ? "true" : undefined}
                  >
                    <div className="ep-art">
                      <Art
                        hero
                        src={
                          data("thumbnail") || x.cover || s.banner || s.cover
                        }
                      />
                      {!data("thumbnail") && (
                        <span>{String(x.ep).padStart(2, "0")}</span>
                      )}
                      {x.pos > 0 && dur > 0 && (
                        <progress value={x.pos} max={dur} />
                      )}
                    </div>
                    <div className="ep-label" dir={direction}>
                      <strong>
                        {label}
                        {data("caption") && " · " + data("caption")}
                      </strong>
                      {!!dur && <small dir="ltr">{secondsLabel(dur)}</small>}
                    </div>
                    {data("summary") && (
                      <p dir={direction}>{data("summary")}</p>
                    )}
                  </a>
                  {variants.some(downloadOK) && (
                    <button
                      aria-label={downloadLabel + " " + label}
                      onClick={() => download(x)}
                    >
                      <PlayerIcon name="download" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
});
function Story({ text }: { text: string }) {
  const [expanded, expand] = state(false),
    [long, setLong] = state(false),
    paragraph = useRef<HTMLParagraphElement>(null);
  effect(() => {
    const p = paragraph.current!;
    const check = () => {
      if (!expanded) setLong(p.scrollHeight > p.clientHeight + 1);
    };
    check();
    if(typeof ResizeObserver==="undefined"){
      window.addEventListener("resize",check);return()=>window.removeEventListener("resize",check);
    }
    const ro = new ResizeObserver(check);
    ro.observe(p);
    return () => ro.disconnect();
  }, [text, expanded]);
  return (
    <div className="story">
      <p ref={paragraph} dir="auto" className={expanded ? "" : "clamped"}>
        {text}
      </p>
      {(long || expanded) && (
        <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? t("کمتر", "Less", "أقل") : t("بیشتر", "More", "المزيد")}
        </button>
      )}
    </div>
  );
}
function Show({
  s,
  list,
  m,
  player,
  toggle,
  playing = false,
  started = false,
}: any) {
  const [saved, save] = state(!!s.saved),
    [working, busy] = state(false),
    [files, setFiles] = state<Row[]>([]);
  const recentWatched=list.filter((x: Row)=>x.pos>0&&x.duration>0).sort((a:Row,b:Row)=>Number(b.progressStamp||0)-Number(a.progressStamp||0))[0];
  const resume=recentWatched&&recentWatched.pos/recentWatched.duration<0.96?recentWatched:
    recentWatched&&list.find((x:Row)=>x.season>recentWatched.season||(x.season===recentWatched.season&&x.ep>recentWatched.ep));
  const first =
    m ||
    resume ||
    list.find(
      (x: Row) =>
        sameEpisode(x, list[0]) &&
        me.profile.quality &&
        String(x.version).includes(me.profile.quality + "p"),
    ) ||
    list[0];
  const versions = (n: Row) => list.filter((x: Row) => sameEpisode(n, x));
  const download = React.useCallback(
    (n: Row) => setFiles(list.filter((x: Row) => sameEpisode(n, x))),
    [list],
  );
  const split = (a: any): string[] =>
    Array.isArray(a)
      ? a
      : String(a || "")
          .split(/[,،|•]/)
          .map((g) => g.trim())
          .filter(Boolean);
  const alias = [...split(s.aliases), String(s.name || "")].find(
    (a) =>
      typeof a === "string" &&
      /^[a-zA-Z]/.test(a) &&
      !/[._\[\]]/.test(a) &&
      a.length >= 3 &&
      a.toLowerCase() !== title(s).toLowerCase() &&
      a.length <= 100,
  );
  const statusKey = canonicalStatus(s.status);
  const status = statuses[statusKey as keyof typeof statuses] || s.status;
  const {count,total}=React.useMemo(()=>({
    count:new Set(list.map((x:Row)=>x.season)).size,
    total:new Set(list.map((x:Row)=>[x.season,x.ep].join(":"))).size
  }),[list]);
  const format = s.movie
    ? t("فیلم", "Movie", "فيلم")
    : t("سریال", "Series", "مسلسل");
  const playLabel = playing
    ? t("مکث", "Pause", "إيقاف مؤقت")
    : (m ? started : resume)
      ? t("ادامهٔ تماشا", "Resume", "متابعة المشاهدة")
      : t("شروع تماشا", "Watch now", "شاهد الآن");
  const share = async () => {
    try {
      if(miniContext()&&currentTelegram()?.openTelegramLink){
        const cfg=await telegramApi("telegram/config");
        const link=botLink(cfg.username,s.id);
        if(link){currentTelegram().openTelegramLink("https://t.me/share/url?url="+encodeURIComponent(link)+"&text="+encodeURIComponent(title(s)));return;}
      }
      if (navigator.share)
        await navigator.share({ title: title(s), url: location.href });
      else {
        await navigator.clipboard.writeText(location.href);
        toast(t("لینک کپی شد.", "Link copied.", "تم نسخ الرابط."));
      }
    } catch (err: any) {
      if (err.name !== "AbortError")
        window.prompt(t("کپی لینک", "Copy link", "نسخ الرابط"), location.href);
    }
  };
  const rows = [
    [t("استودیو", "Studio", "الاستوديو"), s.studio],
    [t("نوع اثر", "Format", "النوع"), format],
    [t("سال انتشار", "Year", "سنة الإصدار"), s.year],
    [t("وضعیت", "Status", "الحالة"), status],
    [t("قسمت‌های موجود", "Available episodes", "الحلقات المتاحة"), total],
  ];
  return (
    <section className="show-page" dir="ltr">
      <div className="watch-left" dir={direction}>
        {player ||
          (first ? (
            <a className="cover-play" href={watchLink(s, first)}>
              <Art hero priority src={s.banner || s.cover} />
              <span>
                <PlayerIcon name="play" />
                {playLabel}
              </span>
            </a>
          ) : (
            <div className="cover-play">
              <Art hero priority src={s.banner || s.cover} />
            </div>
          ))}
      </div>
      <div className="show-side">
        {" "}
        <section className="synopsis" dir={direction}>
          <div className="backdrop">
            <Art hero priority src={s.banner || s.cover} />
          </div>
          <h1>
            <bdi>{title(s)}</bdi>
          </h1>
          {alias && (
            <div className="alternate">
              <bdi>{alias}</bdi>
            </div>
          )}
          <div className="facts">
            {status && (
              <span className={statusKey === "RELEASING" ? "airing" : ""}>
                {status}
              </span>
            )}
            {!s.movie && count > 0 && (
              <span>
                {count} {seasonLabel}
              </span>
            )}
            <span>{format}</span>
            {s.year && <span>{s.year}</span>}
            {Number(s.score) > 0 && (
              <strong dir="ltr">
                ★ {Number((s.score / 10).toFixed(1))} <small>/ 10</small>
              </strong>
            )}
          </div>
          <div className="tags">
            {split(s.genres || s.info)
              .filter((x) => !/[0-9۰-۹]{4}/.test(x))
              .slice(0, 6)
              .map((g, i) => (
                <span key={i}>{g}</span>
              ))}
          </div>
          {s.desc && <Story text={s.desc} />}
          <div className="show-actions">
            {first &&
              (m ? (
                <button className="primary" onClick={toggle}>
                  <PlayerIcon name={playing ? "pause" : "play"} />
                  {playLabel}
                </button>
              ) : (
                <a className="primary" href={watchLink(s, first)}>
                  <PlayerIcon name="play" />
                  {playLabel}
                </a>
              ))}
            <button
              disabled={working}
              aria-pressed={saved}
              onClick={async () => {
                if (me.guest) return go("/account");
                busy(true);
                try {
                  await api("favorite", { id: s.id, on: !saved });
                  save(!saved);
                } finally {
                  busy(false);
                }
              }}
            >
              <PlayerIcon name={saved ? "check" : "plus"} />
              {t("فهرست من", "My list", "قائمتي")}
            </button>
            {first && versions(first).some(downloadOK) && (
              <button
                aria-label={downloadLabel}
                title={downloadLabel}
                onClick={() => download(first)}
              >
                <PlayerIcon name="download" />
              </button>
            )}
            {first && (
              <a
                className="party-start"
                href={"/party?show=" + encodeURIComponent(s.id) + "&media=" + encodeURIComponent(first.id)}
                title={t("تماشای گروهی", "Watch together", "مشاهدة جماعية")}
              >
                <AccountIcon name="party" />
                <span>{t("تماشای گروهی", "Watch together", "مشاهدة جماعية")}</span>
              </a>
            )}
            <button
              aria-label={t("اشتراک‌گذاری", "Share", "مشاركة")}
              title={t("اشتراک‌گذاری", "Share", "مشاركة")}
              onClick={share}
            >
              <PlayerIcon name="share" />
            </button>
          </div>
        </section>
        <section className="info-box panel" dir={direction}>
          <h2>
            <PlayerIcon name="film" />
            {t("اطلاعات اثر", "Details", "التفاصيل")}
          </h2>
          <div>
            <Art src={s.cover || s.banner} />
            <dl>
              {rows
                .filter(([, v]) => v != null && v !== "")
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>
                      <bdi>{v}</bdi>
                    </dd>
                  </div>
                ))}
            </dl>
          </div>
        </section>
      </div>{" "}
      <div className="chapters" dir={direction}>
        <EpisodeList s={s} list={list} current={first} download={download} />
        {Array.isArray(s.related) && s.related.length > 0 && (
          <>
            <h2>{t("آثار مرتبط", "Related titles", "عناوين ذات صلة")}</h2>
            <div className="flex">
              {s.related.map((x: string, i: number) => (
                <a
                  className="box"
                  key={i}
                  href={"/browse?q=" + encodeURIComponent(x)}
                >
                  {x}
                </a>
              ))}
            </div>
          </>
        )}
      </div>
      {files.length > 0 && (
        <Downloads items={files} close={() => setFiles([])} />
      )}
    </section>
  );
}
// Inside Telegram, invitations open the Mini App directly in the room.
async function telegramShare(roomId: string, text: string) {
  if (!miniContext() || !currentTelegram()?.openTelegramLink) return false;
  const cfg = await telegramApi("telegram/config");
  const base = botLink(cfg.username);
  if (!base) return false;
  currentTelegram().openTelegramLink("https://t.me/share/url?url=" + encodeURIComponent(base + "=party_" + roomId) + "&text=" + encodeURIComponent(text));
  return true;
}
function Details() {
  const [s] = useLoad("show?id=" + encodeURIComponent(id));
  usePageReady(!!s);
  if (!s || s.failure) return <Loading v={s} kind="show" />;
  const list = s.entries.filter((x: Row) => x.kind === "video").map(unpack),
    m = list.find((x: Row) => x.id === path[3]);
  return m ? <Watch s={s} m={m} list={list} /> : <Show s={s} list={list} />;
}
function AccountIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    party: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M16 3.5a4 4 0 0 1 0 7M18 14.3a5 5 0 0 1 4 4.9V21",
    bell: "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4",
    home: "M3 10 12 3l9 7v11h-6v-7H9v7H3Z",
    search: "M21 21l-6-6 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
    list: "M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1",
    user: "M20 21H4v-2a8 8 0 0 1 16 0ZM12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8",
    bookmark: "M6 3h12v18l-6-4-6 4Z",
    history: "M3 11a9 9 0 1 1 3 7M3 4v7h7M12 7v5l4 2",
    edit: "M4 20l5-1L20 8l-5-5L4 14ZM13 5l5 5",
    image: "M3 5h18v14H3zM7 14l3-3 4 5 3-3 4 4M8 9h.01",
    play: "M8 5l12 7-12 7Z",
    globe:
      "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2c-6 6-6 14 0 20M12 2c6 6 6 14 0 20",
    logout: "M10 3H4v18h6M10 12h12m-5-5 5 5-5 5",
    chevron: "M15 5l-7 7 7 7",
  };
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
function ProfileAvatar({ value }: { value?: string }) {
  return value === "/api/avatar" ? (
    <img className="profile-avatar-image" src={value} alt="" />
  ) : (
    <>{value || <AccountIcon name="user" />}</>
  );
}
function AvatarEditor() {
  const [source, setSource] = state<ImageBitmap | null>(null),
    [zoom, setZoom] = state(1),
    [x, setX] = state(0),
    [y, setY] = state(0),
    [busy, setBusy] = state(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  effect(() => () => source?.close(), [source]);
  effect(() => {
    if (!source || !canvas.current) return;
    const c = canvas.current.getContext("2d");
    if (!c) return;
    const scale = Math.max(320 / source.width, 320 / source.height) * zoom;
    const w = source.width * scale,
      h = source.height * scale;
    c.fillStyle = "#222";
    c.fillRect(0, 0, 320, 320);
    c.drawImage(
      source,
      ((320 - w) * (x + 1)) / 2,
      ((320 - h) * (y + 1)) / 2,
      w,
      h,
    );
  }, [source, zoom, x, y]);
  async function save(remove = false) {
    setBusy(true);
    try {
      const body = remove
        ? undefined
        : await new Promise<Blob | null>((resolve) =>
            canvas.current?.toBlob(resolve, "image/jpeg", 0.86),
          );
      if (!remove && !body) throw Error();
      const r = await fetch("/api/avatar", {
        method: "POST",
        headers: { "Content-Type": remove ? "application/json" : "image/jpeg" },
        body: remove ? JSON.stringify({ remove: true }) : body,
      });
      if (!r.ok) throw Error();
      reloadPage();
    } catch {
      toast(error);
      setBusy(false);
    }
  }
  return (
    <div className="avatar-editor">
      <label>
        {t("انتخاب عکس پروفایل", "Choose profile photo", "اختيار صورة الحساب")}
        <input
          type="file"
          accept="image/*"
          disabled={busy}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (file.size > 25000000) {
              toast(error);
              return;
            }
            try {
              const img = await createImageBitmap(file);
              setSource(img);
              setZoom(1);
              setX(0);
              setY(0);
            } catch {
              toast(error);
            }
          }}
        />
      </label>
      {source && (
        <>
          <canvas ref={canvas} width={320} height={320} />
          {[
            [t("بزرگ‌نمایی", "Zoom", "تكبير"), zoom, setZoom, 1, 3],
            [t("افقی", "Horizontal", "أفقي"), x, setX, -1, 1],
            [t("عمودی", "Vertical", "عمودي"), y, setY, -1, 1],
          ].map(([label, value, set, min, max]) => (
            <label key={String(label)}>
              {String(label)}
              <input
                type="range"
                min={Number(min)}
                max={Number(max)}
                step=".01"
                value={Number(value)}
                onChange={(e) =>
                  (set as (v: number) => void)(Number(e.target.value))
                }
              />
            </label>
          ))}
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => save()}
          >
            {t("ذخیرهٔ عکس", "Save photo", "حفظ الصورة")}
          </button>
        </>
      )}
      {me.profile.avatar && (
        <button type="button" disabled={busy} onClick={() => save(true)}>
          {t("حذف عکس", "Remove photo", "حذف الصورة")}
        </button>
      )}
    </div>
  );
}
function ProfileCoverEditor({hasCover,onSaved,onCancel}:{hasCover:boolean;onSaved:(value:boolean)=>void;onCancel:()=>void}){
  const [source,setSource]=state<ImageBitmap|null>(null),[zoom,setZoom]=state(1),[x,setX]=state(0),[y,setY]=state(0),
    [loading,setLoading]=state(false),[busy,setBusy]=state(false),[note,setNote]=state("");
  const canvas=useRef<HTMLCanvasElement>(null), alive=useRef(true);
  effect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  effect(()=>()=>source?.close(),[source]);
  const draw=()=>{
    if(!source||!canvas.current)return false;
    const c=canvas.current.getContext("2d");if(!c)return false;
    const width=1200,height=500,scale=Math.max(width/source.width,height/source.height)*zoom,
      w=source.width*scale,h=source.height*scale;
    c.fillStyle="#151017";c.fillRect(0,0,width,height);
    c.drawImage(source,(width-w)*(x+1)/2,(height-h)*(y+1)/2,w,h);
    return true;
  };
  effect(()=>{draw();},[source,zoom,x,y]);
  const choose=async(file:File)=>{
    setNote("");
    if(file.size>20000000){setNote(t("حداکثر حجم تصویر ورودی ۲۰ مگابایت است.","Maximum source image is 20 MB.","حجم الصورة الأقصى ٢٠ ميغابايت."));return;}
    setLoading(true);
    try{
      const image=await createImageBitmap(file);
      if(!alive.current){image.close();return;}
      if(image.width*image.height>60000000){image.close();throw Error("large");}
      setSource(image);setZoom(1);setX(0);setY(0);
    }catch{if(alive.current)setNote(t("تصویر باز نشد. یک فایل JPG، PNG یا WebP انتخاب کن.","Image could not be opened. Try JPG, PNG or WebP.","تعذر فتح الصورة. اختر JPG أو PNG أو WebP."));}
    finally{if(alive.current)setLoading(false);}
  };
  async function save(remove=false){
    if(busy||loading||(!remove&&!source))return;
    setBusy(true);setNote("");
    try{
      let body:Blob|string=JSON.stringify({remove:true});
      if(!remove){
        if(!draw()||!canvas.current)throw Error("canvas");
        let blob:Blob|null=null;
        for(const quality of [.88,.76,.64,.50,.36]){
          blob=await new Promise<Blob|null>(resolve=>canvas.current!.toBlob(resolve,"image/jpeg",quality));
          if(blob&&blob.type==="image/jpeg"&&blob.size<=500000)break;
          blob=null;
        }
        if(!blob)throw Error("size");
        body=blob;
      }
      const r=await fetch("/api/profile-cover",{
        method:"POST",headers:{"Content-Type":remove?"application/json":"image/jpeg"},body,
      });
      if(!r.ok)throw Error(String(r.status));
      onSaved(!remove);
    }catch{if(alive.current)setNote(t("تغییر کاور ذخیره نشد. دوباره تلاش کن.","The cover could not be saved. Try again.","تعذر حفظ الغلاف. حاول مجددًا."));}
    finally{if(alive.current)setBusy(false);}
  }
  return <section className="account-settings profile-cover-editor" id="profile-cover-editor">
    <div className="cover-editor-heading"><div><h2>{t("کاور پروفایل","Profile cover","غلاف الحساب")}</h2><p>{t("تصویر دلخواهت را انتخاب کن و کادر آن را تنظیم کن.","Choose your image and adjust the crop.","اختر صورتك واضبط إطارها.")}</p></div><button type="button" disabled={busy} onClick={onCancel} aria-label={t("بستن ویرایش","Close editor","إغلاق")} >×</button></div>
    <label className="cover-file"><AccountIcon name="image"/><span>{loading?t("در حال آماده‌سازی…","Preparing…","جارٍ التحضير…"):t("انتخاب تصویر از دستگاه","Choose image from device","اختر صورة من الجهاز")}</span><input type="file" accept="image/*" disabled={busy||loading} onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(f)void choose(f);}}/></label>
    {source?<><div className="cover-preview"><canvas width={1200} height={500} ref={canvas} aria-label={t("پیش‌نمایش کاور","Cover crop preview","معاينة الغلاف")}/></div>
      <div className="cover-sliders">
      {([[t("بزرگ‌نمایی","Zoom","تكبير"),zoom,setZoom,1,3],[t("افقی","Horizontal","أفقي"),x,setX,-1,1],[t("عمودی","Vertical","عمودي"),y,setY,-1,1]] as [string,number,(v:number)=>void,number,number][]).map(([label,value,set,min,max])=><label key={label}><span>{label}</span><input disabled={busy} type="range" min={min} max={max} step=".01" value={value} onChange={e=>set(Number(e.target.value))}/></label>)}
      </div></>:<small>{t("نسبت پیشنهادی: ۲٫۴ به ۱ · JPG، PNG یا WebP","Recommended ratio: 2.4:1 · JPG, PNG, WebP","النسبة المفضلة ٢٫٤:١ · JPG أو PNG أو WebP")}</small>}
    {note&&<p className="cover-error" role="alert">{note}</p>}
    <div className="cover-editor-actions"><button type="button" className="primary" disabled={!source||busy||loading} onClick={()=>void save()}>{busy?t("در حال ذخیره…","Saving…","جارٍ الحفظ…"):t("ذخیرهٔ کاور","Save cover","حفظ الغلاف")}</button>
    {hasCover&&<button type="button" disabled={busy||loading} onClick={()=>void save(true)}>{t("بازگشت به پیش‌فرض","Restore default","استعادة الافتراضي")}</button>}</div>
  </section>;
}
/** Sign out only after a confirmation, so a stray tap does not end the session. */
function SignOut({ className, children }: { className: string; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = t("از حساب خارج می‌شوی؟", "Sign out?", "تسجيل الخروج؟");
  return (
    <>
      <button type="button" className={className} onClick={() => dialog.current?.showModal()}>{children}</button>
      <dialog ref={dialog} className="signout-dialog" aria-label={title} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <h2>{title}</h2>
        <p>{t("برای استفادهٔ دوباره باید وارد حساب شوی.", "You will need to sign in again.", "ستحتاج إلى تسجيل الدخول مجددًا.")}</p>
        <form method="post" action="/api/logout" onSubmit={(e) => { if (miniContext()) { e.preventDefault(); void miniLogout(); } }}>
          <button className="danger">{t("خروج", "Sign out", "خروج")}</button>
          <button type="button" onClick={() => dialog.current?.close()}>{t("انصراف", "Cancel", "إلغاء")}</button>
        </form>
      </dialog>
    </>
  );
}

function Account() {
  usePageReady(true);
  const [editing, setEditing] = state(false),[coverEditing,setCoverEditing]=state(false),
    [hasCover,setHasCover]=state(me.profile.cover==="/api/profile-cover"),[coverVersion,setCoverVersion]=state(0),[coverBroken,setCoverBroken]=state(false);
  const coverButton=useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  effect(() => {
    if (!editing) return;
    const frame = requestAnimationFrame(() =>
      settingsRef.current?.scrollIntoView({ block: "start", behavior: "auto" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [editing]);
  effect(()=>{
    if(!coverEditing)return;
    const frame=requestAnimationFrame(()=>document.getElementById("profile-cover-editor")?.scrollIntoView({block:"start",behavior:"auto"}));
    return()=>cancelAnimationFrame(frame);
  },[coverEditing]);
  function toggleSettings(){setCoverEditing(false);setEditing(!editing);}
  function finishCover(value:boolean){
    me.profile.cover=value?"/api/profile-cover":undefined;
    setHasCover(value);setCoverVersion(Date.now());setCoverBroken(false);setCoverEditing(false);
    toast(t("کاور پروفایل به‌روزرسانی شد.","Profile cover updated.","تم تحديث غلاف الحساب."));
    requestAnimationFrame(()=>{coverButton.current?.scrollIntoView({block:"nearest",behavior:"auto"});coverButton.current?.focus({preventScroll:true});});
  }
  return (
    <section className="account-dashboard">
      <div className="account-identity profile-cover-card">
        {hasCover&&!coverBroken&&<img className="profile-cover-image" src={"/api/profile-cover?v="+coverVersion} alt="" onError={()=>setCoverBroken(true)}/>}
        <button ref={coverButton} className="cover-edit-button" type="button" aria-expanded={coverEditing} aria-controls="profile-cover-editor" onClick={()=>{setEditing(false);setCoverEditing(!coverEditing);}}><AccountIcon name="image"/><span>{t("تغییر کاور","Edit cover","تعديل الغلاف")}</span></button>
        <div className="profile-identity-row">
        <button
          type="button"
          className="account-avatar"
          aria-label={t(
            "تغییر عکس پروفایل",
            "Change profile photo",
            "تغيير الصورة",
          )}
          onClick={toggleSettings}
        >
          <ProfileAvatar value={me.profile.avatar} />
        </button>
        <span className="account-who"><strong>{me.profile.name || me.telegram?.name || me.email.split("@")[0]}</strong>{!me.telegram && <small dir="ltr">{me.email}</small>}</span>
        <button
          type="button"
          className="account-edit"
          aria-expanded={editing}
          aria-controls="account-profile-settings"
          style={{ minWidth: 44, minHeight: 44, touchAction: "manipulation" }}
          aria-label={t("ویرایش حساب", "Edit account", "تعديل الحساب")}
          onClick={toggleSettings}
        >
          <AccountIcon name="edit" />
        </button>
        </div>
      </div>
      {coverEditing&&<ProfileCoverEditor hasCover={hasCover} onSaved={finishCover} onCancel={()=>setCoverEditing(false)}/>}
      {editing && (
        <div
          id="account-profile-settings"
          ref={settingsRef}
          className="account-settings"
          style={{ scrollMarginTop: 90 }}
        >
          <button
            type="button"
            onClick={() => setEditing(false)}
            style={{ minHeight: 44, touchAction: "manipulation" }}
          >
            {t("بستن ویرایش", "Close editor", "إغلاق التعديل")}
          </button>
          <AccountSettings />
        </div>
      )}
      <UserStats/>
      <FeedbackPanel/>
      <TelegramAccountPanel/>
      <div className="account-options">
        <label className="account-option">
          <AccountIcon name="globe" />
          <span>{t("زبان سایت", "Language", "اللغة")}</span>
          <select
            aria-label="Language"
            value={lang}
            onChange={(e) => {
              storeValue("language", e.target.value);
              reloadPage();
            }}
          >
            <option value="fa">فارسی</option>
            <option value="en">English</option>
            <option value="ar">العربية</option>
          </select>
        </label>
        <SignOut className="account-option signout">
            <AccountIcon name="logout" />
            <span>{t("خروج از حساب", "Sign out", "تسجيل الخروج")}</span>
            <AccountIcon name="chevron" />
          </SignOut>
      </div>
    </section>
  );
}
function AccountSettings() {
  const [sessions] = useLoad("sessions");
  return (
    <>
      <h2>{me.telegram?.name || me.email}</h2>
      <AvatarEditor />
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          await api("account", {
            name:String(new FormData(e.currentTarget).get("name")||""),
            auto:new FormData(e.currentTarget).has("auto"),
          });
          reloadPage();
        }}
      >
        <label>
          {t("نام نمایشی", "Name", "الاسم")}
          <input name="name" type="text" maxLength={90} defaultValue={me.profile.name || ""} />
        </label>
        <small>{t("حداکثر ۹۰ نویسه","Up to 90 characters","حتى ٩٠ حرفًا")}</small>
        <label><input type="checkbox" name="auto" defaultChecked={me.profile.auto!==false}/>{t("پخش خودکار قسمت بعد","Play next episode","تشغيل الحلقة التالية")}</label>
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
        <SignOut className="signout">{t("خروج", "Sign out", "تسجيل الخروج")}</SignOut>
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
                if(action==="remove")clearPositions(me.historyKey);
                if(miniContext())void miniLogout();else go("/");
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
  const [query, setQuery] = state("");
  const [filter, setFilter] = state("all");
  const [users, refresh] = useLive("admin/users?" + params);
  usePageReady(!!users);
  if (!users || users.failure) return <Loading v={users} />;
  const offset = Number(params.get("offset") || 0);
  return (
    <>
      <div className="flex paging">
        {offset > 0 && (
          <a href={"/admin/users?offset=" + (offset - 500)}>قبلی</a>
        )}
        {users.length === 500 && (
          <a href={"/admin/users?offset=" + (offset + 500)}>بعدی</a>
        )}
      </div>
      {users.length === 0 && <p>کاربری برای نمایش وجود ندارد.</p>}
      <div className="admin-user-filter">
        <input
          placeholder="جست‌وجوی نام، ایمیل یا شناسهٔ تلگرام"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">همهٔ کاربران</option>
          <option value="pending">در انتظار تأیید</option>
          <option value="blocked">مسدود</option>
          <option value="active">فعال</option>
        </select>
      </div>
      <p>
        در انتظار تأیید در این صفحه:{" "}
        {users.filter((u: Row) => !u.role && !u.blocked).length}
      </p>
      {users
        .filter(
          (u: Row) =>
            [u.email,u.telegram_name,u.telegram_username,u.telegram_id].some(v=>String(v||"").toLowerCase().includes(query.toLowerCase())) &&
            (filter === "all" ||
              (filter === "pending" && !u.role && !u.blocked) ||
              (filter === "blocked" && u.blocked) ||
              (filter === "active" && u.role && !u.blocked)),
        )
        .map((u: Row) => (
          <div className="admin-user-card box" key={u.id}>
            <div className="mini-admin-user"><bdi>{u.telegram_name||u.email}</bdi>{u.telegram_id&&<small dir="ltr">Telegram · {u.telegram_username?"@"+u.telegram_username:"ID "+u.telegram_id} {!String(u.id).startsWith("telegram:")&&" · "+u.email}</small>}</div>
            <small>
              {u.blocked
                ? "مسدودشده"
                : u.role === "editor"
                  ? "ویرایشگر"
                  : u.role
                    ? "عضو"
                    : "در انتظار تأیید"}
            </small>
            {me.email !== u.email && (
              <>
                {!u.role && !u.blocked && (
                  <button
                    className="primary"
                    onClick={async () => {
                      await api("admin/user", { id: u.id, role: "member" });
                      toast("عضویت کاربر تأیید شد.");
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
    [searching, setSearching] = state(false),
    [searchError, setSearchError] = state(""),
    [preview, show] = state(false);
  usePageReady(!!s);
  if (!s || s.failure) return <Loading v={s} />;
  const v = { ...s,status:canonicalStatus(s.status), ...ed },
    update = (k: string, value: any) => set((old) => ({ ...old, [k]: value }));
  const fields = {
    title: "عنوان",
    aliases: "نام‌های دیگر و مخفف‌ها",
    year: "سال",
    genres: "ژانر",
    score: "امتیاز از ۱۰۰",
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
          const query = new URLSearchParams(
            new FormData(e.currentTarget) as any,
          );
          if (searching) return;
          setSearching(true); setSearchError(""); results([]);
          try {
            const found = await api("admin/search?" + query);
            results(found);
            if (!found.length)
              setSearchError("نتیجه‌ای پیدا نشد؛ نام انگلیسی یا ژاپنی را امتحان کن.");
          } catch {
            setSearchError("منابع اطلاعات در دسترس نیستند. دوباره تلاش کن؛ اطلاعات قبلی محفوظ است.");
          } finally { setSearching(false);
          }
        }}
      >
        <input name="q" defaultValue={s.name} required />
        <input type="hidden" name="source" value="auto" />
        <button disabled={searching}>{searching ? "در حال جست‌وجو…" : "جست‌وجوی هوشمند"}</button>
      </form>
      {searchError && <p role="alert">{searchError}</p>}
      {!!hits.length && <p>{hits.length} نتیجه — اثر موردنظر را انتخاب کن</p>}
      <div className="ok-meta-results">
      {hits.map((x, i) => (
        <button
          key={i}
          type="button" className="ok-meta-hit"
          onClick={async () => {
            const apply = (data: Row) => set((old) => ({
              ...old,
              ...Object.fromEntries(
                Object.entries(data).filter(
                  ([, value]) =>
                    value != null &&
                    value !== "" &&
                    (!Array.isArray(value) || value.length > 0),
                ),
              ),
            }));
            apply(x);
            results([]);
            try {
              const more = await api("admin/search-details?" + new URLSearchParams(
                Object.fromEntries(["source", "ref", "title", "aliases", "year", "genres", "studio"]
                  .map((k) => [k, String(x[k] ?? "").slice(0, 300)]).concat([["movie", x.movie ? "1" : ""]]))));
              apply(more);
              if (!more.studio || !more.genres) toast("استودیو یا ژانر این اثر در منابع پیدا نشد؛ دستی وارد کن.");
            } catch {
              toast("دریافت استودیو و ژانر انجام نشد؛ دوباره نتیجه را انتخاب کن.");
            }
          }}
        >
          {x.cover && <img src={x.cover} alt="" loading="lazy" referrerPolicy="no-referrer" />}
          <span><bdi>{x.title}</bdi><small>{[x.year,x.format,x.count ? x.count + " قسمت" : "",x.source].filter(Boolean).join(" · ")}</small></span>
        </button>
      ))}
      </div>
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
              const n = Number(String(data[k]).replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)%16)).replace("٫","."));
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
      {s.entries.map(unpack).map((x: Row) => {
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
                if (data.ep < 0 || data.season < 0)
                  return toast(
                    "شمارهٔ فصل و قسمت نمی‌تواند منفی باشد.",
                  );
                if (+data.start > +data.stop)
                  return toast(
                    "زمان پایان تیتراژ آغازین باید بعد از زمان شروع آن باشد.",
                  );
                if (
                  x.kind === "video" &&
                  (data.caption ||
                    data.summary ||
                    data.thumbnail ||
                    data.runtime)
                ) {
                  data.descr =
                    "OKIMA1:" +
                    JSON.stringify([
                      data.descr || "",
                      data.caption.trim(),
                      data.summary.trim(),
                      data.thumbnail,
                      data.runtime,
                    ]);
                  if (data.descr.length > 2000)
                    return toast(
                      "حجم اطلاعات قسمت زیاد است. متن را کوتاه‌تر کن.",
                    );
                }
                await api("admin/media", { ...data, id: x.id, saveMarks:x.kind==="video" });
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
                    min={0} step={k==="ep"?"any":1}
                    required={k === "ep" || k === "season"}
                    defaultValue={x[k] ?? marks[k]}
                    type={["version", "descr"].includes(k) ? "text" : "number"}
                  />
                </label>
              ))}
              {x.kind === "video" && <EpisodeFields file={x} />}
              <button className="primary">ذخیرهٔ فایل</button>
            </form>
          </details>
        );
      })}
    </>
  );
}
function AdminNavigation() {
  const tab = me.role!=="owner" && ["telegram","drive"].includes(params.get("tab")||"") ? "dashboard" : params.get("tab") || "dashboard";
  const links = [
    ["/admin", "داشبورد", "home"],
    ["/admin?tab=content", "انیمه‌ها", "list"],
    ...(me.role==="owner"?[["/admin?tab=drive", "گوگل درایو", "history"]]:[]),
    ["/admin?tab=reports", "گزارش‌ها", "list"],
  ];
  if (me.role === "owner") {
    links.splice(1, 0, ["/admin/users", "کاربران", "user"]);
    links.push(["/admin?tab=telegram","تلگرام","bell"]);
  }
  return (
    <aside className="admin-sidebar">
      <strong>پنل مدیریت</strong>
      {links.map(([url, label, icon]) => (
        <button
          type="button"
          key={url}
          className={
            (
              id === "users"
                ? url === "/admin/users"
                : !id &&
                  (url === "/admin"
                    ? tab === "dashboard"
                    : url.endsWith("=" + tab))
            )
              ? "admin-active"
              : ""
          }
          onClick={() => assignPage(url)}
        >
          <AccountIcon name={icon} />
          {label}
        </button>
      ))}
    </aside>
  );
}
// Owner switch: require an account to enter, or open the site to everyone.
function AccessSwitch() {
  const [data] = useLoad("admin/access");
  const [choice, setChoice] = state<boolean | null>(null),
    [busy, setBusy] = state(false);
  if (!data || data.failure) return <Loading v={data} />;
  const on: boolean = choice ?? data.requireLogin;
  async function change(next: boolean) {
    setBusy(true);
    try {
      setChoice((await api("admin/access", { requireLogin: next })).requireLogin);
      toast(next ? "ورود با حساب فعال شد." : "سایت برای همه باز شد.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "ذخیره نشد؛ دوباره تلاش کنید.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="admin-panel">
      <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <strong>احراز کاربر برای ورود</strong>
        <input
          type="checkbox"
          role="switch"
          className="account-switch"
          style={{ width: 44, height: 24, flex: "0 0 44px" }}
          checked={on}
          disabled={busy}
          onChange={(e) => void change(e.target.checked)}
        />
      </label>
      <p>
        {on
          ? "فعال: برای ورود باید حساب ساخت یا با حساب قبلی وارد شد." +
            (data.approval ? " حساب‌های تازه تا تأیید شما در بخش «کاربران» منتظر می‌مانند." : "")
          : "غیرفعال: سایت بدون حساب برای همه باز است. پنل مدیریت همچنان قفل می‌ماند."}
      </p>
    </section>
  );
}
function Admin() {
  const [deleting, setDeleting] = state("");
  const [removed, setRemoved] = state<string[]>([]);
  const tab = me.role!=="owner" && ["telegram","drive"].includes(params.get("tab")||"") ? "dashboard" : params.get("tab") || "dashboard";
  // The server updates Drive by itself every 3 minutes; the panel follows it.
  const [stats, refresh] = useLive(id || tab === "telegram" ? "" : "admin/stats", 20000),
    [selected, pick] = state<string[]>([]);
  const [rows, reload] = useLive(
    id || tab === "telegram" ? "" : "admin/list?" + params,
    180000,
    stats?.stats ? [stats.sync?.auto?.at, stats.stats.files, stats.stats.shows].join(":") : 0,
  );
  usePageReady(!id && !(tab==="telegram"&&me.role==="owner") && !!(stats?.failure||rows?.failure||(stats&&rows)));
  const syncInfo: Row | undefined = stats?.sync;
  const autoAt = Number(syncInfo?.auto?.at) || 0;
  const autoTime = autoAt
    ? new Date(autoAt).toLocaleString("fa-IR", {
        ...(new Date(autoAt).toDateString() === new Date().toDateString()
          ? {}
          : { month: "long" as const, day: "numeric" as const }),
        hour: "2-digit",
        minute: "2-digit",
      })
    : "هنوز انجام نشده";
  async function deleteShow(s: Row) {
    if (deleting || !window.confirm(
      "اثر «" + (s.title || s.name) + "» و قسمت‌ها و سابقهٔ تماشای آن از اوکیما حذف شوند؟\nفایل‌های اصلی گوگل درایو باقی می‌مانند و همگام‌سازی دوباره این اثر را وارد نمی‌کند."
    )) return;
    setDeleting(s.id);
    try {
      await api("admin/delete-show", {id: s.id, confirm: true});
      setRemoved(old => [...old, s.id]);
      pick(old => old.filter(x => x !== s.id));
      reload(); refresh();
      toast("اثر به‌طور کامل از اوکیما حذف شد.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "حذف انجام نشد؛ دوباره تلاش کنید.");
    } finally { setDeleting(""); }
  }
  // Checks Google Drive every 10 seconds while the panel is visible.
  effect(() => {
    let busy = false;
    const run = async () => {
      if (busy || document.hidden || !navigator.onLine) return;
      busy = true;
      try {
        const r = await api("admin/auto-sync", {});
        if (r.added || r.changed) { refresh(); reload(); }
      } catch {} finally { busy = false; }
    };
    void run();
    const timer = window.setInterval(run, 10000);
    return () => window.clearInterval(timer);
  }, [refresh, reload]);
  if (id === "users")
    return (
      <>
        <h1>مدیریت کاربران</h1>
        <Users />
      </>
    );
  if (id) return <Editor />;
  if (tab==="telegram" && me.role==="owner") return <TelegramAdmin/>;
  if (!stats || stats.failure || !rows || rows.failure)
    return <Loading v={stats?.failure ? stats : rows} />;
  return (
    <>
      <div className="admin-heading">
        <div>
          <small>OKIMA ADMIN</small>
          <h1>
            {(
              {
                dashboard: "داشبورد",
                content: "مدیریت انیمه‌ها",
                drive: "گوگل درایو",
                reports: "گزارش فعالیت‌ها",
              } as Record<string, string>
            )[tab] || "داشبورد"}
          </h1>
        </div>
        <div role="status" style={{ display: "grid", gap: 4, textAlign: "end" }}>
          <span style={{ fontSize: 12, opacity: 0.75 }}>آخرین به‌روزرسانی خودکار</span>
          <strong style={{ fontSize: 18 }}>{autoTime}</strong>
        </div>
      </div>
      {tab === "dashboard" && me.role === "owner" && <AccessSwitch />}
      {(syncInfo?.total > 0 || syncInfo?.auto?.error) && (
        <div className="admin-sync-state" role="status">
          <div className="admin-sync-line">
            <span className={syncInfo.running ? "sync-dot sync-dot-active" : "sync-dot"} />
            <strong>{syncInfo.failed || syncInfo.auto?.error ? "خطا در همگام‌سازی" : "بررسی کامل درایو در پس‌زمینه"}</strong>
          </div>
          <div className="admin-sync-counts">
            <span>باقی‌مانده: {syncInfo.pending}</span><span>آماده: {syncInfo.ready}</span><span>خطای نهایی: {syncInfo.failed}</span>
          </div>
          {(syncInfo.auto?.error || syncInfo.lastError) && <small dir="auto">{syncInfo.auto?.error || syncInfo.lastError}</small>}
        </div>
      )}
      <div className="admin-metrics">
        {Object.entries({
          shows: "عنوان",
          files: "فایل",
          users: "کاربر",
          plays: "سابقهٔ تماشا",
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
      {tab === "drive" && me.role === "owner" && <DriveManager/>}
      {(tab === "dashboard" || tab === "drive") && (
        <details className="admin-panel" open>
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
                    try {
                      await api("admin/retry", { id: j.id });
                      refresh(); reload();
                      toast("تلاش دوباره انجام شد.");
                    } catch (e) {
                      toast(e instanceof Error ? e.message : "تلاش دوباره ناموفق بود.");
                    }
                  }}
                >
                  تلاش دوباره
                </button>
              )}
            </p>
          ))}
        </details>
      )}
      {(tab === "dashboard" || tab === "reports" || tab === "drive") && (
        <details className="admin-panel" open={tab !== "dashboard"}>
          <summary>فایل‌های تکراری و گزارش فعالیت‌ها</summary>
          {!stats.duplicates.length && <p>فایل تکراری پیدا نشد.</p>}
          {stats.duplicates.map((x: Row, i: number) => (
            <p key={i}>
              {x.name} ×{x.n}
            </p>
          ))}
          {stats.logs.map((x: Row, i: number) => (
            <p key={i} dir="ltr">
              {new Date(x.stamp).toLocaleString()} {x.actor} {x.action}{" "}
              {x.detail}
            </p>
          ))}
        </details>
      )}
      {(tab === "dashboard" || tab === "content") && (
        <section className="admin-panel">
          <h2>کتابخانهٔ انیمه</h2>
          <form className="flex">
            <input type="hidden" name="tab" value={tab} />
            <input
              name="q"
              placeholder="جست‌وجوی نام انیمه"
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
                  try {
                    await api("admin/bulk", { ids: selected, hidden });
                    pick([]);
                    reload();
                    refresh();
                  } catch (e) {
                    toast(e instanceof Error ? e.message : "تغییر وضعیت انجام نشد؛ دوباره تلاش کنید.");
                  }
                }}
              >
                {hidden ? "مخفی کردن" : "انتشار گروهی"} ({selected.length})
              </button>
            ))}
          </div>
          {Array.from(new Map<string, Row>(rows.map((s: Row) => [s.id, s])).values()).filter((s: Row) => !removed.includes(s.id)).map((s: Row) => (
            <div className="admin-show box" key={s.id}>
              <Art src={s.cover} />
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
              <div className="admin-show-main">
                <bdi className="admin-show-title">{s.title || s.name}</bdi>
                <small>{s.hidden ? "پیش‌نویس" : "منتشرشده"} · {s.episodes || 0} قسمت{s.unsupported ? " · " + s.unsupported + " فایل با فرمت پشتیبانی‌نشده" : ""}</small>
                <div className="admin-show-actions">
                  <a href={"/admin/" + s.id}>ویرایش</a>
                  {me.role === "owner" && (
                    <button type="button" className="admin-delete-show"
                      aria-label={"حذف کامل " + (s.title || s.name)}
                      disabled={!!deleting}
                      onClick={() => deleteShow(s)}>
                      {deleting === s.id ? "در حال حذف…" : "حذف کامل"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
          <div className="flex">
            {[-24, 24].map((n) => (
              <button
                key={n}
                disabled={
                  n < 0 ? !Number(params.get("offset")) : rows.length < 24
                }
                onClick={() => {
                  params.set(
                    "offset",
                    String(Number(params.get("offset")) + n),
                  );
                  go("/admin?" + params);
                }}
              >
                {n < 0 ? "قبلی" : "بعدی"}
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
function Brand() {
  return (
    <span className="logo" dir="ltr" role="img" aria-label="Okima">
      <svg
        className="brand-icon"
        viewBox="0 0 1254 1254"
        aria-hidden="true"
        fill="#ff122f"
      >
        <path
          fillRule="evenodd"
          d="
          M65 749 Q55 470 272 284 Q297 120 350 30 Q360 10 374 27 Q425 83 470 181
          Q626 135 782 182 Q833 79 883 26 Q897 12 906 31 Q957 136 981 286
          Q1225 501 1110 795 Q1122 579 969 440 Q957 495 931 537 L1034 649
          Q947 648 899 694 Q942 703 983 726 Q745 763 676 920 Q634 955 613 958
          Q593 955 552 920 Q475 763 266 726 Q305 702 348 694 Q293 649 214 649
          L320 537 Q292 494 279 433 Q113 563 65 749 Z
          M510 251 Q626 214 744 251 L692 345 Q626 332 560 345 Z
          M352 177 Q303 334 334 511 Q377 384 465 419 Q425 301 352 177 Z
          M899 177 Q950 334 913 511 Q861 386 783 419 Q832 288 899 177 Z
          M370 573 C467 669 511 600 574 763 C493 667 449 780 370 573 Z
          M875 573 C776 669 727 600 665 763 C746 667 795 780 875 573 Z
        "
        />
        <path
          d="
          M244 501 C70 903 540 1205 738 972 Q685 979 647 1001
          Q820 804 1015 853 Q924 890 883 947 Q1075 929 1190 773
          C1146 1098 831 1295 535 1236 C74 1144 -57 765 244 501 Z
        "
        />
      </svg>
      <svg
        className="wordmark"
        viewBox="0 0 172 44"
        aria-hidden="true"
        fill="currentColor"
      >
        <g transform="translate(6 0) skewX(-8)" fillRule="evenodd">
          <path d="M20 4C8.6 4 0 12.4 0 23.5S8.6 43 20 43 40 34.6 40 23.5 31.4 4 20 4ZM20 13C26.1 13 30 17.5 30 23.5S26.1 34 20 34 10 29.5 10 23.5 13.9 13 20 13Z" />
          <path d="M43 3H52.5V24L61.8 14H73L61 26.6 73 42H61.4L52.5 30V42H43Z" />
          <path d="M75 14H84.5V42H75Z" />
          <path fill="#ff1231" d="M75 2H86L83.5 10.5H73Z" />
          <path d="M89 14H98V17.2C102 11.8 111 11.8 114.5 17.7 120 10.5 135 11.2 135 24.3V42H125.5V26C125.5 19.6 116.7 19.8 116.7 26.5V42H107.3V26C107.3 19.6 98.5 19.8 98.5 26.5V42H89Z" />
          <path d="M158.8 14H168V42H158.8V39.1C151.5 47.1 137.7 42.1 137.7 28S151.5 8.8 158.8 16.9ZM153 21.5C144.8 21.5 144.8 34.5 153 34.5S161.2 21.5 153 21.5Z" />
        </g>
      </svg>
    </span>
  );
}
function Language() {
  return (
    <select
      aria-label="Language"
      value={lang}
      onChange={(e) => {
        storeValue("language", e.target.value);
        reloadPage();
      }}
    >
      <option value="fa">FA</option>
      <option value="en">EN</option>
      <option value="ar">AR</option>
    </select>
  );
}
type CatalogSearch = {
  value: string;
  edit: (value: string) => void;
  submit: () => void;
  busy: boolean;
};
function HeaderSearch({ catalog }: { catalog?: CatalogSearch }) {
  const field = useRef<HTMLInputElement>(null);
  const [room, setRoom] = state(0);
  effect(() => {
    const input = field.current;
    if (!input) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setRoom(width >= 220 ? 2 : width >= 125 ? 1 : 0);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, []);
  const placeholder = [
    t("جست‌وجو…", "Search…", "بحث…"),
    t("انیمه یا شخصیت…", "Anime or character…", "أنمي أو شخصية…"),
    t(
      "جست‌وجو در انیمه‌ها، شخصیت‌ها…",
      "Search anime, characters…",
      "ابحث عن أنمي أو شخصية…",
    ),
  ][room];
  function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (catalog?.busy) return;
    const term = field.current?.value.trim() || "";
    field.current?.blur();
    if (catalog) {
      catalog.submit();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    if (!term) {
      go("/browse");
      return;
    }
    try {
      const raw = JSON.parse(localStorage.getItem("terms") || "[]");
      const recent = Array.isArray(raw)
        ? raw.filter((x) => typeof x === "string")
        : [];
      localStorage.setItem(
        "terms",
        JSON.stringify(Array.from(new Set([term, ...recent])).slice(0, 8)),
      );
    } catch {}
    go("/browse?smart=1&q=" + encodeURIComponent(term));
  }
  return (
    <form
      className="quick"
      dir={direction}
      role="search"
      aria-label={aiLabel}
      onSubmit={send}
    >
      <input
        type="search"
        enterKeyHint="search"
        name={catalog ? "q" : "term"}
        ref={field}
        value={catalog?.value}
        onChange={(e) => catalog?.edit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.currentTarget.value)
            e.currentTarget.blur();
        }}
        autoComplete="off"
        maxLength={320}
        placeholder={placeholder}
        aria-label={t("جست‌وجو در آرشیو", "Search library", "البحث في المكتبة")}
        title={aiLabel + " · Gemini"}
      />
      <button type="submit" aria-label={aiLabel} disabled={catalog?.busy}>
        <AccountIcon name="search" />
      </button>
    </form>
  );
}
function Header({ catalog }: { catalog?: CatalogSearch }) {
  const [alerts] = useLoad(page === "alerts" || me.guest ? "" : "alerts");
  const current =
    page === "browse" && params.has("saved")
      ? "/browse?saved=1"
      : ["watch", "anime"].includes(page)
        ? "/"
        : page === "party"
        ? "/party"
        : location.pathname;
  const search = t("جست‌وجو", "Explore", "بحث"),
    account = t("حساب من", "Account", "حسابي"),
    news = t("اعلان‌ها", "Alerts", "إشعارات");
  return (
    <header className="site-head" dir="ltr">
      <a href="/" aria-label="Okima" className="home-link">
        <Brand />
      </a>
      <nav>
        {[
          ["/", t("خانه", "Home", "الرئيسية"), "home"],
          ["/browse", search, "search"],
          ["/browse?saved=1", t("فهرست من", "My list", "قائمتي"), "bookmark"],
          ["/history", t("تاریخچه", "History", "السجل"), "history"],
          ["/party", t("گروهی", "Party", "جماعي"), "party"],
          ["/account", account, "user"],
        ].map(([url, label, icon]) => (
          <a
            key={url}
            href={url}
            className={url === current ? "active" : ""}
            aria-current={url === current ? "page" : undefined}
          >
            <AccountIcon name={icon} />
            {label}
          </a>
        ))}
      </nav>
      <HeaderSearch catalog={catalog} />
      <a
        href="/alerts"
        className={"bell-link" + (Array.isArray(alerts)&&alerts.some((x:Row)=>x.added>Number(stored(alertKey())||0)) ? " dot" : "")}
        aria-label={news}
        title={news}
      >
        <AccountIcon name="bell" />
      </a>
      <a
        href="/account"
        className="header-avatar"
        aria-label={account}
        title={account}
      >
        <ProfileAvatar value={me.profile.avatar} />
      </a>
    </header>
  );
}
function loginUrl(){
  const u=new URL(location.href);u.searchParams.delete("loginError");
  return "/api/login?next="+encodeURIComponent(u.pathname+u.search);
}
function Welcome({ pending = false }) {
  usePageReady(true);
  const [telegramConfig]=useLoad("telegram/config");
  const tgLink=botLink(telegramConfig?.username||"");
  return (
    <main className="owner welcome">
      <section>
        <Brand />
        <h1>
          {pending
            ? t("در انتظار تأیید مدیر", "Awaiting approval", "بانتظار الموافقة")
            : t("ورود به اوکیما", "Welcome to Okima", "مرحبًا بك في أوكيما")}
        </h1>
        {pending ? (
          <>
            <p>
              {t(
                "درخواست عضویتت ثبت شد. بعد از تأیید مدیر می‌تونی وارد بشی.",
                "Your request has been received. Sign in again after approval.",
                "تم استلام طلبك. سجّل الدخول بعد موافقة المسؤول.",
              )}
            </p>
            <SignOut className="signout">{t("خروج", "Sign out", "خروج")}</SignOut>
          </>
        ) : (
          <>
            <p>
              {t(
                "برای ورود یا ساخت حساب، با گوگل ادامه بده.",
                "Sign in or create an account with Google.",
                "سجّل الدخول أو أنشئ حسابًا باستخدام Google.",
              )}
            </p>
            <a className="primary" href={loginUrl()}>
              <strong dir="ltr">G</strong>
              {t(
                "ادامه با گوگل",
                "Continue with Google",
                "المتابعة باستخدام Google",
              )}
            </a>
          </>
        )}
        {!pending&&tgLink&&<a className="mini-secondary" href={tgLink}><TelegramIcon/>{t("ورود با اپ تلگرام","Open Telegram app","افتح تطبيق تلغرام")}</a>}
        <Language />
      </section>
    </main>
  );
}
// Pages that need a personal account, as seen by a visitor of an open site.
function SignInPrompt() {
  usePageReady(true);
  return (
    <div className="owner welcome" style={{ minHeight: "60dvh" }}>
      <section>
        <h1>{t("برای این بخش وارد شو", "Sign in to use this page", "سجّل الدخول لاستخدام هذه الصفحة")}</h1>
        <p>
          {t(
            "تماشا برای همه آزاد است. فهرست، تاریخچه و اعلان‌ها به حساب نیاز دارند.",
            "Anyone can watch. Your list, history and alerts need an account.",
            "المشاهدة متاحة للجميع. القائمة والسجل والإشعارات تتطلب حسابًا.",
          )}
        </p>
        {miniContext() ? (
          // Google sign-in does not work inside Telegram's web view.
          <a className="primary" href="/telegram" onClick={() => clearMiniSignedOut()}>
            <TelegramIcon />
            {t("ورود با تلگرام", "Sign in with Telegram", "الدخول عبر تلغرام")}
          </a>
        ) : (
          <a className="primary" href={loginUrl()}>
            <strong dir="ltr">G</strong>
            {t("ادامه با گوگل", "Continue with Google", "المتابعة باستخدام Google")}
          </a>
        )}
        <Language />
      </section>
    </div>
  );
}
function SiteLayout({
  children,
  catalog,
}: {
  children: React.ReactNode;
  catalog?: CatalogSearch;
}) {
  return (
    <>
      <Header catalog={catalog} />
      <ConnectionBanner/>
      <main>{children}</main>
      <aside id="notice" role="status" />
    </>
  );
}
function TelegramIcon(){
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M21 3 3.8 9.7c-1.1.4-1.1 1 .1 1.4l4.4 1.4 1.8 5.7c.2.7.5.8 1.1.4l2.5-2.4 4.7 3.4c.8.6 1.2.2 1.4-.7l3-14.4c.2-1.1-.6-1.9-1.8-1.5Z" fill="currentColor"/><path d="m8.3 12.5 9.5-6.1-7.5 7.8-.2 4.1" stroke="#0f1218" strokeWidth="1.15" strokeLinejoin="round"/></svg>;
}
const telegramError=(code:string)=>({
  telegram_disabled:t("اتصال تلگرام هنوز توسط مدیر فعال نشده است.","Telegram is not configured yet.","لم يتم ربط تلغرام بعد."),
  blocked:t("دسترسی این حساب مسدود شده است.","This account is blocked.","هذا الحساب محظور."),
  invalid_or_expired:t("نشست تلگرام منقضی یا نامعتبر است؛ اپ را ببند و دوباره از ربات باز کن.","Your launch has expired. Reopen Okima from the bot.","انتهت صلاحية الجلسة. أعد فتح التطبيق."),
  reopen:t("برای ورود دوباره، اپ را ببند و از ربات باز کن.","Close and reopen the app from the bot.","أغلق التطبيق وافتحه من البوت."),
  invalid_code:t("کد اتصال نامعتبر یا منقضی است.","Invalid or expired link code.","رمز الربط غير صالح أو منتهٍ."),
  pair_unavailable:t("اتصال فقط برای حساب تلگرامیِ تازه و تأییدنشده و حساب گوگلِ عضو امکان‌پذیر است.","Pairing requires a new pending Telegram account and an approved Google member.","الربط يتطلب حساب تلغرام جديدًا وعضو Google معتمدًا."),
  open_bot_first:t("ابتدا گفت‌وگو با ربات را شروع کن و اجازهٔ ارسال پیام بده.","Start the bot and allow messages first.","ابدأ البوت واسمح بالرسائل."),
  rate:t("کمی صبر کن و دوباره امتحان کن.","Try again shortly.","حاول مجددًا بعد قليل."),
  missing_secrets:"توکن و Secret وب‌هوک را در تنظیمات Cloudflare ذخیره کن.",
  webhook_failed:"تنظیم وب‌هوک ناموفق بود. تنظیمات ربات و Secret را بررسی کن.",
  bot_unavailable:"توکن ربات معتبر نیست یا ارتباط با تلگرام برقرار نشد."
} as Record<string,string>)[code]||error;
async function telegramApi(route:string,body?:any,signal?:AbortSignal,timeout=10000){
  const r=await requestJSON("/api/"+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}, {signal,timeout,retries:0});
  if(r.data?.error==="admin_session")window.dispatchEvent(new Event("admin-expired"));
  if(!r.ok)throw Error(r.data?.error||"network");
  return r.data;
}
const telegramProblem=(e:any)=>e instanceof RequestFailure ? connectionMessage(e.code)
  : /^Telegram SDK/i.test(e?.message||"") ? t("اتصال به سرویس تلگرام برقرار نشد. دوباره تلاش کن.","Could not load Telegram. Try again.","تعذر تحميل تلغرام. حاول مجددًا.")
  : telegramError(e instanceof Error?e.message:"network");
function MiniGate({ resume = false, onGuest }: { resume?: boolean; onGuest?: () => void }) {
  const [status,setStatus]=state<"loading"|"pending"|"error"|"ready">("loading");
  usePageReady(status==="pending"||status==="error");
  const [problem,setProblem]=state("");
  const [person,setPerson]=state<Row|null>(null);
  const [cfg,setCfg]=state<Row|null>(null);
  const [code,setCode]=state("");
  const [pairing,setPairing]=state(false);
  const [busy,setBusy]=state(false);
  const [attempt,repeat]=state(0);
  const pollNow=useRef<()=>void>(()=>{});
  const [polling,setPolling]=state(false);
  effect(()=>{
    if(status!=="error")return;
    const controller=new AbortController();
    void telegramApi("telegram/config",undefined,controller.signal).then(x=>{if(!controller.signal.aborted)setCfg(x);}).catch(()=>{});
    return()=>controller.abort();
  },[status]);
  effect(()=>{
    let live=true;
    const controller=new AbortController();
    setProblem("");
    const run=async()=>{
      try{
        const tg=await activateMini();
        if(!live)return;
        if(!tg?.initData){setStatus("error");setProblem(t("این اپ را از ربات رسمی اوکیما در تلگرام باز کن.","Open this app from the official Okima Telegram bot.","افتح التطبيق من بوت أوكيما الرسمي."));return;}
        if(miniSignedOut()){setStatus("error");setProblem(telegramError("reopen"));return;}
        if(resume){
          const current=await telegramApi("me",undefined,controller.signal);
          if(!live)return;
          if(current.telegram && current.pending){
            setPerson(current.telegram);setStatus("pending");return;
          }
        }
        // Every launch at /telegram authenticates signed initData server-side,
        // even if another web account already has an old session in the webview.
        const signed=await telegramApi("telegram/login",{initData:tg.initData},controller.signal,15000);
        if(!live)return;
        setPerson(signed.telegram);
        const start=miniStartPath(signed.startParam);
        rememberMiniPath(resume && start==="/" ? location.pathname : start);
        if(signed.pending){setStatus("pending");return;}
        setStatus("ready");
        const verified=await telegramApi("me",undefined,controller.signal);
        if(!live)return;
        if(!verified.email || verified.pending || verified.telegram?.id!==signed.telegram?.id)throw Error("reopen");
        replacePage(takeMiniPath());
      }catch(e){if(live){setStatus("error");setProblem(telegramProblem(e));}}
    };
    void run();
    return()=>{live=false;controller.abort();};
  },[attempt,resume]);
  effect(()=>{
    if(status!=="pending")return;
    let live=true, busy=false, failures=0, timer=0, controller:AbortController|undefined;
    const schedule=()=>{
      window.clearTimeout(timer);
      if(live && !document.hidden && navigator.onLine!==false)
        timer=window.setTimeout(check,Math.min(30000,6000*2**failures));
    };
    const check=async()=>{
      if(!live||busy||document.hidden||navigator.onLine===false)return;
      window.clearTimeout(timer);busy=true;setPolling(true);
      controller=new AbortController();
      try{
        const u=await telegramApi("me",undefined,controller.signal,8000);
        if(!live)return;
        failures=0;setProblem("");
        if(!u.pending&&u.email&&u.telegram?.id===person?.id){setStatus("ready");replacePage(takeMiniPath());return;}
        else if((!u.pending&&!u.email)||(u.telegram&&u.telegram.id!==person?.id)){setProblem(telegramError("reopen"));setStatus("error");return;}
      }catch(e){if(live){failures=Math.min(3,failures+1);setProblem(telegramProblem(e));}}
      finally{busy=false;if(live){setPolling(false);schedule();}}
    };
    const active=()=>{window.clearTimeout(timer);if(!document.hidden && navigator.onLine!==false)void check();};
    pollNow.current=()=>void check();
    schedule();
    document.addEventListener("visibilitychange",active);
    window.addEventListener("online",active);
    window.addEventListener("offline",active);
    return()=>{live=false;window.clearTimeout(timer);controller?.abort();pollNow.current=()=>{};document.removeEventListener("visibilitychange",active);window.removeEventListener("online",active);window.removeEventListener("offline",active);};
  },[status,person?.id]);
  const claim=async(e:React.FormEvent)=>{
    e.preventDefault(); if(busy)return;
    setBusy(true);setProblem("");
    try{await telegramApi("telegram/pair",{code});replacePage(takeMiniPath());}
    catch(e){setProblem(telegramProblem(e));}
    finally{setBusy(false);}
  };
  const bot=botLink(cfg?.username||"");
  return <main className="mini-gate" dir={direction}>
    <ConnectionBanner/>
    <div className="mini-gate-art" aria-hidden="true"/>
    <section className={"mini-gate-card"+((status==="loading"||status==="ready")?" mini-loading":"")}>
      <Brand/>
      <div className="mini-gate-kicker"><TelegramIcon/> TELEGRAM MINI APP</div>
      {status==="loading"||status==="ready"?<>
        <h1>{status==="ready"?t("در حال باز کردن آرشیو","Opening your library","جارٍ فتح المكتبة"):t("در حال اتصال امن","Connecting securely","جارٍ الاتصال الآمن")}</h1>
        <p>{t("ورود با حساب تلگرام","Signing in with Telegram","تسجيل الدخول باستخدام تلغرام")}</p>
      </>:status==="pending"?<>
        <div className="mini-status-icon"><AccountIcon name="history"/></div>
        <h1>{t("در انتظار تأیید مدیر","Awaiting approval","بانتظار الموافقة")}</h1>
        <p><bdi>{person?.name}</bdi> · {t("درخواست عضویت ثبت شده است. این صفحه بعد از تایید خودکار باز می‌شود.","Request received. This screen updates automatically after approval.","تم استلام الطلب. يتم التحديث تلقائيًا عند الموافقة.")}</p>
        <button type="button" className="mini-secondary" disabled={polling} onClick={()=>pollNow.current()}>{polling?t("در حال بررسی…","Checking…","جارٍ التحقق…"):t("بررسی وضعیت تأیید","Check approval status","تحقق من الموافقة")}</button>
        <button type="button" className="mini-secondary" onClick={()=>setPairing(x=>!x)}>{t("قبلاً در سایت حساب دارم","I already have an account","لدي حساب سابق")}</button>
        {pairing&&<form className="mini-pair-form" onSubmit={claim}>
          <label>{t("کد اتصال از حساب سایت","Link code from your website account","رمز الربط من حسابك")}</label>
          <input dir="ltr" value={code} onChange={e=>setCode(e.target.value)} placeholder="XXXX XXXX XXXX XXXX XXXX XXXX" autoComplete="off" maxLength={35} required/>
          <button className="primary" disabled={busy}>{t("اتصال حساب‌ها","Link accounts","ربط الحسابين")}</button>
        </form>}
        <button type="button" className="mini-text-button" onClick={()=>void miniLogout()}>{t("خروج","Sign out","خروج")}</button>
      </>:<>
        <div className="mini-status-icon"><TelegramIcon/></div>
        <h1>{t("ورود به اوکیما","Open Okima","افتح أوكيما")}</h1>
        {bot&&<a href={bot} className="primary">{t("باز کردن در تلگرام","Open in Telegram","افتح في تلغرام")}</a>}
        <button className="mini-secondary" onClick={()=>{clearMiniSignedOut();setStatus("loading");repeat(x=>x+1);}}>{miniSignedOut()?t("ورود دوباره","Sign in again","تسجيل الدخول مجددًا"):t("تلاش دوباره","Try again","حاول مجددًا")}</button>
        {currentTelegram()?.initData&&<button className="mini-secondary" onClick={()=>currentTelegram()?.close?.()}>{t("بستن و باز کردن دوباره اپ","Close and reopen","أغلق التطبيق وأعد فتحه")}</button>}
        {onGuest&&<button type="button" className="mini-text-button" onClick={onGuest}>{t("ادامه به‌عنوان مهمان","Continue as guest","المتابعة كضيف")}</button>}
        {!currentTelegram()?.initData&&<a className="mini-text-button" href="/" onClick={()=>{try{sessionStorage.removeItem("okima-mini");}catch{}}}>{t("ورود از سایت","Website sign-in","الدخول من الموقع")}</a>}
      </>}
      {problem&&<p className="mini-error" role="alert">{problem}</p>}
      <Language/>
    </section>
  </main>;
}
function TelegramAccountPanel(){
  const [config]=useLoad("telegram/config");
  const [pairCode,setPairCode]=state("");
  const [notice,setNotice]=state("");
  const [busy,setBusy]=state(false);
  const [notify,setNotify]=state(!!me.telegram?.notifications);
  const [linkCode,setLinkCode]=state("");
  const link=async(e:React.FormEvent)=>{
    e.preventDefault(); if(busy)return;
    setBusy(true);setNotice("");
    try{await telegramApi("telegram/pair",{code:linkCode});reloadPage();}
    catch(e){setNotice(telegramProblem(e));setBusy(false);}
  };
  if(!me.telegramEnabled&&!miniContext())return null;
  const url=botLink(config?.username||"");
  const toastStatus=(message:string)=>setNotice(message);
  const alerts=async()=>{
    if(busy)return;
    setBusy(true);setNotice("");
    try{
      if(!notify && miniContext()){
        const tg=currentTelegram();
        if(tg?.requestWriteAccess&&tg.isVersionAtLeast?.("6.9")){
          const allowed=await new Promise<boolean>(resolve=>{let done=false;const finish=(v:boolean)=>{if(!done){done=true;clearTimeout(timer);resolve(v);}};const timer=window.setTimeout(()=>finish(false),30000);try{tg.requestWriteAccess(finish);}catch{finish(false);}});
          if(!allowed){toastStatus(telegramError("open_bot_first"));return;}
        }
      }
      const result=await telegramApi("telegram/notifications",{on:!notify});setNotify(result.on);
      toastStatus(result.on?t("اعلان‌ها فعال شدند.","Notifications enabled.","تم تفعيل الإشعارات."):t("اعلان‌ها خاموش شدند.","Notifications disabled.","تم إيقاف الإشعارات."));
    }catch(e){toastStatus(telegramProblem(e));}
    finally{setBusy(false);}
  };
  const makeCode=async()=>{
    setBusy(true);setNotice("");
    try{const x=await telegramApi("telegram/pair-code",{});setPairCode(x.code);}
    catch(e){toastStatus(telegramProblem(e));}
    finally{setBusy(false);}
  };
  return <section className="mini-account-panel" dir={direction}>
    <div className="mini-account-heading"><TelegramIcon/><div><strong>Telegram</strong><small>{me.telegram?t("حساب متصل","Connected","حساب متصل"):t("اتصال حساب","Connect your account","ربط الحساب")}</small></div></div>
    {me.telegram?<>
      <div className="mini-account-user"><bdi>{me.telegram.name}</bdi><small dir="ltr">{me.telegram.username?"@"+me.telegram.username:"ID "+me.telegram.id}</small></div>
      <button type="button" className="account-option mini-notify" onClick={alerts} disabled={busy} aria-pressed={notify}><AccountIcon name="bell"/><span>{t("اعلان قسمت‌های جدید فهرست من","New episode alerts","إشعارات الحلقات الجديدة")}</span><span className={"mini-toggle"+(notify?" on":"")} aria-hidden="true"/></button>
      {me.telegramLinkable&&<form className="mini-pair-form" onSubmit={link}>
        <label>{t("حساب سایت داری؟ کد اتصال را وارد کن","Have a website account? Enter its link code","لديك حساب في الموقع؟ أدخل رمز الربط")}</label>
        <input dir="ltr" value={linkCode} onChange={e=>setLinkCode(e.target.value)} placeholder="XXXX XXXX XXXX XXXX XXXX XXXX" autoComplete="off" maxLength={35} required/>
        <button className="mini-secondary" disabled={busy}>{t("اتصال حساب‌ها","Link accounts","ربط الحسابين")}</button>
      </form>}
    </>:<>
      <p>{t("حساب سایت را به تلگرام وصل کن تا فهرست و سابقهٔ تماشا مشترک بماند.","Link your website account to keep your watchlist and history in sync.","اربط حساب الموقع للاحتفاظ بالقائمة والسجل.")}</p>
      <button type="button" className="mini-secondary" onClick={makeCode} disabled={busy}>{t("دریافت کد اتصال","Get link code","الحصول على رمز الربط")}</button>
      {pairCode&&<div className="mini-code"><bdi dir="ltr">{pairCode.match(/.{1,4}/g)?.join(" ")}</bdi><button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(pairCode);toastStatus(t("کپی شد","Copied","تم النسخ"));}catch{window.prompt("Code",pairCode);}}}>{t("کپی","Copy","نسخ")}</button><small>{t("۱۰ دقیقه معتبر؛ در اپ تلگرام (صفحهٔ انتظار یا حساب کاربری) وارد کن. کد را با دیگران به اشتراک نگذار.","Expires in 10 minutes. Enter it in the Telegram app (waiting screen or account page); do not share it.","صالح لعشر دقائق. أدخله في شاشة انتظار تلغرام ولا تشاركه.")}</small></div>}
    </>}
    {url&&<a className="account-option" href={url} onClick={e=>{if(miniContext()&&currentTelegram()?.openTelegramLink){e.preventDefault();currentTelegram().openTelegramLink("https://t.me/"+config.username);}}}><TelegramIcon/><span>{t("ربات اوکیما","Okima bot","بوت أوكيما")}</span><AccountIcon name="chevron"/></a>}
    {miniContext()&&<>
      <button type="button" className="account-option" onClick={()=>{try{const tg=currentTelegram();if(tg?.isVersionAtLeast?.("8.0")&&tg.addToHomeScreen)tg.addToHomeScreen();else toastStatus(t("این قابلیت در نسخهٔ فعلی تلگرام در دسترس نیست.","Not supported in this Telegram version.","غير مدعوم في هذا الإصدار."));}catch{toastStatus(error);}}}><AccountIcon name="home"/><span>{t("افزودن به صفحهٔ اصلی گوشی","Add to home screen","إضافة إلى الشاشة الرئيسية")}</span><AccountIcon name="chevron"/></button>
      <button type="button" className="account-option" onClick={()=>{try{const tg=currentTelegram();if(tg?.isVersionAtLeast?.("8.0")&&tg.requestFullscreen){if(tg.isFullscreen)tg.exitFullscreen();else tg.requestFullscreen();}else toastStatus(t("حالت تمام‌صفحه در این نسخه موجود نیست.","Fullscreen unavailable in this version.","ملء الشاشة غير متاح في هذا الإصدار."));}catch{toastStatus(error);}}}><AccountIcon name="play"/><span>{t("نمای تمام‌صفحه اپ","App fullscreen","ملء شاشة التطبيق")}</span><AccountIcon name="chevron"/></button>
    </>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
function TelegramAdmin(){
  const [status,refresh]=useLive("admin/telegram");
  usePageReady(!!status);
  const [busy,setBusy]=state(false);
  const [note,setNote]=state("");
  if(!status||status.failure)return <Loading v={status}/>;
  const setup=async()=>{
    if(!confirm("این ربات را به اوکیما اختصاص می‌دهی؟ وب‌هوک فعلی ربات (در صورت وجود) جایگزین می‌شود."))return;
    setBusy(true);setNote("");
    try{const x=await telegramApi("admin/telegram/setup",{confirm:true});setNote(x.menu&&x.commands?"اتصال ربات، دکمهٔ منو و فرمان‌ها فعال شد.":"وب‌هوک وصل شد؛ تنظیم منو یا فرمان‌ها را دوباره بررسی کن.");refresh();}
    catch(e){setNote(telegramProblem(e));}
    finally{setBusy(false);}
  };
  const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);toast("کپی شد.");}catch{window.prompt("Copy",value);}};
  return <section className="admin-panel mini-admin">
    <div className="mini-account-heading"><TelegramIcon/><div><h2>Telegram Mini App</h2><small>اتصال ربات اختصاصی اوکیما</small></div></div>
    <div className="mini-admin-metrics"><div><strong>{status.enabled?"آماده":"تنظیم نشده"}</strong><small>توکن ربات</small></div><div><strong>{status.webhookActive?"متصل":status.webhookElsewhere?"ربات دیگر":"قطع"}</strong><small>وب‌هوک</small></div><div><strong>{status.accounts}</strong><small>حساب تلگرام</small></div><div><strong>{status.subscribed}</strong><small>اعلان فعال</small></div></div>
    <p>در Cloudflare در قسمت Secrets، مقادیر <bdi>TELEGRAM_BOT_TOKEN</bdi> و <bdi>TELEGRAM_WEBHOOK_SECRET</bdi> را قرار بده. Secret باید حداقل ۱۶ کاراکتر انگلیسی و عدد باشد.</p>
    <button className="primary" disabled={busy||!status.enabled||!status.secretConfigured} onClick={setup}>{busy?"در حال اتصال…":"راه‌اندازی / بروزرسانی ربات"}</button>
    <label>آدرس Main Mini App برای BotFather</label>
    <div className="mini-code"><bdi>{status.url}</bdi><button onClick={()=>void copy(status.url)}>کپی</button></div>
    {status.username&&<a className="mini-secondary" href={botLink(status.username)} target="_blank" rel="noreferrer">اجرای @{status.username}</a>}
    {status.webhookElsewhere&&<p className="mini-error">وب‌هوک فعلی ربات به آدرس دیگری وصل است؛ به‌روزرسانی آن را جایگزین می‌کند.</p>}
    {note&&<p role="status">{note}</p>}
    <div className="ok-admin-support"><h3>دریافت پیشنهادات در تلگرام</h3>
      <p>{status.feedbackConfigured?"شناسهٔ مقصد تنظیم شده است. برای بررسی اتصال، پیام آزمایشی بفرست.":"در ربات /myid را بزن و شناسه را به‌عنوان TELEGRAM_FEEDBACK_CHAT_ID در Secrets کلادفلر ذخیره کن."}</p>
      <button type="button" disabled={busy||!status.feedbackConfigured} onClick={async()=>{
        setBusy(true);setNote("");try{await telegramApi("admin/feedback-test",{confirm:true},undefined,15000);setNote("پیام آزمایشی به تلگرام مقصد ارسال شد.");}catch{setNote("ارسال آزمایشی موفق نبود؛ ربات را Start کن و شناسه و توکن را بررسی کن.");}finally{setBusy(false);}
      }}>ارسال پیام آزمایشی</button>
    </div>
    <button type="button" onClick={refresh}>بازخوانی وضعیت</button>
  </section>;
}

function FeedbackPanel(){
  const [category,setCategory]=state("suggestion"),[message,setMessage]=state(""),[contact,setContact]=state(""),[busy,setBusy]=state(false),[note,setNote]=state(""),[sent,setSent]=state(false);
  const choices=[
    ["suggestion",t("پیشنهاد","Suggestion","اقتراح")],["playback",t("گزارش مشکل پخش","Playback issue","مشكلة تشغيل")],
    ["request",t("درخواست انیمه","Anime request","طلب أنمي")],["contact",t("ارتباط با مدیر","Contact","تواصل مع الإدارة")],
  ];
  return <details className="ok-support" id="support" open={location.hash==="#support"||undefined}>
    <summary className="ok-support-heading"><span className="ok-support-icon"><TelegramIcon/></span><div><h2>{t("پیشنهادات و ارتباط با ما","Suggestions & support","الاقتراحات والتواصل")}</h2><p>{t("نظرت را مستقیم برای مدیریت اوکیما بفرست.","Send your feedback directly to Okima support.","أرسل ملاحظاتك مباشرة إلى إدارة أوكيما.")}</p></div></summary>
    {!me.feedbackEnabled?<p className="ok-support-note">{t("ارسال پیام در حال حاضر فعال نیست.","Messaging is not configured yet.","المراسلة غير مفعلة حاليًا.")}</p>:
      <form onSubmit={async e=>{
        e.preventDefault();if(busy||message.trim().length<5)return;
        setBusy(true);setSent(false);setNote("");
        try{
          await telegramApi("feedback",{category,message:message.trim(),contact:contact.trim()},undefined,15000);
          setMessage("");setContact("");setSent(true);setNote(t("پیامت با موفقیت برای مدیریت ارسال شد.","Your message was delivered.","تم إرسال رسالتك بنجاح."));
        }catch(err:any){
          const code=err?.message;
          setNote(code==="feedback_rate"?t("لطفاً یک دقیقه صبر کن.","Please wait a minute.","انتظر دقيقة من فضلك."):code==="feedback_disabled"?t("ارتباط با مدیر هنوز فعال نشده است.","Support is not configured.","الدعم غير مفعل."):t("ارسال تأیید نشد؛ متن محفوظ است. دوباره تلاش کن.","Delivery was not confirmed. Your message is kept; try again.","لم يتم تأكيد الإرسال. نصك محفوظ؛ حاول مرة أخرى."));
        }finally{setBusy(false);}
      }}>
        <label>{t("موضوع","Topic","الموضوع")}<select value={category} onChange={e=>setCategory(e.target.value)} disabled={busy}>{choices.map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
        <label>{t("متن پیام","Message","الرسالة")}<textarea rows={4} required minLength={5} maxLength={1600} value={message} disabled={busy} onChange={e=>setMessage(e.target.value)} placeholder={t("چیزی که می‌خواهی به ما بگویی…","Tell us what you think…","أخبرنا برأيك…")}/></label>
        <label>{t("راه ارتباطی برای دریافت پاسخ (اختیاری)","Reply contact (optional)","وسيلة الرد (اختياري)")}<input maxLength={120} disabled={busy} value={contact} onChange={e=>setContact(e.target.value)} placeholder="@username" dir="auto"/></label>
        <small>{t("متن پیام و راه ارتباطی اختیاری به تلگرام مدیریت منتقل می‌شود.","Your message and optional contact are sent to the owner's Telegram.","تُرسل الرسالة ووسيلة التواصل الاختيارية إلى تلغرام الإدارة.")}</small>
        <div className="ok-support-bottom"><button className="primary" disabled={busy||message.trim().length<5} type="submit"><TelegramIcon/>{busy?t("در حال ارسال…","Sending…","جارٍ الإرسال…"):t("ارسال پیام","Send message","إرسال الرسالة")}</button><small dir="ltr">{message.length}/1600</small></div>
        {note&&<p className={sent?"ok-support-success":"ok-support-error"} role="status">{note}</p>}
      </form>}
  </details>;
}
function SiteFooter(){
  return <footer className="ok-site-footer">
    <div className="ok-footer-brand"><span className="ok-footer-mark" aria-hidden="true"/> <strong dir="ltr">OKIMA</strong></div>
    <div><span dir="ltr">© {new Date().getFullYear()} OKIMA. All rights reserved.</span><small>{t("تمام حقوق طراحی و توسعه و محتوای اختصاصی این وب‌سایت محفوظ است.","All rights to the website design, development and original content are reserved.","جميع حقوق تصميم وتطوير الموقع ومحتواه الأصلي محفوظة.")}</small></div>
  </footer>;
}
function LoginNotice(){
  const reason=params.get("loginError");
  if(!reason)return null;
  return <p role="alert" className="login-notice">{reason==="blocked"?t("حساب مسدود است. با مدیر تماس بگیر.","Account blocked. Contact support.","الحساب محظور."):reason==="cancelled"?t("ورود لغو شد.","Sign-in cancelled.","تم إلغاء تسجيل الدخول."):t("ورود گوگل انجام نشد. دوباره تلاش کن.","Google sign-in failed. Try again.","تعذر تسجيل الدخول.")}</p>;
}
function App() {
  const [user] = useLoad("me");
  const [skipMini, setSkipMini] = state(false);
  effect(()=>{
    if(!user?.historyKey||user.pending)return;
    const flush=()=>{void flushPositions(user.historyKey);};
    flush();
    window.addEventListener("online",flush);
    return()=>window.removeEventListener("online",flush);
  },[user?.historyKey,user?.pending]);
  usePageReady(!!user?.failure);
  if (!user || user.failure) return <Loading v={user} kind="boot" />;
  if (user.pending || (!user.email && !user.guest)) {
    if(miniContext())return <MiniGate resume/>;
    return <Welcome pending={user.pending} />;
  }
  // An open site never shows the sign-in wall, so sign Mini App users in here;
  // without an account they could not link accounts or receive alerts.
  if (user.guest && !skipMini && miniContext() && !miniSignedOut())
    return <MiniGate resume onGuest={() => setSkipMini(true)} />;
  me = user.guest ? { ...user, profile: {} } : user;
  try{
    const local=JSON.parse(stored("okima:player:"+(me.historyKey||"guest"))||"{}");
    for(const k of ["speed","audio","quality","sub"])if(me.profile[k]==null&&typeof local?.[k]==="string")me.profile[k]=local[k];
  }catch{}
  const needsAccount =
    me.guest &&
    (["account", "history", "alerts", "party"].includes(page) ||
      (page === "browse" && params.has("saved")));
  if (page === "browse" && !needsAccount) return <Catalog />;
  return (
    <SiteLayout>
      {needsAccount ? (
        <SignInPrompt />
      ) : page === "account" ? (
        <Account />
      ) : page === "alerts" || page === "history" ? (
        <History alerts={page === "alerts"} />
      ) : page === "party" ? (
        <PartyPage
          id={id || ""}
          kit={{ api, t, lang, Watch, unpack, toast, go, usePageReady, Loading, Icon: PlayerIcon, telegramShare }}
        />
      ) : ["anime", "watch"].includes(page) ? (
        <Details />
      ) : (
        <Home />
      )}
    </SiteLayout>
  );
}
function AdminPage() {
  const [session] = useLoad("admin/session");
  const [expired,expire]=state(false);
  effect(()=>{
    const show=()=>expire(true);
    window.addEventListener("admin-expired",show);
    return()=>window.removeEventListener("admin-expired",show);
  },[]);
  usePageReady(!!session && (!!session.failure || !session.admin));
  const [message, set] = state(""),
    [busy, pending] = state(false);
  effect(() => {
    document.title = "Okima | مدیریت";
    document.documentElement.dir = "rtl";
    document.documentElement.lang = "fa";
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) reloadPage();
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);
  if (!session || session.failure) return <Loading v={session} kind="boot" />;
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
                replacePage(location.pathname + location.search);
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
          <Brand />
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
      {expired&&<aside role="alert" className="expired-admin">نشست مدیریت پایان یافت. <a href={location.href} target="_blank" rel="noopener">ورود دوباره در تب جدید</a> <button onClick={async()=>{if((await api("admin/session")).admin)expire(false);else toast("ابتدا وارد شو.");}}>پس از ورود، ادامه و تلاش مجدد</button></aside>}
      <header className="office">
        <a href="/admin">
          <Brand />
        </a>
        <a href="/">سایت</a>
        {session.role === "owner" ? (
          <button
            onClick={async () => {
              await api("owner/logout", {});
              replacePage("/admin");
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
        <AdminNavigation />
        <section className="admin-workspace">
          <Admin />
        </section>
      </main>
      <aside id="notice" role="status" />
    </>
  );
}
if (miniContext() && page!=="admin") {
  document.documentElement.classList.add("telegram-mini");
  void activateMini().catch(()=>{});
}
setPageLoaderLanguage(lang);
installPageLoader();
createRoot(document.querySelector("#root")!).render(
  <><LoginNotice/>{page === "admin" ? <AdminPage /> : page === "telegram" ? <MiniGate /> : <App />}<SiteFooter/></>,
);
if ("serviceWorker" in navigator && !miniContext()) navigator.serviceWorker.register("/sw.js");
