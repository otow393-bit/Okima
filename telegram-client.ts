import { assignPage, replacePage } from "./page-loader";
// The official Telegram SDK is loaded only for a Mini App launch, so ordinary
// browser visitors never need a connection to telegram.org.
type TWebApp = any;
const read = (key:string) => {try{return sessionStorage.getItem(key)||"";}catch{return "";}};
const save = (key:string,value:string) => {try{sessionStorage.setItem(key,value);}catch{}};
export function miniContext(){
  return location.pathname==="/telegram" || /(?:^|[&#])tgWebAppData=/.test(location.hash) ||
    !!read("okima-mini");
}
export function miniSignedOut(){return read("okima-mini-logout")==="1";}
export function markMiniSignedOut(){save("okima-mini-logout","1");}
export function clearMiniSignedOut(){save("okima-mini-logout","0");}
export function currentTelegram():TWebApp|undefined{return (window as any).Telegram?.WebApp;}
let loading:Promise<TWebApp>|undefined;
let chromeSet=false;
export function getTelegram():Promise<TWebApp>{
  if(currentTelegram())return Promise.resolve(currentTelegram());
  if(!loading)loading=new Promise((resolve,reject)=>{
    const script=document.createElement("script");script.src="https://telegram.org/js/telegram-web-app.js";script.async=true;
    const finish=(err?:Error)=>{window.clearTimeout(timer);script.onload=script.onerror=null;if(err){script.remove();reject(err);}else resolve(currentTelegram());};
    const timer=window.setTimeout(()=>finish(new Error("Telegram SDK timeout")),12000);
    script.onload=()=>currentTelegram()?finish():finish(new Error("Telegram SDK unavailable"));
    script.onerror=()=>finish(new Error("Telegram SDK download failed"));
    document.head.appendChild(script);
  }).catch(e=>{loading=undefined;throw e;});
  return loading;
}
export async function activateMini(){
  const tg=await getTelegram();
  if(!tg.initData && !read("okima-mini"))return tg;
  save("okima-mini","1");
  document.documentElement.classList.add("telegram-mini");
  const invoke=(method:string,...args:any[])=>{try{tg[method]?.(...args);}catch{}};

  const insets=()=>{
    const safe=tg.safeAreaInset||{},content=tg.contentSafeAreaInset||{};
    for(const side of ["top","bottom","left","right"]){
      const metric=(v:any)=>Number.isFinite(Number(v))?Math.max(0,Number(v)):0;
      const size=metric(safe[side])+metric(content[side]);
      document.documentElement.style.setProperty("--mini-"+side,Math.min(200,size)+"px");
    }
    const height=Number(tg.viewportStableHeight);
    if(Number.isFinite(height)&&height>0)document.documentElement.style.setProperty("--mini-height",height+"px");
  };
  insets();
  if(!chromeSet){
    chromeSet=true;
    invoke("ready");invoke("expand");invoke("setHeaderColor","#0d090e");invoke("setBackgroundColor","#0d090e");invoke("setBottomBarColor","#100b11");
    let frame=0;
    const update=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;insets();});};
    for(const event of ["safeAreaChanged","contentSafeAreaChanged","viewportChanged","fullscreenChanged"]){try{tg.onEvent(event,update);}catch{}}
    const path=location.pathname;
    try{
      if(path!=="/"&&path!=="/telegram"){
        tg.BackButton?.show();
        tg.BackButton?.onClick(()=>{
          if(document.fullscreenElement){void document.exitFullscreen();return;}
          if(document.querySelector(".stage.expanded")){
            document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));return;
          }
          if(path.startsWith("/watch/"))assignPage("/anime/"+path.split("/")[2]);
          else assignPage("/");
        });
      }else tg.BackButton?.hide();
    }catch{}
  }
  return tg;
}
export function miniStartPath(param="",query=location.search){
  // Deep links are navigation hints only; all catalog access remains authorized by the API.
  const allowed=(x:string)=>/^[a-zA-Z0-9-]{1,80}$/.test(x);
  const q=new URLSearchParams(query),show=q.get("show")||"";
  if(allowed(show))return "/anime/"+show;
  if(param.startsWith("show_")&&allowed(param.slice(5)))return "/anime/"+param.slice(5);
  // Watch-party invitations carry only the unguessable room identifier.
  if(/^party_[A-Za-z0-9_-]{22}$/.test(param))return "/party/"+param.slice(6);
  return "/";
}
export function rememberMiniPath(path:string){
  if(path==="/" || /^\/party\/[A-Za-z0-9_-]{22}$/.test(path) || /^\/anime\/[a-zA-Z0-9-]{1,80}$/.test(path) || /^\/watch\/[a-zA-Z0-9-]{1,80}\/[a-zA-Z0-9-]{1,80}$/.test(path))save("okima-mini-target",path);
}
export function takeMiniPath(){
  const path=read("okima-mini-target");
  save("okima-mini-target","");
  return /^\/(?:party\/[A-Za-z0-9_-]{22}|anime\/[a-zA-Z0-9-]{1,80}|watch\/[a-zA-Z0-9-]{1,80}\/[a-zA-Z0-9-]{1,80})$/.test(path)?path:"/";
}
export async function miniLogout(){
  markMiniSignedOut();
  const controller=new AbortController();
  const timer=window.setTimeout(()=>controller.abort(),8000);
  try{
    const r=await fetch("/api/logout",{method:"POST",redirect:"manual",signal:controller.signal});
    if(!r.ok && r.type!=="opaqueredirect" && (r.status<300||r.status>=400))throw new Error("logout failed");
    // Closing avoids immediately signing the user back in from the same launch.
    try{currentTelegram()?.close?.();}catch{}
  }catch{
    // No claim of server-side revocation when the request could not be completed.
    markMiniSignedOut();
  }finally{window.clearTimeout(timer);}
  replacePage("/telegram");
}
export function botLink(username:string,show?:string){
  if(!/^[A-Za-z0-9_]{3,32}$/.test(username||""))return "";
  return "https://t.me/"+username+"?startapp"+(show&&/^[a-zA-Z0-9-]{1,80}$/.test(show)?"=show_"+show:"");
}
