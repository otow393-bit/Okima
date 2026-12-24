import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import worker from "../worker.mjs";
import {local,seed} from "./local.mjs";
const image=readFileSync(new URL("./fixtures/profile-cover.jpg",import.meta.url));
const raw=(l,bytes,uid="101",headers={})=>worker.fetch(new Request(l.env.ORIGIN+"/api/profile-cover",{
  method:"POST",headers:{Origin:l.env.ORIGIN,Cookie:"__Host-okima="+uid,"Content-Type":"image/jpeg",...headers},body:bytes,
}),l.env);
test("profile cover is persisted privately per account and cannot use the shared artwork endpoint",async()=>{
  const l=local();seed(l.sqlite);
  await l.req("account",{name:"member name",avatar:"A",speed:"1.25"},"101");
  assert.equal((await raw(l,image)).status,200);
  const own=await l.req("profile-cover",undefined,"101");
  assert.equal(own.status,200);assert.equal(own.headers.get("content-type"),"image/jpeg");
  assert.equal(own.headers.get("cache-control"),"private,no-store");
  assert.deepEqual(Buffer.from(await own.arrayBuffer()),image);
  assert.equal((await l.req("profile-cover",undefined,"102")).status,404);
  assert.equal((await l.req("profile-cover",undefined,"")).status,401);
  assert.equal((await l.req("image/profile-cover:101",undefined,"102")).status,404);
  assert.equal((await l.req("image/profile-cover%3A101",undefined,"102")).status,404);
  const {profile}=await (await l.req("me",undefined,"101")).json();
  assert.equal(profile.name,"member name");assert.equal(profile.avatar,"A");assert.equal(profile.speed,"1.25");
  assert.equal(profile.cover,"/api/profile-cover");
  await l.req("account",{name:"new name"},"101");
  assert.equal((await (await l.req("me",undefined,"101")).json()).profile.cover,"/api/profile-cover");
  assert.equal((await l.req("account",{cover:"https://bad.example/x"},"101")).status,400);
});
test("cover replacement uses one stored image; reset preserves avatar and settings",async()=>{
  const l=local();seed(l.sqlite);
  await l.req("account",{name:"test",avatar:"Z"},"101");
  assert.equal((await raw(l,image)).status,200);
  assert.equal((await raw(l,image)).status,200);
  await raw(l,image,"102");
  assert.equal((await l.db.one("SELECT count(*) n FROM images WHERE id='profile-cover:101'")).n,1);
  assert.equal((await l.req("profile-cover",{remove:true},"101")).status,200);
  const {profile}=await (await l.req("me",undefined,"101")).json();
  assert.equal(profile.cover,undefined);assert.equal(profile.avatar,"Z");assert.equal(profile.name,"test");
  assert.equal((await l.req("profile-cover",undefined,"101")).status,404);
  assert.equal((await l.req("profile-cover",undefined,"102")).status,200);
});
test("cover rejects unauthenticated, unapproved, cross-site, oversized, malformed and wrong-size uploads",async()=>{
  const l=local();
  assert.equal((await raw(l,image,"")).status,401);
  l.env.MEMBERS_ONLY="on";
  assert.equal((await raw(l,image,"101")).status,403);
  l.env.MEMBERS_ONLY="off";
  assert.equal((await raw(l,image,"101",{Origin:"https://other.invalid"})).status,403);
  assert.equal((await raw(l,image,"101",{"Content-Type":"image/svg+xml"})).status,400);
  assert.equal((await raw(l,new Uint8Array(500001))).status,413);
  assert.equal((await raw(l,new Uint8Array([255,216,255,217]))).status,400);
  const wrong=Buffer.from(image);const marker=wrong.indexOf(Buffer.from([0xff,0xc0]));
  assert.ok(marker>=0);wrong[marker+7]=0;wrong[marker+8]=1;
  assert.equal((await raw(l,wrong)).status,400);
  assert.equal((await l.req("profile-cover",{remove:false},"101")).status,400);
  assert.equal((await l.req("profile-cover",undefined,"101")).status,404);
});
test("deleting an account removes its cover without touching another account's image",async()=>{
  const l=local();seed(l.sqlite);
  await raw(l,image,"101");await raw(l,image,"102");
  await l.req("account",{action:"remove"},"101");
  assert.equal(await l.db.one("SELECT id FROM images WHERE id='profile-cover:101'"),undefined);
  assert.ok(await l.db.one("SELECT id FROM images WHERE id='profile-cover:102'"));
});
test("homepage no longer renders a resume rail or requests resume data; profile retains history",()=>{
  const main=readFileSync(new URL("../main.tsx",import.meta.url),"utf8");
  assert.ok(!main.includes("HomeResume"));assert.ok(!main.includes("history?view=progress&limit=12"));
  assert.match(main,/<UserStats\/>/);assert.match(main,/<ViewingHistory\/>/);
  assert.match(main,/api\/stats|useLoad\("stats"\)/);
});
test("avatar and cover uploads can be edited independently",async()=>{
  const l=local();seed(l.sqlite);
  const avatarUpload=()=>worker.fetch(new Request(l.env.ORIGIN+"/api/avatar",{
    method:"POST",headers:{Origin:l.env.ORIGIN,Cookie:"__Host-okima=101","Content-Type":"image/jpeg"},body:image
  }),l.env);
  await raw(l,image);
  assert.equal((await avatarUpload()).status,200);
  let profile=(await (await l.req("me",undefined,"101")).json()).profile;
  assert.equal(profile.avatar,"/api/avatar");assert.equal(profile.cover,"/api/profile-cover");
  await l.req("avatar",{remove:true},"101");
  profile=(await (await l.req("me",undefined,"101")).json()).profile;
  assert.equal(profile.avatar,undefined);assert.equal(profile.cover,"/api/profile-cover");
  assert.equal((await l.req("profile-cover",undefined,"101")).status,200);
});
