import {test} from "node:test";
import assert from "node:assert/strict";
import {local,seed} from "./local.mjs";
import {pendingPositions,queuePosition,sendPosition,flushPositions} from "../watch-save.mjs";
const setup=()=>{
  const l=local();seed(l.sqlite);
  l.env.TELEGRAM_BOT_TOKEN="123456789:abcdefghijklmnopqrstuvwxyz_ABCDEF";
  l.env.TELEGRAM_WEBHOOK_SECRET="okima_test_secret_long_enough";
  l.env.TELEGRAM_FEEDBACK_CHAT_ID="123456789";
  return l;
};
const message={category:"playback",message:"صدای قسمت قطع می‌شود",contact:"@test_user",media:"m01"};
test("member feedback sends episode context and optional contact only to configured private chat",async()=>{
  const l=setup(),calls=[],old=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{calls.push([String(url),JSON.parse(opts.body)]);return Response.json({ok:true,result:{message_id:1}})};
  try{
    const r=await l.req("feedback",{...message,chat_id:"999",uid:"other"},"101");
    assert.equal(r.status,200);
    assert.equal(calls.length,1);assert.match(calls[0][0],/\/sendMessage$/);
    assert.equal(calls[0][1].chat_id,"123456789");
    assert.match(calls[0][1].text,/صدا/);assert.match(calls[0][1].text,/\/watch\/s0\/m01/);
    assert.ok(!calls[0][1].text.includes("101@example.org"));assert.equal(calls[0][1].parse_mode,undefined);
    const me=await (await l.req("me",undefined,"101")).json();
    assert.equal(me.feedbackEnabled,true);assert.ok(!JSON.stringify(me).includes(l.env.TELEGRAM_BOT_TOKEN));
    assert.ok(!JSON.stringify(me).includes(l.env.TELEGRAM_FEEDBACK_CHAT_ID));
  }finally{globalThis.fetch=old}
});
test("feedback refuses unauthenticated, cross-origin, invalid or hidden episode messages",async()=>{
  const l=setup();let calls=0;const old=globalThis.fetch;
  globalThis.fetch=async()=>{calls++;throw Error("unexpected")};
  try{
    assert.equal((await l.req("feedback",message,"")).status,401);
    assert.equal((await l.req("feedback",message,"101",{Origin:"https://example.net"})).status,403);
    assert.equal((await l.req("feedback",{...message,message:"x"},"101")).status,400);
    assert.equal((await l.req("feedback",{...message,media:"missing"},"101")).status,404);
    l.sqlite.prepare("UPDATE shows SET hidden=1 WHERE id='s0'").run();
    assert.equal((await l.req("feedback",message,"101")).status,404);
    assert.equal(calls,0);
  }finally{globalThis.fetch=old}
});
test("feedback disabled, delivery failure, authorization and spam limits",async()=>{
  const l=setup(),old=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({ok:false,error_code:403},{status:403})};
  try{
    const chat=l.env.TELEGRAM_FEEDBACK_CHAT_ID;delete l.env.TELEGRAM_FEEDBACK_CHAT_ID;
    assert.equal((await l.req("feedback",message,"101")).status,503);
    l.env.TELEGRAM_FEEDBACK_CHAT_ID=chat;
    assert.equal((await l.req("feedback",message,"101")).status,502);
    assert.equal((await l.req("feedback",message,"101")).status,502);
    assert.equal((await l.req("feedback",message,"101")).status,429);
    assert.equal(calls,2);
    assert.equal((await l.req("admin/feedback-test",{confirm:true},"101")).status,403);
    assert.equal((await l.req("admin/feedback-test",{confirm:true},"100")).status,502);
  }finally{globalThis.fetch=old}
});
test("myid returns only the requesting private chat ID",async()=>{
  const l=setup(),old=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,opts)=>{calls.push(JSON.parse(opts.body));return Response.json({ok:true,result:{}})};
  try{
    const r=await l.req("telegram/webhook",{update_id:456,message:{chat:{id:555,type:"private"},from:{id:555},text:"/myid"}},"",{"X-Telegram-Bot-Api-Secret-Token":l.env.TELEGRAM_WEBHOOK_SECRET});
    assert.equal(r.status,200);assert.equal(calls.length,1);assert.equal(calls[0].chat_id,555);assert.match(calls[0].text,/555/);
  }finally{globalThis.fetch=old}
});
test("history pagination retains more than fifty episodes, filters completion and never exposes another member's rows",async()=>{
  const l=setup();const at=Date.now()-1000;
  const addMedia=l.sqlite.prepare("INSERT INTO media(id,show,kind,active,season,ep,name) VALUES(?,'s0','video',1,1,?,?)");
  const addHistory=l.sqlite.prepare("INSERT INTO history VALUES(?,?,?,?,?)");
  for(let i=0;i<61;i++){const id="extra"+i;addMedia.run(id,i+1,id+".mp4");addHistory.run("101",id,i%2?100:40,100,at+i);}
  addHistory.run("102","m01",55,100,at);
  const get=async route=>(await (await l.req(route,undefined,"101")).json());
  const first=await get("history?limit=50");const second=await get("history?limit=50&offset=50");
  assert.equal(first.length,50);assert.equal(second.length,11);
  assert.equal(new Set([...first,...second].map(x=>x.media)).size,61);
  assert.ok([...first,...second].every(x=>x.uid==="101"));
  assert.equal((await get("history?view=completed")).length,30);
  assert.equal((await get("history?view=progress")).length,31);
  const m=await (await l.req("me",undefined,"101")).json();const n=await (await l.req("me",undefined,"102")).json();
  assert.ok(m.historyKey!==n.historyKey);
});
test("older offline progress cannot overwrite newer progress; resume timestamp is returned",async()=>{
  const l=setup(),now=Date.now();
  assert.equal((await l.req("progress",{id:"m01",pos:70,duration:100,at:now-2000},"101")).status,200);
  assert.equal((await l.req("progress",{id:"m01",pos:10,duration:100,at:now-5000},"101")).status,200);
  const rows=await (await l.req("history",undefined,"101")).json();
  assert.equal(rows[0].pos,70);
  const show=await (await l.req("show?id=s0",undefined,"101")).json();
  const entry=show.entries.find(x=>x.id==="m01");
  assert.equal(entry.pos,70);assert.equal(entry.progressStamp,now-2000);
  assert.equal((await l.req("progress",{id:"m01",pos:-1,duration:100},"101")).status,400);
});
function memoryStorage(){const rows=new Map();return{getItem:k=>rows.get(k)||null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};}
test("account scoped outbox persists failed requests and clears on confirmation",async()=>{
  const store=memoryStorage(),row={id:"episode",pos:44,duration:100,at:Date.now()};
  assert.equal(await sendPosition("user1",row,async()=>new Response("",{status:503}),store),false);
  assert.equal(pendingPositions("user1",store).length,1);assert.equal(pendingPositions("user2",store).length,0);
  await flushPositions("user1",async()=>Response.json({ok:true}),store);
  assert.equal(pendingPositions("user1",store).length,0);
});
test("acknowledging an old upload does not discard the newer queued position",async()=>{
  const store=memoryStorage(),row={id:"episode",pos:44,duration:100,at:Date.now()};let finish;
  const p=sendPosition("user1",row,()=>new Promise(resolve=>finish=resolve),store);
  queuePosition("user1",{...row,pos:50,at:row.at+1},store);
  finish(Response.json({ok:true}));await p;
  assert.equal(pendingPositions("user1",store)[0].pos,50);
});
test("removed episode is discarded without blocking other queued positions",async()=>{
  const store=memoryStorage(),at=Date.now();
  queuePosition("user1",{id:"remaining",pos:40,duration:100,at},store);
  queuePosition("user1",{id:"removed",pos:30,duration:100,at:at+1},store);
  const ids=[];
  await flushPositions("user1",async(url,opts)=>{
    const {id}=JSON.parse(opts.body);ids.push(id);
    return id==="removed"?new Response("",{status:404}):Response.json({ok:true});
  },store);
  assert.deepEqual(ids,["removed","remaining"]);
  assert.equal(pendingPositions("user1",store).length,0);
});
