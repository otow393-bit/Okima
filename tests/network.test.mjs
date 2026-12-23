import {test} from "node:test";
import assert from "node:assert/strict";
import {requestJSON} from "../network.mjs";
const ok = () => Response.json({ok:true});
test("GET retries a transient server error exactly once", async()=>{
  let n=0;
  const r=await requestJSON("/api/me",{}, {retries:1,delay:1,fetcher:async()=>++n===1?new Response("unavailable",{status:503}):ok()});
  assert.equal(n,2);assert.equal(r.data.ok,true);
});
test("mutations are never automatically replayed",async()=>{
  let n=0;
  const r=await requestJSON("/api/telegram/login",{method:"POST"},{retries:1,delay:1,fetcher:async()=>{n++;return new Response("",{status:503});}});
  assert.equal(n,1);assert.equal(r.status,503);
});
test("offline returns immediately without network requests",async()=>{
  await assert.rejects(requestJSON("/api/me",{}, {online:()=>false,fetcher:async()=>assert.fail()}),e=>e.code==="offline");
});
const hang=(_,init)=>new Promise((resolve,reject)=>init.signal.addEventListener("abort",()=>reject(new DOMException("aborted","AbortError")),{once:true}));
test("hung requests expire with timeout",async()=>{
  await assert.rejects(requestJSON("/api/me",{},{timeout:12,fetcher:hang}), e=>e.code==="timeout");
});
test("route change cancels requests without retry",async()=>{
  const controller=new AbortController();let n=0;
  const p=requestJSON("/api/list",{},{signal:controller.signal,retries:1,fetcher:(...args)=>{n++;return hang(...args)}});
  controller.abort();
  await assert.rejects(p,e=>e.code==="cancelled");assert.equal(n,1);
});
test("GET does not retry authorization and rate-limit errors",async()=>{
  for(const status of [401,403,429]){
    let n=0;const r=await requestJSON("/api/me",{},{retries:1,fetcher:async()=>{n++;return Response.json({}, {status})}});
    assert.equal(r.status,status);assert.equal(n,1);
  }
});
test("JSON parse is bounded by the same timeout",async()=>{
  await assert.rejects(requestJSON("/api/me",{},{
    timeout:10,fetcher:async(_,init)=>({ok:true,status:200,json:()=>new Promise((resolve,reject)=>init.signal.addEventListener("abort",()=>reject(Error("abort")),{once:true}))})
  }),e=>e.code==="timeout");
});
test("authenticated API requests never use a stale cached response",async()=>{
  await requestJSON("/api/me",{},{fetcher:async(_,init)=>{assert.equal(init.cache,"no-store");return ok();}});
});
