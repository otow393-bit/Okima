import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {serve} from "./local.mjs";

let app,browser;
before(async()=>{
  app=await serve();
  const c=(await import("@sparticuz/chromium")).default;
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||await c.executablePath(),args:c.args.filter(x=>!x.includes("disable-web-security"))});
});
after(async()=>{await browser?.close();app?.close()});
const user={id:"test-telegram-user",email:"@okimatest",telegram:{id:"987",name:"Test viewer",username:"okimatest"},profile:{},role:"member"};
async function fixture(width,height,pending=false){
  const context=await browser.newContext({viewport:{width,height},isMobile:width<=500,hasTouch:width<=900,deviceScaleFactor:1});
  const p=await context.newPage();p.setDefaultTimeout(10000);
  const errors=[];const changes={pending,logins:0,checks:0};p.on("pageerror",e=>errors.push(e.message));
  // SDK transport is simulated, not a real Telegram client. Auth signature has backend tests.
  await p.addInitScript(({height,width})=>{
    window.Telegram={WebApp:{
      initData:"signed-fixture",viewportStableHeight:height,
      safeAreaInset:{top:width<=500?18:0,bottom:width<=500?14:0},contentSafeAreaInset:{},
      ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){},setBottomBarColor(){},onEvent(){},
      BackButton:{show(){},hide(){},onClick(){}}
    }};
  },{height,width});
  await p.route("**/api/telegram/login",async route=>{
    changes.logins++;
    assert.equal(route.request().postDataJSON().initData,"signed-fixture");
    await new Promise(r=>setTimeout(r,200));
    await route.fulfill({json:{ok:true,telegram:user.telegram,pending:changes.pending,startParam:""}});
  });
  await p.route("**/api/me",route=>{
    changes.checks++;
    return route.fulfill({json:changes.pending?{pending:true,telegram:user.telegram}:user});
  });
  await p.route("**/api/telegram/config",route=>route.fulfill({json:{username:"OkimaTestBot"}}));
  return {p,context,changes,errors};
}
for(const [width,height] of [[320,568],[393,852],[768,1024],[1024,768],[1440,900],[844,390]]){
  test("Mini App handshake and catalog layout "+width+"×"+height,async()=>{
    const {p,context,changes,errors}=await fixture(width,height);
    try{
      await p.goto(app.url+"/telegram",{waitUntil:"domcontentloaded"});
      await p.waitForURL(app.url+"/");
      await p.locator(".home-feature").waitFor();
      await p.evaluate(()=>document.fonts.ready);
      assert.equal(changes.logins,1);
      assert(await p.locator("html").evaluate(el=>el.classList.contains("telegram-mini")));
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.equal(await p.locator(".home-feature").count(),1);
      assert.equal(await p.locator(".mini-gate").count(),0);
      assert.equal(await p.locator(".home-art img").count() ? await p.locator(".home-art img").getAttribute("loading"):"eager","eager");
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
}
test("approval updates without another login; pending screen stays within phone viewport",async()=>{
  const {p,context,changes,errors}=await fixture(393,852,true);
  try{
    await p.goto(app.url+"/telegram");
    await p.getByText("در انتظار تأیید مدیر",{exact:true}).waitFor();
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),393);
    changes.pending=false;
    await p.getByRole("button",{name:"بررسی وضعیت تأیید"}).click();
    await p.waitForURL(app.url+"/");
    await p.locator(".home-feature").waitFor();
    assert.equal(changes.logins,1);assert.deepEqual(errors,[]);
  }finally{await context.close()}
});
test("network failure shows a retry; manual retry clears previous error",async()=>{
  const {p,context,changes,errors}=await fixture(320,568);
  try{
    let first=true;
    await p.route("**/api/telegram/login",async route=>{
      if(first){first=false;return route.abort("internetdisconnected");}
      changes.logins++;
      return route.fulfill({json:{ok:true,telegram:user.telegram,pending:false,startParam:""}});
    });
    await p.goto(app.url+"/telegram");
    await p.locator(".mini-error").waitFor();
    await p.getByRole("button",{name:"تلاش دوباره"}).click();
    await p.waitForURL(app.url+"/");
    await p.locator(".home-feature").waitFor();
    assert.equal(changes.logins,1);assert.deepEqual(errors,[]);
  }finally{await context.close()}
});
test("SDK failure allows retry even when Telegram object is missing",async()=>{
  const context=await browser.newContext({viewport:{width:393,height:852}});
  const p=await context.newPage();
  try{
    let first=true;
    await p.route("https://telegram.org/js/telegram-web-app.js",route=>{
      if(first){first=false;return route.abort();}
      return route.fulfill({contentType:"application/javascript",body:'window.Telegram={WebApp:{initData:"signed-fixture",ready(){},expand(){},onEvent(){}}}'});
    });
    await p.route("**/api/telegram/login",route=>route.fulfill({json:{ok:true,telegram:user.telegram,pending:false,startParam:""}}));
    await p.route("**/api/me",route=>route.fulfill({json:user}));
    await p.goto(app.url+"/telegram");
    await p.locator(".mini-error").waitFor();
    await p.getByRole("button",{name:"تلاش دوباره"}).click();
    await p.waitForURL(app.url+"/");
    await p.locator(".home-feature").waitFor();
  }finally{await context.close()}
});
test("initial catalog skeleton appears while loading; posters are lazy and decoded async",async()=>{
  const {p,context}=await fixture(393,852);
  try{
    const rows=[...Array(12)].map((_,i)=>({id:"mock"+i,title:"Title "+i,cover:"/icon192.png",banner:"/icon512.png",featured:i===0?1:0}));
    await p.route("**/api/list**",async route=>{
      await new Promise(r=>setTimeout(r,900));await route.fulfill({json:rows});
    });
    await p.goto(app.url+"/");
    await p.locator(".sk-home").waitFor();
    await p.locator(".home-art img").waitFor();
    assert.equal(await p.locator(".home-art img").getAttribute("fetchpriority"),"high");
    await p.locator(".rail .card img").first().waitFor();
    assert.equal(await p.locator(".rail .card img").first().getAttribute("loading"),"lazy");
    assert.equal(await p.locator(".rail .card img").first().getAttribute("decoding"),"async");
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),393);
  }finally{await context.close()}
});
test("large archives render at most 48 episode rows and can jump to a later range",async()=>{
  const {p,context,errors}=await fixture(393,852);
  try{
    const entries=Array.from({length:291},(_,i)=>({id:"episode"+(i+1),name:"Episode "+(i+1)+".webm",season:1,ep:i+1,kind:"video",version:"720p",size:123}));
    await p.route("**/api/show**",route=>route.fulfill({json:{id:"big",title:"Long anime",name:"Long anime",cover:"/icon192.png",entries,marks:[]}}));
    await p.goto(app.url+"/anime/big");
    await p.locator(".ep-row").first().waitFor();
    assert.equal(await p.locator(".ep-row").count(),48);
    await p.getByRole("combobox",{name:"بازه قسمت‌ها"}).selectOption("6");
    assert.equal(await p.locator(".ep-row").count(),3);
    assert.match(await p.locator(".ep-row").last().innerText(),/291/);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});
test("interrupted catalog read restores itself after connectivity returns",async()=>{
  const {p,context,errors}=await fixture(393,852);
  try{
    // Navigate before simulating an offline connection; keep the local fixture transport available.
    await p.addInitScript(()=>Object.defineProperty(navigator,"onLine",{configurable:true,get:()=>!window.simulatedOffline}));
    await p.route("**/api/list**",async route=>{
      const url=new URL(route.request().url());
      if(!url.search){
        const wentOffline=await p.evaluate(()=>{if(!window.offlineTestStarted){window.offlineTestStarted=true;window.simulatedOffline=true;window.dispatchEvent(new Event("offline"));return true;}return false;});
        if(wentOffline)return route.abort("internetdisconnected");
      }
      return route.continue();
    });
    await p.goto(app.url+"/");
    await p.locator(".load-error").first().waitFor();
    await p.locator(".connection-banner").waitFor();
    await p.evaluate(()=>{window.simulatedOffline=false;window.dispatchEvent(new Event("online"));});
    await p.locator(".home-feature").waitFor();
    assert.equal(await p.locator(".connection-banner").count(),0);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});
test("restricted browser storage does not crash the website",async()=>{
  const {p,context,errors}=await fixture(393,852);
  try{
    await p.addInitScript(()=>{
      Object.defineProperty(window,"localStorage",{get(){throw new DOMException("Storage blocked","SecurityError")}});
      Object.defineProperty(window,"sessionStorage",{get(){throw new DOMException("Storage blocked","SecurityError")}});
    });
    await p.goto(app.url+"/telegram");
    await p.waitForURL(app.url+"/");
    await p.locator(".home-feature").waitFor();
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});
