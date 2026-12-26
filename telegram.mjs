import {playable} from "./library-rules.mjs";
// Telegram Mini App: authenticated identities, optional pairing and Bot API.
const utf8 = s => new TextEncoder().encode(s);
const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2,"0")).join("");
const sha = async s => hex(await crypto.subtle.digest("SHA-256",utf8(s)));
const clock = () => Date.now();
const tokenReady = env => typeof env.TELEGRAM_BOT_TOKEN === "string" && /^\d{3,20}:[A-Za-z0-9_-]{20,}$/.test(env.TELEGRAM_BOT_TOKEN);
const webhookReady = env => typeof env.TELEGRAM_WEBHOOK_SECRET === "string" && /^[A-Za-z0-9_-]{16,256}$/.test(env.TELEGRAM_WEBHOOK_SECRET);
const clean = (s,n=96) => String(s || "").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,n);
const answer = (value,status=200,cookies=[]) => {
  const headers=new Headers({"Cache-Control":"private,no-store"});
  for(const cookie of cookies) headers.append("Set-Cookie",cookie);
  return Response.json(value,{status,headers});
};
const hmacKey = key => crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
export async function validateTelegramInitData(raw, botToken, at=clock()){
  if(typeof raw!=="string" || raw.length<16 || raw.length>16000 || !botToken) return null;
  try {
    const p=new URLSearchParams(raw), entries=[...p.entries()];
    if(new Set(entries.map(([k])=>k)).size!==entries.length || entries.some(([k])=>!/^\w+$/.test(k)))return null;
    const hash=p.get("hash"), date=p.get("auth_date");
    if(!/^[a-f0-9]{64}$/i.test(hash||"") || !/^\d{10,12}$/.test(date||""))return null;
    const age=at/1000-Number(date);
    if(age>600 || age< -60)return null;
    const input=entries.filter(([k])=>k!=="hash").sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+"="+v).join("\n");
    const secret=await crypto.subtle.sign("HMAC",await hmacKey(utf8("WebAppData")),utf8(botToken));
    const signature=Uint8Array.from(hash.match(/../g),x=>parseInt(x,16));
    if(!await crypto.subtle.verify("HMAC",await hmacKey(secret),signature,utf8(input)))return null;
    const u=JSON.parse(p.get("user")||"null");
    if(!u || !Number.isSafeInteger(u.id) || u.id<=0 || u.is_bot===true)return null;
    const username=/^[A-Za-z0-9_]{3,32}$/.test(u.username||"")?u.username:"";
    return {id:String(u.id),name:clean([u.first_name,u.last_name].filter(Boolean).join(" "))||username||"Telegram",username,
      hash:hash.toLowerCase(),authDate:Number(date),startParam:clean(p.get("start_param"),128)};
  } catch{return null;}
}

const schema=[
  "CREATE TABLE IF NOT EXISTS telegram_accounts(tg_id TEXT PRIMARY KEY, member TEXT NOT NULL UNIQUE, name TEXT NOT NULL, username TEXT NOT NULL DEFAULT '', notify INTEGER NOT NULL DEFAULT 0, notify_since INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS telegram_login_hashes(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS telegram_links(hash TEXT PRIMARY KEY, member TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS telegram_settings(k TEXT PRIMARY KEY,value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS telegram_updates(id TEXT PRIMARY KEY, stamp INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS telegram_deliveries(tg_id TEXT,show TEXT,season INTEGER,ep INTEGER,stamp INTEGER NOT NULL, PRIMARY KEY(tg_id,show,season,ep))",
];
const prepared=new WeakSet();
export async function ensureTelegram(db){const key=db.binding||db;if(!prepared.has(key)){await db.batch(schema.map(sql=>db.stmt(sql)));prepared.add(key);}}
// True when accounts need no owner approval (sign-in wall off, or approval disabled).
export async function siteOpen(env,db){
  if(env.MEMBERS_ONLY!=="on")return true;
  try{return (await db.one("SELECT value FROM app_settings WHERE k='require_login'"))?.value==="0";}catch{return false;}
}
const noToken = () => answer({error:"telegram_disabled"},503);
async function body(req, max=20000){
  if(!req.headers.get("content-type")?.startsWith("application/json") || Number(req.headers.get("content-length"))>max)return null;
  try{const s=await req.text();return s.length<=max?JSON.parse(s):null;}catch{return null;}
}
async function limited(db, scope, limit){
  const k=Math.floor(clock()/60000)+":tg:"+scope;
  return (await db.one("INSERT INTO limits VALUES(?,1) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n",k)).n>limit;
}
const sessionCookies = (value,age) => [
  "__Host-okima="+value+"; Path=/; Max-Age="+age+"; Secure; HttpOnly; SameSite=Lax",
  "__Host-okima-tg="+value+"; Path=/; Max-Age="+age+"; Secure; HttpOnly; SameSite=None; Partitioned"
];
export const clearTelegramCookie = () => sessionCookies("",0)[1];
async function newSession(req,db,member,previous){
  const raw=crypto.randomUUID()+crypto.randomUUID(),key=await sha(raw);
  const items=[
    db.stmt("INSERT INTO sessions(key,member,expires) SELECT ?,id,? FROM members WHERE id=? AND blocked=0",key,clock()+604800000,member),
    db.stmt("INSERT INTO devices SELECT ?,? WHERE EXISTS(SELECT 1 FROM sessions WHERE key=?)",key,clean(req.headers.get("User-Agent"),205)+" / Telegram",key),
  ];
  if(previous){
    const old=await sha(previous);
    items.push(db.stmt("DELETE FROM sessions WHERE key=?",old),db.stmt("DELETE FROM devices WHERE k=?",old),db.stmt("DELETE FROM tickets WHERE session=?",old));
  }
  const result=await db.batch(items);
  if(!result[0].meta.changes)return null;
  return sessionCookies(raw,604800);
}
export function publicAccount(row){
  return row?{id:row.tg_id,name:row.name,username:row.username,notifications:!!row.notify,linked:row.member!==("telegram:"+row.tg_id)}:null;
}
export async function getTelegramAccount(db,uid){return uid?await db.one("SELECT * FROM telegram_accounts WHERE member=?",uid):null;}
export async function telegramConfig(env,db){
  if(!tokenReady(env))return {enabled:false,username:"",url:env.ORIGIN+"/telegram"};
  await ensureTelegram(db);
  const username=(await db.one("SELECT value FROM telegram_settings WHERE k='username'"))?.value||"";
  return {enabled:true,username:/^[A-Za-z0-9_]{3,32}$/.test(username)?username:"",url:env.ORIGIN+"/telegram"};
}
export async function telegramLogin(req,env,db,sid){
  if(!tokenReady(env))return noToken();
  if(req.method!=="POST")return answer({},405);
  const b=await body(req);
  if(!b || typeof b.initData!=="string")return answer({error:"invalid_data"},400);
  if(await limited(db,"login:"+clean(req.headers.get("CF-Connecting-IP")||"local",80),30))return answer({error:"rate"},429);
  const u=await validateTelegramInitData(b.initData,env.TELEGRAM_BOT_TOKEN);
  if(!u)return answer({error:"invalid_or_expired"},401);
  await ensureTelegram(db);
  const provisional="telegram:"+u.id;
  const prior=await db.one("SELECT * FROM telegram_accounts WHERE tg_id=?",u.id);
  const current=sid?await db.one("SELECT member FROM sessions WHERE key=? AND expires>?",await sha(sid),clock()):null;
  // Reserve the short-lived signed launch before creating any account.
  const claim=await db.run("INSERT OR IGNORE INTO telegram_login_hashes VALUES(?,?)",u.hash,(u.authDate+660)*1000);
  if(!claim.meta.changes && (!prior || current?.member!==prior.member))return answer({error:"reopen"},409);
  if(!prior){
    // Re-check mapping inside each write. Existing linked accounts never get overwritten.
    await db.batch([
      db.stmt("INSERT OR IGNORE INTO members(id,email) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM telegram_accounts WHERE tg_id=?)",provisional,u.username?"@"+u.username:"Telegram "+u.id,u.id),
      db.stmt("INSERT OR IGNORE INTO telegram_accounts(tg_id,member,name,username) SELECT ?,id,?,? FROM members WHERE id=?",u.id,u.name,u.username,provisional),
      db.stmt("INSERT OR IGNORE INTO profile SELECT ?,? WHERE EXISTS(SELECT 1 FROM telegram_accounts WHERE tg_id=? AND member=?)",provisional,JSON.stringify({name:u.name}),u.id,provisional),
    ]);
  }
  const row=await db.one("SELECT a.*,m.blocked,r.role FROM telegram_accounts a JOIN members m ON m.id=a.member LEFT JOIN roles r ON r.id=m.id WHERE a.tg_id=?",u.id);
  if(!row || row.blocked)return answer({error:"blocked"},403);
  await db.batch([
    db.stmt("UPDATE telegram_accounts SET name=?,username=? WHERE tg_id=?",u.name,u.username,u.id),
    db.stmt("UPDATE members SET email=? WHERE id=? AND EXISTS(SELECT 1 FROM telegram_accounts WHERE tg_id=? AND member=?)",u.username?"@"+u.username:"Telegram "+u.id,provisional,u.id,provisional),
  ]);
  const result={ok:true,telegram:publicAccount({...row,name:u.name,username:u.username}),pending:env.MEMBERS_ONLY==="on"&&!row.role&&row.member!==env.ADMIN_SUB,startParam:u.startParam};
  if(current?.member===row.member && !claim.meta.changes)return answer(result);
  const cookies=await newSession(req,db,row.member,sid);
  return cookies?answer(result,200,cookies):answer({error:"blocked"},403);
}

export async function createPairCode(req,env,db,user){
  if(!tokenReady(env))return noToken();
  if(!user || user.id===env.ADMIN_SUB || user.id.startsWith("telegram:"))return answer({error:"pair_unavailable"},403);
  await ensureTelegram(db);
  // Linking is for ordinary Google members, not owner/editor accounts. An open
  // site has no approval step, so a member without a role is eligible there.
  const role=await db.one("SELECT role FROM roles WHERE id=?",user.id);
  const eligible=role?role.role==="member":await siteOpen(env,db);
  if(!eligible || await getTelegramAccount(db,user.id))return answer({error:"pair_unavailable"},403);
  const code=hex(crypto.getRandomValues(new Uint8Array(12))).toUpperCase(), expires=clock()+600000;
  await db.run("INSERT INTO telegram_links(hash,member,expires) VALUES(?,?,?) ON CONFLICT(member) DO UPDATE SET hash=excluded.hash,expires=excluded.expires",await sha(code),user.id,expires);
  return answer({code,expires});
}

export async function claimPairCode(req,env,db,user,sid){
  if(!tokenReady(env))return noToken();
  if(!user || !user.id.startsWith("telegram:"))return answer({error:"pair_unavailable"},403);
  if(await limited(db,"pair:"+user.id,8))return answer({error:"rate"},429);
  const b=await body(req,2000),code=String(b?.code||"").replace(/[\s-]/g,"").toUpperCase();
  if(!/^[A-F0-9]{24}$/.test(code))return answer({error:"invalid_code"},400);
  await ensureTelegram(db);
  const linkHash=await sha(code),account=await getTelegramAccount(db,user.id);
  const open=+(await siteOpen(env,db));
  const eligible="(r.role='member' OR (r.role IS NULL AND ?=1 AND m.id NOT LIKE 'telegram:%'))";
  const pairing=await db.one("SELECT l.member FROM telegram_links l JOIN members m ON m.id=l.member LEFT JOIN roles r ON r.id=m.id WHERE l.hash=? AND l.expires>? AND m.blocked=0 AND "+eligible+" AND NOT EXISTS(SELECT 1 FROM telegram_accounts WHERE member=l.member)",linkHash,clock(),open);
  if(!account || !pairing || pairing.member===env.ADMIN_SUB)return answer({error:"invalid_code"},400);
  const old=user.id,target=pairing.member,tg=account.tg_id;
  // Approved Telegram accounts are never overwritten. On an open site the new
  // Telegram account may already have favorites and history: they are merged.
  // All deletes are conditional on this mapping being changed in the same D1 transaction.
  const guard="EXISTS(SELECT 1 FROM telegram_accounts WHERE tg_id=? AND member=?)";
  const ops=[
    db.stmt("UPDATE telegram_accounts SET member=? WHERE tg_id=? AND member=? AND NOT EXISTS(SELECT 1 FROM roles WHERE id=?) AND (?=1 OR (NOT EXISTS(SELECT 1 FROM history WHERE uid=?) AND NOT EXISTS(SELECT 1 FROM fav WHERE uid=?))) AND EXISTS(SELECT 1 FROM members WHERE id=? AND blocked=0) AND EXISTS(SELECT 1 FROM telegram_links l JOIN members m ON m.id=l.member LEFT JOIN roles r ON r.id=m.id WHERE l.hash=? AND l.member=? AND l.expires>? AND m.blocked=0 AND "+eligible+" AND NOT EXISTS(SELECT 1 FROM telegram_accounts WHERE member=l.member))",target,tg,old,old,open,old,old,old,linkHash,target,clock(),open),
    db.stmt("CREATE TABLE IF NOT EXISTS seen(uid TEXT,media TEXT,best REAL,done INTEGER,PRIMARY KEY(uid,media))"),
    db.stmt("CREATE TABLE IF NOT EXISTS downloads(uid TEXT,media TEXT,n INTEGER,stamp INTEGER,PRIMARY KEY(uid,media))"),
    db.stmt("INSERT OR IGNORE INTO fav(uid,show,since) SELECT ?,show,since FROM fav WHERE uid=? AND "+guard,target,old,tg,target),
    db.stmt("INSERT INTO history(uid,media,pos,duration,stamp) SELECT ?,media,pos,duration,stamp FROM history WHERE uid=? AND "+guard+" ON CONFLICT(uid,media) DO UPDATE SET pos=excluded.pos,duration=excluded.duration,stamp=excluded.stamp WHERE excluded.stamp>history.stamp",target,old,tg,target),
    db.stmt("INSERT INTO seen SELECT ?,media,best,done FROM seen WHERE uid=? AND "+guard+" ON CONFLICT(uid,media) DO UPDATE SET best=max(best,excluded.best),done=max(done,excluded.done)",target,old,tg,target),
    db.stmt("INSERT INTO downloads SELECT ?,media,n,stamp FROM downloads WHERE uid=? AND "+guard+" ON CONFLICT(uid,media) DO UPDATE SET n=n+excluded.n,stamp=max(stamp,excluded.stamp)",target,old,tg,target),
    ...["fav","history","seen","downloads"].map(t=>db.stmt("DELETE FROM "+t+" WHERE uid=? AND "+guard,old,tg,target)),
    db.stmt("DELETE FROM tickets WHERE session IN (SELECT key FROM sessions WHERE member=?) AND "+guard,old,tg,target),
    db.stmt("DELETE FROM devices WHERE k IN (SELECT key FROM sessions WHERE member=?) AND "+guard,old,tg,target),
    db.stmt("DELETE FROM sessions WHERE member=? AND "+guard,old,tg,target),
    db.stmt("DELETE FROM profile WHERE id=? AND "+guard,old,tg,target),
    db.stmt("DELETE FROM images WHERE id IN (?,?) AND "+guard,"avatar:"+old,"profile-cover:"+old,tg,target),
    db.stmt("DELETE FROM members WHERE id=? AND "+guard,old,tg,target),
    db.stmt("DELETE FROM telegram_links WHERE hash=? AND "+guard,linkHash,tg,target),
  ];
  const result=await db.batch(ops);
  if(!result[0].meta.changes)return answer({error:"pair_unavailable"},409);
  const cookies=await newSession(req,db,target,sid);
  return cookies?answer({ok:true},200,cookies):answer({error:"reopen"},409);
}

export async function botApi(env,method,data={}){
  if(!tokenReady(env))return {ok:false,status:503};
  try{
    const r=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/"+method,{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),signal:AbortSignal.timeout(8000)
    });
    const res=await r.json().catch(()=>({}));
    return {ok:r.ok&&res.ok===true,result:res.result,status:Number(res.error_code)||r.status};
  }catch{return {ok:false,status:502};} // Do not log a URL containing the token.
}
const miniUrl=(env,show)=>env.ORIGIN+"/telegram"+(show?"?show="+encodeURIComponent(show):"");
function launchMarkup(env,show){return {inline_keyboard:[[{text:"اجرای اوکیما • Open Okima",web_app:{url:miniUrl(env,show)}}]]};}
export async function telegramAdminStatus(env,db){
  const cfg=await telegramConfig(env,db);
  const count=cfg.enabled?(await db.one("SELECT count(*) n,coalesce(sum(notify),0) alerts FROM telegram_accounts")):{n:0,alerts:0};
  const info=cfg.enabled?await botApi(env,"getWebhookInfo"):{ok:false};
  return {...cfg,secretConfigured:webhookReady(env),accounts:count.n,subscribed:count.alerts,
    webhookActive:info.ok&&info.result?.url===env.ORIGIN+"/api/telegram/webhook",
    webhookElsewhere:info.ok&&!!info.result?.url&&info.result.url!==env.ORIGIN+"/api/telegram/webhook",
    webhookReachable:!!info.ok,pendingUpdates:info.result?.pending_update_count||0};
}
export async function setupTelegram(env,db){
  if(!tokenReady(env)||!webhookReady(env))return answer({error:"missing_secrets"},503);
  if(!/^https:\/\/[^/]+$/.test(env.ORIGIN||""))return answer({error:"invalid_origin"},400);
  await ensureTelegram(db);
  const bot=await botApi(env,"getMe");
  if(!bot.ok||!/^[A-Za-z0-9_]{3,32}$/.test(bot.result?.username||""))return answer({error:"bot_unavailable"},502);
  await db.run("INSERT OR REPLACE INTO telegram_settings VALUES('username',?)",bot.result.username);
  const webhook=await botApi(env,"setWebhook",{url:env.ORIGIN+"/api/telegram/webhook",secret_token:env.TELEGRAM_WEBHOOK_SECRET,allowed_updates:["message","my_chat_member"]});
  if(!webhook.ok)return answer({error:"webhook_failed"},502);
  const menu=await botApi(env,"setChatMenuButton",{menu_button:{type:"web_app",text:"Okima",web_app:{url:miniUrl(env)}}});
  const commands=await botApi(env,"setMyCommands",{commands:[{command:"start",description:"اجرای اوکیما / Open Okima"},{command:"app",description:"باز کردن اپ"},{command:"help",description:"راهنما"},{command:"stop",description:"خاموش کردن اعلان‌ها"},{command:"myid",description:"نمایش شناسهٔ گفت‌وگوی شما"}]});
  return answer({ok:true,username:bot.result.username,webhook:true,menu:menu.ok,commands:commands.ok});
}

export async function telegramWebhook(req,env,db){
  if(!tokenReady(env)||!webhookReady(env)||req.method!=="POST")return answer({},404);
  const provided=req.headers.get("X-Telegram-Bot-Api-Secret-Token")||"";
  if(provided.length!==env.TELEGRAM_WEBHOOK_SECRET.length)return answer({},403);
  let mismatch=0;for(let i=0;i<provided.length;i++)mismatch|=provided.charCodeAt(i)^env.TELEGRAM_WEBHOOK_SECRET.charCodeAt(i);
  if(mismatch)return answer({},403);
  const b=await body(req,64000);
  if(!b||!Number.isSafeInteger(b.update_id))return answer({},400);
  await ensureTelegram(db);
  const claim=await db.run("INSERT OR IGNORE INTO telegram_updates VALUES(?,?)",String(b.update_id),clock());
  if(!claim.meta.changes)return answer({ok:true});
  const m=b.message, chat=m?.chat;
  if(b.my_chat_member?.chat?.type==="private" && ["kicked","left"].includes(b.my_chat_member.new_chat_member?.status)){
    await db.run("UPDATE telegram_accounts SET notify=0 WHERE tg_id=?",String(b.my_chat_member.chat.id));
  }
  if(chat?.type!=="private"||chat.id!==m.from?.id||!Number.isSafeInteger(chat.id)||chat.id<=0)return answer({ok:true});
  const command=String(m.text||"").trim().split(/\s/)[0].split("@")[0].toLowerCase();
  if(!["/start","/app","/help","/stop","/myid"].includes(command))return answer({ok:true});
  if(command==="/myid"){
    const sent=await botApi(env,"sendMessage",{chat_id:chat.id,text:"شناسهٔ گفت‌وگوی تلگرام شما: "+chat.id});
    if(!sent.ok && sent.status!==403){await db.run("DELETE FROM telegram_updates WHERE id=?",String(b.update_id));return answer({error:"bot_busy"},503);}
    return answer({ok:true});
  }
  if(command==="/stop")await db.run("UPDATE telegram_accounts SET notify=0 WHERE tg_id=?",String(chat.id));
  const msg=command==="/stop"?"اعلان‌های اوکیما خاموش شدند. برای فعال‌سازی دوباره به حساب کاربری اپ مراجعه کن.":command==="/help"?"اوکیما | برای تماشای آثار دارای دسترسی، اپ را باز کن. عضویت جدید نیازمند تأیید مدیر است. اعلان‌های فهرست من از حساب کاربری قابل تنظیم‌اند.":"به اوکیما خوش اومدی! 🍿\nآرشیو، ادامهٔ تماشا و فهرست شخصی با یک حساب کاربری. برای ورود اپ را باز کن.";
  const sent=await botApi(env,"sendMessage",{chat_id:chat.id,text:msg,reply_markup:launchMarkup(env)});
  if(!sent.ok && sent.status!==403){
    await db.run("DELETE FROM telegram_updates WHERE id=?",String(b.update_id));
    return answer({error:"bot_busy"},503);
  }
  return answer({ok:true});
}

export async function toggleTelegramNotifications(req,env,db,user){
  if(!tokenReady(env))return noToken();
  if(!user)return answer({},401);
  const b=await body(req,2000);
  if(typeof b?.on!=="boolean")return answer({},400);
  await ensureTelegram(db);
  const row=await getTelegramAccount(db,user.id);
  if(!row)return answer({error:"link_required"},409);
  if(b.on===!!row.notify)return answer({ok:true,on:b.on});
  if(!b.on){await db.run("UPDATE telegram_accounts SET notify=0 WHERE tg_id=?",row.tg_id);return answer({ok:true,on:false});}
  if(await limited(db,"notify:"+row.tg_id,4))return answer({error:"rate"},429);
  // Explicit opt-in; confirm that Telegram actually permits the bot to message.
  const sent=await botApi(env,"sendMessage",{chat_id:row.tg_id,text:"اعلان‌های قسمت‌های جدید فهرست من فعال شد. برای توقف /stop را بزن.",reply_markup:launchMarkup(env)});
  if(!sent.ok)return answer({error:"open_bot_first"},409);
  await db.run("UPDATE telegram_accounts SET notify=1,notify_since=? WHERE tg_id=? AND member=?",clock(),row.tg_id,user.id);
  return answer({ok:true,on:true});
}

// A bounded notification pass uses the existing Cron, not a second service.
// Only favorites followed before the new episode and explicitly subscribed users.
export async function notifyTelegram(env,db){
  if(!tokenReady(env))return 0;
  await ensureTelegram(db);
  const at=clock();
  // On an open site members have no approval role but still get their alerts.
  const open=+(await siteOpen(env,db)), admin=env.ADMIN_SUB||"";
  // Old versions discarded receipts after 30 days. Freeze the migration
  // boundary once, so existing users are not flooded with historical releases.
  await db.run("INSERT OR IGNORE INTO telegram_settings(k,value) VALUES('delivery_floor',?)",String(at-30*86400000));
  const rows=await db.all(`SELECT a.tg_id,s.id show,s.name,json_extract(s.meta,'$.title') title,m.season,m.ep,min(m.added) added
    FROM telegram_accounts a JOIN members u ON u.id=a.member LEFT JOIN roles r ON r.id=u.id
    JOIN fav f ON f.uid=u.id JOIN shows s ON s.id=f.show JOIN media m ON m.show=s.id
    WHERE (r.id IS NOT NULL OR ?=1 OR u.id=?) AND a.notify=1 AND u.blocked=0 AND s.hidden=0 AND ${playable(env)}
      AND NOT EXISTS(SELECT 1 FROM telegram_deliveries d WHERE d.tg_id=a.tg_id AND d.show=s.id AND d.season=m.season AND d.ep=m.ep AND (d.stamp>=0 OR -d.stamp>?))
    GROUP BY a.tg_id,s.id,m.season,m.ep
    HAVING min(m.added)>max(f.since,a.notify_since,CAST((SELECT value FROM telegram_settings WHERE k='delivery_floor') AS INTEGER))
    ORDER BY added,a.tg_id LIMIT 3`,open,admin,at);
  let count=0;
  for(const row of rows){
    const claim=await db.run("INSERT OR IGNORE INTO telegram_deliveries SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM telegram_accounts a JOIN members u ON u.id=a.member LEFT JOIN roles r ON r.id=u.id JOIN fav f ON f.uid=u.id JOIN shows s ON s.id=f.show WHERE (r.id IS NOT NULL OR ?=1 OR u.id=?) AND a.tg_id=? AND a.notify=1 AND u.blocked=0 AND s.id=? AND s.hidden=0) ON CONFLICT(tg_id,show,season,ep) DO UPDATE SET stamp=excluded.stamp WHERE stamp<0 AND -stamp<=?",row.tg_id,row.show,row.season,row.ep,-(at+120000),open,admin,row.tg_id,row.show,at);
    if(!claim.meta.changes)continue;
    const send=await botApi(env,"sendMessage",{chat_id:row.tg_id,text:"قسمت جدید در اوکیما 🔴\n"+clean(row.title||row.name,150)+"\nفصل "+row.season+" · قسمت "+row.ep,reply_markup:launchMarkup(env,row.show)});
    if(send.ok){
      await db.run("UPDATE telegram_deliveries SET stamp=? WHERE tg_id=? AND show=? AND season=? AND ep=?",clock(),row.tg_id,row.show,row.season,row.ep);
      count++;
    } else if(send.status===403)await db.run("UPDATE telegram_accounts SET notify=0 WHERE tg_id=?",row.tg_id);
    // Failed and interrupted sends are reclaimable once their lease expires.
    else if(send.status===429) break;
  }
  return count;
}

export async function telegramMaintenance(env,db){
  if(!tokenReady(env))return;
  await ensureTelegram(db);
  const at=clock();
  await db.batch([
    db.stmt("DELETE FROM telegram_login_hashes WHERE expires<?",at),
    db.stmt("DELETE FROM telegram_links WHERE expires<?",at),
    db.stmt("DELETE FROM telegram_updates WHERE stamp<?",at-7*86400000),
    db.stmt("DELETE FROM telegram_deliveries WHERE NOT EXISTS(SELECT 1 FROM telegram_accounts a JOIN fav f ON f.uid=a.member WHERE a.tg_id=telegram_deliveries.tg_id AND f.show=telegram_deliveries.show) OR NOT EXISTS(SELECT 1 FROM shows WHERE id=telegram_deliveries.show)"),
  ]);
}
export async function deleteTelegramAccount(db,uid){
  await ensureTelegram(db);
  await db.batch([
    db.stmt("DELETE FROM telegram_deliveries WHERE tg_id IN (SELECT tg_id FROM telegram_accounts WHERE member=?)",uid),
    db.stmt("DELETE FROM telegram_accounts WHERE member=?",uid),
    db.stmt("DELETE FROM telegram_links WHERE member=?",uid),
  ]);
}
