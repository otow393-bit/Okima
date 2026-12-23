// Member-only messages are delivered once, directly to the configured owner chat.
// Neither the recipient ID nor the bot token is returned to the browser.
import { botApi } from "./telegram.mjs";
const categories = {suggestion:"پیشنهاد", playback:"مشکل پخش", request:"درخواست انیمه", contact:"ارتباط با مدیر"};
const safe = (v,n) => String(v ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g," ").trim().slice(0,n);
const answer = (data,status=200) => Response.json(data,{status,headers:{"Cache-Control":"private,no-store"}});
export const feedbackConfigured = env =>
  typeof env.TELEGRAM_BOT_TOKEN==="string" && /^\d{3,20}:[A-Za-z0-9_-]{20,}$/.test(env.TELEGRAM_BOT_TOKEN) &&
  /^\d{1,16}$/.test(String(env.TELEGRAM_FEEDBACK_CHAT_ID||"")) &&
  Number(env.TELEGRAM_FEEDBACK_CHAT_ID)>0;
async function limit(db,scope,max){
  const key=Math.floor(Date.now()/60000)+":feedback:"+scope;
  return (await db.one("INSERT INTO limits VALUES(?,1) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n",key)).n>max;
}
export async function deliverFeedback(env,db,uid,input,test=false){
  if(!feedbackConfigured(env)) return answer({error:"feedback_disabled"},503);
  if(!uid) return answer({error:"not_signed_in"},401);
  if(!input || typeof input!=="object") return answer({error:"invalid_feedback"},400);
  let text="OKITA | پیام آزمایشی ارتباط با مدیر\nاگر این پیام را دریافت کردید، اتصال بازخورد آماده است.";
  if(!test){
    if(typeof input.category!=="string" || !Object.hasOwn(categories,input.category) || typeof input.message!=="string" ||
      input.message.trim().length<5 || input.message.length>1600 ||
      (input.contact!=null && (typeof input.contact!=="string"||input.contact.length>120)) ||
      (input.media!=null && (typeof input.media!=="string"||input.media.length>150)))
      return answer({error:"invalid_feedback"},400);
    const msg=safe(input.message,1600);
    if(msg.length<5)return answer({error:"invalid_feedback"},400);
    let details="";
    if(input.media){
      const item=await db.one("SELECT m.id,m.show,m.ep,m.season,s.name,json_extract(s.meta,'$.title') title FROM media m JOIN shows s ON s.id=m.show WHERE m.id=? AND m.active=1 AND m.kind='video' AND s.hidden=0",input.media);
      if(!item)return answer({error:"invalid_episode"},404);
      details="\nاثر: "+safe(item.title||item.name,180)+"\nفصل "+item.season+" · قسمت "+item.ep+
        "\n"+env.ORIGIN+"/watch/"+encodeURIComponent(item.show)+"/"+encodeURIComponent(item.id);
    }
    text="OKITA | "+categories[input.category]+details+"\n\n"+msg+
      (safe(input.contact,120)?"\n\nراه پاسخ (اختیاری): "+safe(input.contact,120):"");
  }
  // Reuse the existing minute buckets and scheduled cleanup. No history/email
  // or session secrets are included, and clients cannot override the recipient.
  if(await limit(db,test?"owner-test":uid,2) || (!test && await limit(db,"global",30)))
    return answer({error:"feedback_rate"},429);
  const result=await botApi(env,"sendMessage",{chat_id:String(env.TELEGRAM_FEEDBACK_CHAT_ID),text,link_preview_options:{is_disabled:true}});
  if(!result.ok)return answer({error:"feedback_delivery_failed"},502);
  return answer({ok:true});
}
