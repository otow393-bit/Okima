import { test } from "node:test";
import assert from "node:assert/strict";
import { local, seed } from "./local.mjs";
import { start, tick, scanStatus, enqueue, removeShow } from "../sync.mjs";

const folder = (id,name) => ({ id, name, mimeType:"application/vnd.google-apps.folder" });
const file = (id,name) => ({id,name,size:"1000",mimeType:"video/mp4"});
function mockDrive(l, page) {
  l.env.AUTO_IMPORT = "off";
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("/token")) return Response.json({access_token:"mock",expires_in:3600});
    const q = new URL(url).searchParams;
    const parent = q.get("q")?.match(/^'([^']+)'/)?.[1];
    const value = await page(parent,q.get("pageToken"),opts);
    return value instanceof Response ? value : Response.json(value);
  };
  return () => { globalThis.fetch = original; };
}
async function drain(l) {
  for(let i=0;i<50;i++) if (!(await tick(l.env,l.db,true))) return;
  throw Error("queue did not drain");
}

test("owner deletion really removes catalog and playback data; ordinary member cannot delete", async () => {
  const l=local();seed(l.sqlite);
  await l.req("favorite",{id:"s0",on:true},"101");
  await l.req("progress",{id:"m01",pos:10,duration:100},"101");
  const ticket = await l.req("ticket",{id:"m01"},"101");
  assert.equal(ticket.status,200);
  await l.db.run("INSERT INTO dirs VALUES('drive0','root01','s0','folder')");
  await l.db.run("INSERT INTO images VALUES('poster1','image/png',?)",new Uint8Array([1]));
  await l.db.run("INSERT INTO images VALUES('shared1','image/png',?)",new Uint8Array([1]));
  await l.db.run("UPDATE shows SET meta=json_set(meta,'$.cover','/api/image/poster1','$.banner','/api/image/shared1') WHERE id='s0'");
  await l.db.run("UPDATE shows SET meta=json_set(meta,'$.cover','/api/image/shared1') WHERE id='s1'");

  await l.db.run("INSERT INTO marks VALUES('s0',1,1,0,10,20)");
  await l.db.run("INSERT INTO media_config VALUES('m01','test')");
  await l.db.run("INSERT INTO probes VALUES('drive0','E01.m3u8','test','1080p')");
  await enqueue(l.db,"scan:drive0",{show:"s0",root:"root01",parent:"drive0",stamp:Date.now()});
  await enqueue(l.db,"meta:s0",{show:"s0"});
  assert.equal((await l.req("admin/delete-show",{id:"s0",confirm:true},"101")).status,403);
  assert.equal((await l.req("admin/delete-show",{id:"s0"})).status,400);
  // Old production database had no exclusion table; migration is automatic.
  l.sqlite.exec("DROP TABLE removed_sources");
  assert.equal((await l.req("admin/delete-show",{id:"s0",confirm:true})).status,200);
  assert.equal((await l.req("show?id=s0",undefined,"101")).status,404);
  assert.equal((await l.req("ticket",{id:"m01"},"101")).status,404);
  for (const [table,condition] of [
    ["shows","id='s0'"],["media","show='s0'"],["dirs","show='s0'"],
    ["fav","show='s0'"],["marks","show='s0'"],["history","media='m01'"],
    ["tickets","media='m01'"],["media_config","id='m01'"],["probes","parent='drive0'"],
    ["jobs","json_extract(data,'$.show')='s0'"],
  ]) assert.equal((await l.db.one(`SELECT count(*) n FROM ${table} WHERE ${condition}`)).n,0,table);
  assert.equal((await l.db.one("SELECT source FROM removed_sources")).source,"drive0");
  assert.ok(await l.db.one("SELECT id FROM shows WHERE id='s1'"));
  assert.equal(await l.db.one("SELECT id FROM images WHERE id='poster1'"),undefined);
  assert.ok(await l.db.one("SELECT id FROM images WHERE id='shared1'"));
});

test("removed folder and single video stay excluded after resync and a new title is indexed",async()=>{
  const l=local();
  const restore=mockDrive(l,(parent)=>({files:parent==="root01"?
    [folder("folderA","Series A"),file("movieA","Movie A.mp4"),folder("folderB","Series B")]:
    [file(parent+"ep1","E01.mp4")]}));
  try {
    await start(l.env,l.db);await drain(l);
    for(const source of ["folderA","movieA"]){
      const s=await l.db.one("SELECT id FROM shows WHERE source=?",source);
      assert.ok(s);
      await removeShow(l.db,s.id);
    }
    await start(l.env,l.db,true);await drain(l);
    assert.deepEqual((await l.db.all("SELECT source FROM shows ORDER BY source")).map(x=>x.source),["folderB"]);
    assert.equal((await l.db.one("SELECT count(*) n FROM media")).n,1);
  } finally {restore();}
});

test("deletion during an in-flight folder fetch cannot recreate orphan media", async()=>{
  const l=local();
  let release, entered;
  const started=new Promise(r=>entered=r), hold=new Promise(r=>release=r);
  const restore=mockDrive(l,async(parent)=>{
    if(parent==="root01")return {files:[folder("folderA","Series A")]};
    entered();await hold;return {files:[file("ep1","E01.mp4")]};
  });
  try{
    await start(l.env,l.db);await tick(l.env,l.db,true);
    const s=await l.db.one("SELECT id FROM shows WHERE source='folderA'");
    const operation=tick(l.env,l.db,true);
    await started;await removeShow(l.db,s.id);release();await operation;
    assert.equal((await l.db.one("SELECT count(*) n FROM media")).n,0);
    assert.equal((await l.db.one("SELECT count(*) n FROM shows")).n,0);
  }finally{release();restore();}
});

test("sync resumes exhausted jobs, dedupes parallel start and scans each page",async()=>{
  const l=local();let visited=[];
  const restore=mockDrive(l,(parent,token)=>{
    visited.push([parent,token]);
    if(parent==="root01") return token === "page2"
      ? {files:[file("movieB","Movie B.mp4")]}
      : {files:[file("movieA","Movie A.mp4")],nextPageToken:"page2"};
    return {files:[]};
  });
  try{
    await Promise.all([start(l.env,l.db,true),start(l.env,l.db,true)]);
    assert.equal((await scanStatus(l.env,l.db)).total,1);
    await l.db.run("UPDATE jobs SET tries=6,error='Drive 500',due=?,data=json_set(data,'$.token','expired')",Date.now()+600000);
    assert.equal((await scanStatus(l.env,l.db)).failed,1);
    const startResponse=await l.req("admin/sync",{});
    assert.equal(startResponse.status,200);
    assert.equal((await startResponse.json()).ready,1);
    const step=await l.req("admin/sync-step",{});
    assert.equal(step.status,200);
    assert.equal((await step.json()).pending,1);
    await drain(l);
    assert.deepEqual(visited,[["root01",null],["root01","page2"]]);
    assert.equal((await scanStatus(l.env,l.db)).total,0);
    assert.equal((await l.db.one("SELECT count(*) n FROM media")).n,2);
  }finally{restore();}
});

test("failed folder scan retains old media; successful retry deactivates missing files",async()=>{
  const l=local();let fail=false,empty=false;
  const restore=mockDrive(l,parent=>parent==="root01"?{files:[folder("folderA","Series A")]}:
    fail?new Response("",{status:503}):{files:empty?[]:[file("ep1","E01.mp4")]});
  try{
    await start(l.env,l.db);await drain(l);
    fail=true;empty=true;
    await new Promise(r=>setTimeout(r,5));
    await start(l.env,l.db);await drain(l);
    assert.equal((await l.db.one("SELECT active FROM media")).active,1);
    assert.match((await scanStatus(l.env,l.db)).lastError,/503/);
    assert.equal((await scanStatus(l.env,l.db)).ready,0);
    fail=false;
    const job=await l.db.one("SELECT id FROM jobs WHERE task='scan:folderA'");
    assert.equal((await l.req("admin/retry",{id:job.id})).status,200);
    assert.equal((await l.db.one("SELECT active FROM media")).active,0);
    assert.equal((await scanStatus(l.env,l.db)).total,0);
  }finally{restore();}
});

test("expired page token is recovered without deactivating content early",async()=>{
  const l=local();
  const restore=mockDrive(l,(_parent,token)=>token==="bad"?new Response("",{status:400}):
    {files:[file("movieA","Movie A.mp4")]});
  try{
    await start(l.env,l.db);
    await l.db.run("UPDATE jobs SET data=json_set(data,'$.token','bad')");
    await tick(l.env,l.db,true);
    assert.equal((await scanStatus(l.env,l.db)).pending,1);
    await drain(l);
    assert.equal((await l.db.one("SELECT count(*) n FROM media")).n,1);
  }finally{restore();}
});
