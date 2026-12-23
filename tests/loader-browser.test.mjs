import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {serve} from "./local.mjs";

let app,browser;
before(async()=>{
  app=await serve();
  const c=(await import("@sparticuz/chromium")).default;
  browser=await chromium.launch({executablePath:await c.executablePath(),args:c.args.filter(a=>!a.includes("disable-web-security"))});
});
after(async()=>{await browser?.close();app?.close()});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const layer=p=>p.locator("#okima-loader");
const visible=p=>layer(p).waitFor({state:"visible"});
const hidden=p=>layer(p).waitFor({state:"hidden"});
const fixture=async(width=393,height=852,extra={})=>{
  const p=await browser.newPage({viewport:{width,height},...extra});
  p.setDefaultTimeout(10000);
  return p;
};

test("the real logo is visible before React loads and dismisses after primary content",async()=>{
  const p=await fixture();
  try{
    await p.route("**/assets/index-*.js",async r=>{await wait(900);await r.continue();});
    await p.goto(app.url+"/",{waitUntil:"commit"});
    await visible(p);
    assert.equal(await p.locator("#okima-loader .loader-fox").count(),1);
    await p.waitForFunction(()=>getComputedStyle(document.querySelector(".loader-fox")).animationName==="okima-heartbeat");
    await p.locator(".home-feature").waitFor();
    await hidden(p);
    assert.equal(await p.locator("#root").evaluate(e=>e.inert),false);
  }finally{await p.close();}
});
test("every internal document navigation shows the heartbeat before and during loading",async()=>{
  const p=await fixture();
  try{
    await p.goto(app.url+"/");await hidden(p);
    let release;
    const gate=new Promise(r=>{release=r;});
    await p.route("**/anime/s0",async r=>{await gate;await r.continue();});
    await p.route("**/api/show?*",async r=>{await wait(850);await r.continue();});
    // This is the actual internal link; preserve the browser's default navigation.
    await p.locator(".home-watch").evaluate(a=>a.click());
    await visible(p);
    assert.equal(await p.locator("#root").evaluate(e=>e.inert),true);
    release();
    await p.waitForURL("**/anime/s0");
    await visible(p);
    await p.locator(".show-page").waitFor();
    await hidden(p);
    assert.equal(await p.locator("#root").evaluate(e=>e.inert),false);
  }finally{await p.close();}
});
test("the same transition appears for a details-to-watch link",async()=>{
  const p=await fixture(1440,900);
  try{
    await p.goto(app.url+"/anime/s0");await hidden(p);
    await p.route("**/api/show?*",async r=>{await wait(800);await r.continue();});
    await p.locator('a[href="/watch/s0/m01"]').first().evaluate(a=>a.click());
    await p.waitForURL("**/watch/s0/m01");
    await visible(p);
    await p.locator("video").waitFor();
    await hidden(p);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),1440);
  }finally{await p.close();}
});
test("when primary data fails the retry UI is not trapped behind the overlay",async()=>{
  const p=await fixture(320,568);
  try{
    await p.route("**/api/list",async r=>{await wait(350);await r.fulfill({status:403,json:{}});});
    await p.goto(app.url+"/",{waitUntil:"commit"});
    await visible(p);
    await p.locator(".load-error").first().waitFor();
    await hidden(p);
    assert.equal(await p.locator("#root").evaluate(e=>e.inert),false);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
  }finally{await p.close();}
});
test("fragment jumps and catalog filtering do not mask the current page",async()=>{
  const p=await fixture();
  try{
    await p.goto(app.url+"/browse");await hidden(p);
    await p.evaluate(()=>{
      const a=document.createElement("a");a.href="#test";document.body.append(a);a.click();a.remove();
    });
    assert.equal(await layer(p).isVisible(),false);
    await p.locator("[name=q]").fill("Naruto");
    await p.waitForFunction(()=>document.querySelectorAll(".card").length===1);
    assert.equal(await layer(p).isVisible(),false);
  }finally{await p.close();}
});
test("reduced motion keeps logo visible without heartbeat animation",async()=>{
  const p=await fixture(393,852,{reducedMotion:"reduce"});
  try{
    await p.route("**/api/me",async r=>{await wait(900);await r.continue();});
    await p.goto(app.url+"/",{waitUntil:"domcontentloaded"});
    await visible(p);
    assert.equal(await p.locator(".loader-fox").evaluate(e=>getComputedStyle(e).animationName),"none");
    await hidden(p);
  }finally{await p.close();}
});
test("native Telegram pending screen replaces the loader; approval starts another transition",async()=>{
  const p=await fixture(393,852);
  try{
    let pending=true;
    await p.addInitScript(()=>{window.Telegram={WebApp:{initData:"fixture",ready(){},expand(){},onEvent(){}}}});
    await p.route("**/api/telegram/login",async r=>{await wait(600);await r.fulfill({json:{pending:true,telegram:{id:"123",name:"Test"}}});});
    await p.route("**/api/me",async r=>r.fulfill({json:pending?{pending:true,telegram:{id:"123",name:"Test"}}:{email:"@test",telegram:{id:"123",name:"Test"},profile:{},role:"member"}}));
    await p.route("**/api/list",async r=>{await wait(850);await r.continue();});
    await p.goto(app.url+"/telegram",{waitUntil:"commit"});await visible(p);
    await p.getByText("در انتظار تأیید مدیر",{exact:true}).waitFor();await hidden(p);
    pending=false;
    await p.getByRole("button",{name:"بررسی وضعیت تأیید"}).click();
    await p.waitForURL(app.url+"/");await visible(p);
    await p.locator(".home-feature").waitFor();await hidden(p);
  }finally{await p.close();}
});
