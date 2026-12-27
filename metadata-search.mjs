import { art } from './anime.mjs';
import { faGenres, faStudio, split as words } from './persian.mjs';
const cache = new Map();
const normalize = s => String(s||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const clean = s => String(s||'').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const aliases = { 'دراگون بال':'Dragon Ball', 'دراگون بال سوپر':'Dragon Ball Super', 'ناروتو':'Naruto', 'وان پیس':'One Piece', 'بلیچ':'Bleach', 'اتک آن تایتان':'Attack on Titan' };
const status = s => ({'Finished Airing':'FINISHED','Currently Airing':'RELEASING','Not yet aired':'NOT_YET_RELEASED',finished:'FINISHED',current:'RELEASING',upcoming:'NOT_YET_RELEASED'})[s] || s || '';
const query = `query($q:String){Page(perPage:20){media(search:$q,type:ANIME,isAdult:false){id title{romaji english native} synonyms seasonYear format episodes averageScore status genres description(asHtml:false) coverImage{large extraLarge} bannerImage studios(isMain:true){nodes{name}}}}}`;
async function request(fetcher,url,opts={}){const r=await fetcher(url,{...opts,headers:{Accept:'application/json, application/vnd.api+json','User-Agent':'Okima/3.0',...opts.headers},signal:AbortSignal.timeout(3200)});if(!r.ok)throw Error('HTTP '+r.status);return r.json();}
function pack(x){return {...x,cover:art(x.cover),banner:art(x.banner),desc:clean(x.desc).slice(0,1800),aliases:[...new Set((x.aliases||[]).filter(Boolean))].join(', '),genres:(x.genres||[]).filter(Boolean).join(', ')};}
async function providers(q,fetcher){return Promise.allSettled([
request(fetcher,'https://graphql.anilist.co',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query,variables:{q}})}).then(r=>{if(!r.data?.Page?.media)throw Error('AniList response');return r.data.Page.media.map(x=>pack({source:'AniList',aniId:x.id,title:x.title.english||x.title.romaji,aliases:[x.title.romaji,x.title.native,...(x.synonyms||[])],year:x.seasonYear,count:x.episodes,score:x.averageScore,status:x.status,genres:x.genres,desc:x.description,cover:x.coverImage?.extraLarge||x.coverImage?.large,banner:x.bannerImage,studio:x.studios?.nodes?.map(n=>n.name).join(', '),movie:x.format==='MOVIE',format:x.format}));}),
request(fetcher,'https://api.jikan.moe/v4/anime?sfw=true&limit=20&q='+encodeURIComponent(q)).then(r=>{if(!Array.isArray(r.data))throw Error('Jikan response');return r.data.map(x=>pack({source:'Jikan',title:x.title_english||x.title,aliases:[x.title,x.title_japanese,...(x.title_synonyms||[])],year:x.year||x.aired?.prop?.from?.year,count:x.episodes,score:x.score==null?null:Math.round(x.score*10),status:status(x.status),genres:[...(x.genres||[]),...(x.themes||[]),...(x.demographics||[])].map(g=>g.name),desc:x.synopsis,cover:x.images?.webp?.large_image_url||x.images?.jpg?.large_image_url,studio:x.studios?.map(n=>n.name).join(', '),movie:x.type==='Movie',format:x.type}));}),
request(fetcher,'https://kitsu.io/api/edge/anime?page[limit]=20&filter[text]='+encodeURIComponent(q)).then(r=>{if(!Array.isArray(r.data))throw Error('Kitsu response');return r.data.filter(x=>!x.attributes?.nsfw).map(({id,attributes:x})=>pack({source:'Kitsu',ref:id,title:x.titles?.en||x.canonicalTitle,aliases:[...Object.values(x.titles||{}),...(x.abbreviatedTitles||[])],year:Number(x.startDate?.slice(0,4))||null,count:x.episodeCount,score:Number(x.averageRating)||null,status:status(x.status),desc:x.synopsis,cover:x.posterImage?.large,banner:x.coverImage?.large,movie:x.subtype==='movie',format:x.subtype}));})]);}
// Folder names carry release noise that makes providers return unrelated titles.
export const searchTerm = raw => String(raw)
  .replace(/\[[^\]]*\]|\((?:19|20)\d{2}\)/g,' ')
  .replace(/[._]+/g,' ')
  .replace(/\b(?:480p|720p|1080p|2160p|4k|HEVC|x26[45]|10bit|BluRay|BDRip|WEB-?DL|WEBRip|dual audio|S\d{1,2}E\d{1,4})\b.*$/i,' ')
  .replace(/(^|\s)(?:انیمه|دوبله|زیرنویس|فارسی|دانلود)(?=\s|$)/g,' ')
  .replace(/\s+/g,' ').trim();
// How well a result's names match the query, 0 meaning unrelated.
export function matchScore(x,q){
  const n=normalize(q), tight=n.replace(/ /g,''), words=n.split(' ').filter(Boolean);
  return Math.max(0,...[x.title,...String(x.aliases||'').split(', ')].map(name=>{
    const s=normalize(name); if(!s)return 0;
    const t=s.replace(/ /g,'');
    if(t===tight)return 100;
    if(t.startsWith(tight))return 85;
    if(t.includes(tight))return 70;
    const have=new Set(s.split(' ')), share=words.filter(w=>have.has(w)).length/(words.length||1);
    return share>=0.5?Math.round(share*60):0;
  }));
}
const names = x => [x.title,...words(x.aliases)].map(n=>normalize(n).replace(/ /g,'')).filter(Boolean);
function sameWork(a,b){
  if(a.year&&b.year&&Math.abs(a.year-b.year)>1)return false;
  if(Boolean(a.movie)!==Boolean(b.movie))return false;
  const set=new Set(names(a));return names(b).some(n=>set.has(n));
}
// Fills the studio and genres of the chosen result; search results often lack them.
export async function searchDetails(env,hit,fetcher=fetch){
  let genres=words(hit.genres), studio=String(hit.studio||'').slice(0,200);
  const missing=()=>!genres.length||!studio;
  if(missing()&&hit.source==='Kitsu'&&/^\d{1,9}$/.test(hit.ref||''))try{
    const r=await request(fetcher,'https://kitsu.io/api/edge/anime/'+hit.ref+'?include=categories,animeProductions.producer');
    const inc=r.included||[];
    if(!genres.length)genres=inc.filter(x=>x.type==='categories').map(x=>x.attributes?.title).filter(Boolean);
    if(!studio)studio=inc.filter(x=>x.type==='animeProductions'&&x.attributes?.role==='studio')
      .map(p=>inc.find(x=>x.type==='producers'&&x.id===p.relationships?.producer?.data?.id)?.attributes?.name).filter(Boolean).join(', ');
  }catch{}
  if(missing()&&hit.title){
    const found=(await providers(String(hit.title).slice(0,125),fetcher)).flatMap(r=>r.status==='fulfilled'?r.value:[])
      .filter(x=>sameWork({...hit,year:Number(hit.year)||0},x));
    if(!genres.length)genres=words(found.find(x=>x.genres)?.genres);
    if(!studio)studio=found.find(x=>x.studio)?.studio||'';
  }
  return {genres:faGenres(genres).join('، '),studio:faStudio(studio)};
}
export async function searchMetadata(env,input,fetcher=fetch){const raw=String(input).trim().slice(0,125);if(!raw)return [];const key=normalize(raw);const old=cache.get(key);if(old&&old.until>Date.now())return old.rows;const term=searchTerm(raw)||raw; let q=aliases[key]||aliases[normalize(term)]||term; if(env.AI && /[\u0600-\u06ff]/.test(q)){try{const a=await Promise.race([env.AI.run('@cf/meta/m2m100-1.2b',{text:q,source_lang:'fa',target_lang:'en'}),new Promise((_,reject)=>setTimeout(()=>reject(Error('timeout')),1500))]);if(a?.translated_text)q=String(a.translated_text).slice(0,125);}catch{}}
let settled=await providers(q,fetcher);let rows=settled.flatMap(r=>r.status==='fulfilled'?r.value:[]);if(!rows.length&&settled.every(r=>r.status==='rejected'))throw Error('All metadata providers unavailable');const scores=new Map(rows.map(x=>[x,matchScore(x,q)]));const best=Math.max(0,...scores.values());
// Drop unrelated provider guesses once a real match exists.
if(best>0)rows=rows.filter(x=>scores.get(x)>=(best>=70?40:1));rows.sort((a,b)=>scores.get(b)-scores.get(a));for(const x of rows){for(const k of ['genres','studio'])if(!x[k])x[k]=rows.find(y=>y[k]&&sameWork(x,y))?.[k]||'';}const seen=new Set();rows=rows.filter(x=>{if(!x.title)return false;const k=normalize(x.title)+'|'+(x.year||'')+'|'+(x.movie?'movie':'other');if(seen.has(k))return false;seen.add(k);return true;}).slice(0,45).map(x=>({...x,genres:faGenres(x.genres).join('، '),studio:faStudio(x.studio)}));if(rows.length){if(cache.size>=100)cache.delete(cache.keys().next().value);cache.set(key,{rows,until:Date.now()+300000});}return rows;}
