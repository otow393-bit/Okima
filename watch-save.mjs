// Small account-scoped outbox for unacknowledged positions. The D1 history is
// authoritative. A confirmed write removes only the exact queued snapshot.
const TTL=7*86400000, MAX=24;
// Positions are stamped with server time. The device clock can be hours off, and
// the server then rejects the save or treats it as older than the stored one.
let clock;
export function serverNow(){
  return clock?Math.round(clock.at+performance.now()-clock.mark):Date.now();
}
export function syncClock(response){
  const server=Date.parse(response?.headers?.get("Date")||"");
  if(!Number.isFinite(server)||(clock&&Math.abs(serverNow()-server)<5000))return;
  const device=Date.now();
  // The header has one-second precision; an accurate device clock is kept as is.
  clock={at:Math.abs(device-server)<5000?device:server,mark:performance.now()};
}
export async function clockedFetch(url,init){
  const response=await fetch(url,init);
  syncClock(response);
  return response;
}
const getStorage=()=>{try{return globalThis.localStorage;}catch{return undefined;}};
const storageKey=account=>"okima:watch-outbox:"+account;
export function pendingPositions(account,storage=getStorage(),now=serverNow()){
  if(!account)return [];
  try{
    const rows=JSON.parse(storage.getItem(storageKey(account))||"[]");
    if(!Array.isArray(rows))return [];
    return rows.filter(r=>r&&typeof r.id==="string"&&Number.isFinite(r.pos)&&Number.isFinite(r.duration)&&
      r.duration>0&&r.pos>0&&r.pos<=r.duration+1&&Number.isFinite(r.at)&&r.at>=now-TTL&&r.at<=now+300000).slice(0,MAX);
  }catch{return [];}
}
function write(account,rows,storage){
  if(!account)return;
  try{if(rows.length)storage.setItem(storageKey(account),JSON.stringify(rows));else storage.removeItem(storageKey(account));}catch{}
}
export function clearPositions(account,storage=getStorage()){write(account,[],storage);}
function discardPosition(account,row,storage){
  write(account,pendingPositions(account,storage).filter(x=>!(x.id===row.id&&x.at===row.at&&x.pos===row.pos&&x.duration===row.duration)),storage);
}
export function queuePosition(account,row,storage=getStorage()){
  const rows=pendingPositions(account,storage);
  const prior=rows.find(r=>r.id===row.id);
  if(prior&&prior.at>row.at)return;
  write(account,[row,...rows.filter(r=>r.id!==row.id)].slice(0,MAX),storage);
}
export async function sendPosition(account,row,fetcher=globalThis.fetch,storage=getStorage()){
  queuePosition(account,row,storage);
  if(globalThis.navigator?.onLine===false)return false;
  try{
    const r=await fetcher("/api/progress",{method:"POST",keepalive:true,headers:{"Content-Type":"application/json"},body:JSON.stringify(row)});
    syncClock(r);
    if(!r.ok){
      // The episode may have been removed or the snapshot expired.
      if(r.status===400||r.status===404)discardPosition(account,row,storage);
      return false;
    }
    discardPosition(account,row,storage);
    return true;
  }catch{return false;}
}
const flushing=new Map();
export function flushPositions(account,fetcher=globalThis.fetch,storage=getStorage()){
  if(!account)return Promise.resolve();
  if(flushing.has(account))return flushing.get(account);
  const operation=(async()=>{
    for(const row of pendingPositions(account,storage)){
      // Never replay an older local snapshot if a newer one has been staged.
      if(!pendingPositions(account,storage).some(x=>x.id===row.id&&x.at===row.at))continue;
      if(!await sendPosition(account,row,fetcher,storage)&&pendingPositions(account,storage).some(x=>x.id===row.id&&x.at===row.at))break;
    }
  })().finally(()=>flushing.delete(account));
  flushing.set(account,operation);
  return operation;
}
