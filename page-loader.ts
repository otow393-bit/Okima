// A single document-level overlay, independent of API requests and React remounts.
// Never delay navigation: ordinary links retain the browser's normal behavior.
type Phase = "startup" | "idle" | "outgoing";
let phase: Phase = "startup";
let timer = 0;
let fade = 0;
let installed = false;
const mask=()=>document.getElementById("okima-loader");
const root=()=>document.getElementById("root");
function interactive(value:boolean) {
  const element=root();
  if(element){
    element.inert=!value;
    if(value)element.removeAttribute("aria-busy");
    else element.setAttribute("aria-busy","true");
  }
}
function hide(){
  phase="idle";
  clearTimeout(timer);clearTimeout(fade);
  interactive(true);
  const layer=mask();
  if(!layer)return;
  layer.setAttribute("aria-hidden","true");
  layer.classList.add("loader-leaving");
  fade=window.setTimeout(()=>{if(phase==="idle")layer.hidden=true;},160);
}
function reveal(next:Phase){
  clearTimeout(timer);clearTimeout(fade);
  phase=next;
  const layer=mask();
  if(!layer)return;
  layer.hidden=false;layer.classList.remove("loader-leaving");
  layer.setAttribute("aria-hidden","false");
  interactive(false);
  // Failed/aborted navigation must never trap the existing page beneath the loader.
  // Startup's underlying skeleton/error remains available after the safety timeout.
  timer=window.setTimeout(hide,next==="outgoing"?12000:22000);
}
export function pageContentReady(){if(phase==="startup")hide();}
export function setPageLoaderLanguage(lang:string){
  const node=mask()?.querySelector<HTMLElement>(".loader-label");
  const retry=mask()?.querySelector<HTMLElement>(".loader-retry");
  if(node)node.textContent=lang==="en"?"Loading…":lang==="ar"?"جارٍ التحميل…":"در حال بارگذاری…";
  if(retry)retry.textContent=lang==="en"?"Reload ↻":lang==="ar"?"إعادة التحميل ↻":"تلاش دوباره ↻";
}
function appURL(value:string){
  try{
    const u=new URL(value,location.href);
    if(u.origin!==location.origin||!/^https?:$/.test(u.protocol))return null;
    if(!/^\/(?:$|(?:browse|account|history|alerts|telegram)\/?$|anime\/[^/]+\/?$|watch\/[^/]+\/[^/]+\/?$|admin(?:\/[^/]+)?\/?$)/.test(u.pathname))return null;
    // Hash jumps in the current document don't load another page.
    if(u.pathname===location.pathname&&u.search===location.search&&u.hash)return null;
    return u;
  }catch{return null;}
}
export function assignPage(value:string){
  if(appURL(value))reveal("outgoing");
  location.assign(value);
}
export function replacePage(value:string){
  if(appURL(value))reveal("outgoing");
  location.replace(value);
}
export function reloadPage(){reveal("outgoing");location.reload();}
export function installPageLoader(){
  if(installed)return;
  installed=true;
  reveal("startup");
  window.addEventListener("click",e=>{
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    const target=e.target instanceof Element?e.target.closest<HTMLAnchorElement>("a[href]"):null;
    if(!target||target.hasAttribute("download")||(target.target&&target.target.toLowerCase()!=="_self"))return;
    if(appURL(target.href))reveal("outgoing");
  });
  window.addEventListener("submit",e=>{
    if(e.defaultPrevented||!(e.target instanceof HTMLFormElement)||e.target.target&&e.target.target!=="_self")return;
    const url=new URL(e.target.action,location.href);
    // Native logout forms end in a navigation; unrelated API forms do not.
    if(url.origin===location.origin&&url.pathname==="/api/logout")reveal("outgoing");
  });
  window.addEventListener("pageshow",e=>{if(e.persisted)hide();});
}
