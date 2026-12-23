import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {local,seed} from "./local.mjs";
import {validateTelegramInitData,notifyTelegram,telegramMaintenance} from "../telegram.mjs";
const token="123456789:abcdefghijklmnopqrstuvwxyz_ABCDEF";
const user={id:1234567890,first_name:"آزمایشی",username:"test_user"};
const secret="okima_test_secret_long_enough";
function launch(u=user, overrides={}){
  const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),query_id:crypto.randomUUID(),user:JSON.stringify(u),...overrides});
  const data=[...p.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+"="+v).join("\n");
  const key=createHmac("sha256","WebAppData").update(token).digest();
  p.set("hash",createHmac("sha256",key).update(data).digest("hex"));
  return p.toString();
}
function fixture(){
  const l=local();seed(l.sqlite);
  l.env.TELEGRAM_BOT_TOKEN=token;l.env.TELEGRAM_WEBHOOK_SECRET=secret;l.env.MEMBERS_ONLY="on";
  return l;
}
function sessionCookie(r,name="__Host-okima"){
  const item=r.headers.getSetCookie().find(c=>c.startsWith(name+"="));
  assert.ok(item,"cookie missing "+name);
  return item.split(";")[0];
}
function req(l,route,b,cookie=""){return l.req(route,b,"",{Cookie:cookie});}
async function tgLogin(l,raw=launch()){
  const res=await req(l,"telegram/login",{initData:raw});assert.equal(res.status,200,await res.clone().text());
  return {raw,cookie:sessionCookie(res),partitioned:sessionCookie(res,"__Host-okima-tg"),data:await res.json()};
}

test("Telegram HMAC validates current launch only, rejects tampered users and duplicate fields",async()=>{
  const raw=launch(user,{start_param:"show_s0",signature:"test-ed25519-field"});
  let u=await validateTelegramInitData(raw,token);assert.equal(u.id,String(user.id));assert.equal(u.startParam,"show_s0");
  const p=new URLSearchParams(raw);p.set("user",JSON.stringify({...user,id:22}));
  assert.equal(await validateTelegramInitData(p.toString(),token),null);
  assert.equal(await validateTelegramInitData(raw+"&auth_date=123",token),null);
  assert.equal(await validateTelegramInitData(launch(user,{auth_date:String(Math.floor(Date.now()/1000)-601)}),token),null);
  assert.equal(await validateTelegramInitData(launch({...user,is_bot:true}),token),null);
  assert.equal(await validateTelegramInitData(raw,token+"x"),null);
});
test("new Mini App account stays pending; approval unlocks same session; all other access remains gated",async()=>{
  const l=fixture();
  // Existing database migration is automatic.
  for(const name of ["telegram_accounts","telegram_login_hashes","telegram_links","telegram_settings","telegram_updates","telegram_deliveries"])l.sqlite.exec("DROP TABLE "+name);
  const a=await tgLogin(l);
  assert.equal(a.data.pending,true);
  assert.equal((await (await req(l,"me",undefined,a.partitioned)).json()).pending,true);
  assert.equal((await req(l,"list",undefined,a.cookie)).status,403);
  assert.equal((await req(l,"ticket",{id:"m01"},a.cookie)).status,403);
  assert.equal((await req(l,"admin/list",undefined,a.cookie)).status,403);
  const id="telegram:"+user.id;
  assert.equal((await l.req("admin/user",{id,role:"member"})).status,200);
  const me=await (await req(l,"me",undefined,a.partitioned)).json();
  assert.equal(me.email,"@test_user");assert.equal(me.telegram.name,user.first_name);
  assert.equal((await req(l,"list",undefined,a.cookie)).status,200);
  const ticket=await req(l,"ticket",{id:"m01"},a.partitioned);assert.equal(ticket.status,200);
  assert.equal((await l.req("admin/user",{id,blocked:true})).status,200);
  assert.equal((await req(l,"list",undefined,a.cookie)).status,401);
  assert.equal((await req(l,"telegram/login",{initData:launch()})).status,403);
});
test("launch replay only works on the already authenticated account; forged login cannot create user",async()=>{
  const l=fixture();const a=await tgLogin(l);
  assert.equal((await req(l,"telegram/login",{initData:a.raw})).status,409);
  assert.equal((await req(l,"telegram/login",{initData:a.raw},a.cookie)).status,200);
  assert.equal((await req(l,"telegram/login",{initData:a.raw},"__Host-okima=100")).status,409);
  assert.equal((await req(l,"telegram/login",{initData:"not-signed"})).status,401);
  assert.equal((await l.req("telegram/login",{initData:launch()},"",{Origin:"https://evil.example"})).status,403);
  assert.equal((await l.db.one("SELECT count(*) n FROM telegram_accounts")).n,1);
});
test("pairing with approved Google member preserves library progress and cannot reuse code",async()=>{
  const l=fixture();
  await l.db.run("INSERT INTO roles VALUES('101','member')");
  await l.req("favorite",{id:"s0",on:true},"101");
  await l.req("progress",{id:"m01",pos:9,duration:20},"101");
  const codeRes=await l.req("telegram/pair-code",{},"101");assert.equal(codeRes.status,200);
  const code=(await codeRes.json()).code;assert.match(code,/^[A-F0-9]{24}$/);
  const a=await tgLogin(l);
  assert.equal((await req(l,"telegram/pair",{code:"123"},a.cookie)).status,400);
  const linked=await req(l,"telegram/pair",{code},a.cookie);assert.equal(linked.status,200,await linked.clone().text());
  const c=sessionCookie(linked);
  const me=await(await req(l,"me",undefined,c)).json();
  assert.equal(me.email,"101@example.org");assert.equal(me.telegram.linked,true);
  assert.equal((await(await req(l,"history",undefined,c)).json())[0].pos,9);
  assert.equal((await(await req(l,"list?saved=1",undefined,c)).json()).length,1);
  assert.equal((await l.db.one("SELECT count(*) n FROM members WHERE id LIKE 'telegram:%'")).n,0);
  const another=await tgLogin(l,launch({...user,id:user.id+1}));
  assert.equal((await req(l,"telegram/pair",{code},another.cookie)).status,400);
  const again=await tgLogin(l,launch());
  assert.equal(again.data.telegram.linked,true);
});
test("pairing cannot overwrite approved Telegram account or owner/editor",async()=>{
  const l=fixture();await l.db.run("INSERT INTO roles VALUES('101','member'),('102','editor')");
  assert.equal((await l.req("telegram/pair-code",{},"100")).status,403);
  assert.equal((await l.req("telegram/pair-code",{},"102")).status,403);
  const code=(await(await l.req("telegram/pair-code",{},"101")).json()).code;
  const a=await tgLogin(l);
  await l.req("admin/user",{id:"telegram:"+user.id,role:"member"});
  assert.equal((await req(l,"telegram/pair",{code},a.cookie)).status,409);
});
test("bot webhook rejects forged secret, handles private start once, disables alerts on stop",async()=>{
  const l=fixture(),calls=[],restore=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{calls.push([String(url).split("/").pop(),JSON.parse(opts.body)]);return Response.json({ok:true,result:{}});};
  try{
    const update={update_id:77,message:{chat:{type:"private",id:user.id},from:{id:user.id},text:"/start"}};
    assert.equal((await l.req("telegram/webhook",update,"",{Origin:"", "X-Telegram-Bot-Api-Secret-Token":"wrong"})).status,403);
    const headers={Origin:"","X-Telegram-Bot-Api-Secret-Token":secret};
    assert.equal((await l.req("telegram/webhook",update,"",headers)).status,200);
    assert.equal((await l.req("telegram/webhook",update,"",headers)).status,200);
    assert.equal(calls.length,1);assert.equal(calls[0][0],"sendMessage");
    assert.equal(calls[0][1].reply_markup.inline_keyboard[0][0].web_app.url,l.env.ORIGIN+"/telegram");
    const a=await tgLogin(l);await l.db.run("UPDATE telegram_accounts SET notify=1");
    assert.equal((await l.req("telegram/webhook",{...update,update_id:78,message:{...update.message,text:"/stop"}},"",headers)).status,200);
    assert.equal((await l.db.one("SELECT notify FROM telegram_accounts")).notify,0);
  }finally{globalThis.fetch=restore;}
});
test("owner-only setup creates webhook/menu/commands without exposing token",async()=>{
  const l=fixture();l.env.ORIGIN="https://okima.example";
  const calls=[],restore=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{const method=String(url).split("/").pop();calls.push([method,JSON.parse(opts.body)]);
    return Response.json({ok:true,result:method==="getMe"?{username:"OkimaTestBot"}:method==="getWebhookInfo"?{url:l.env.ORIGIN+"/api/telegram/webhook"}:true});};
  try{
    assert.equal((await l.req("admin/telegram/setup",{confirm:true},"101")).status,403);
    assert.equal((await l.req("admin/telegram/setup",{confirm:false})).status,400);
    const r=await l.req("admin/telegram/setup",{confirm:true});assert.equal(r.status,200);
    const result=await r.json();assert.equal(result.username,"OkimaTestBot");
    assert.deepEqual(calls.map(x=>x[0]),["getMe","setWebhook","setChatMenuButton","setMyCommands"]);
    assert.equal(calls[1][1].secret_token,secret);
    const status=await(await l.req("admin/telegram")).json();assert.equal(status.webhookActive,true);
    const config=await(await req(l,"telegram/config")).json();assert.equal(config.username,"OkimaTestBot");
    assert.doesNotMatch(JSON.stringify(config),new RegExp(token.split(":")[1]));
  }finally{globalThis.fetch=restore;}
});
test("notifications require opt-in and favorites, deduplicate variants and respect block/stop",async()=>{
  const l=fixture(),calls=[],restore=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{calls.push(JSON.parse(opts.body));return Response.json({ok:true,result:{}});};
  try{
    const a=await tgLogin(l);
    await l.req("admin/user",{id:"telegram:"+user.id,role:"member"});
    assert.equal((await req(l,"favorite",{id:"s0",on:true},a.cookie)).status,200);
    assert.equal((await req(l,"telegram/notifications",{on:true},a.cookie)).status,200);
    const time=Date.now()+1234;
    for(const id of ["new1","new2"])await l.db.run("INSERT INTO media(id,drive,show,name,season,ep,kind,added) VALUES(?,?, 's0','New.mp4',1,99,'video',?)",id,id,time);
    assert.equal(await notifyTelegram(l.env,l.db),1);
    assert.equal(await notifyTelegram(l.env,l.db),0);
    assert.equal(calls.length,2);
    assert.equal((await req(l,"telegram/notifications",{on:false},a.cookie)).status,200);
    await l.db.run("INSERT INTO media(id,drive,show,name,season,ep,kind,added) VALUES('new3','new3','s0','New.mp4',1,100,'video',?)",time);
    assert.equal(await notifyTelegram(l.env,l.db),0);
    await telegramMaintenance(l.env,l.db);
  }finally{globalThis.fetch=restore;}
});
