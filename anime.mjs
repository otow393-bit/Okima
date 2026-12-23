const query = `query ($search:String!) {
 Page(page:1,perPage:6) {media(type:ANIME,isAdult:false,search:$search){
 id title{english romaji native} averageScore status studios(isMain:true){nodes{name}} relations{nodes{id title{romaji}}} format episodes seasonYear startDate{year} genres coverImage{extraLarge large} bannerImage description(asHtml:false)
 }}
}`;
export function clean(s) {
  return s
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\.(mp4|mkv|avi|webm|mov|zip|m2ts)$/i, "")
    .replace(/[._]/g, " ")
    .replace(/\b(720p|1080p|2160p|BDMV|BluRay|Remux|WEB-DL|HEVC)\b.*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 125);
}
export function art(s) {
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol === "https:" && !u.username && !u.password && ["media.kitsu.app", "media.kitsu.io"].includes(u.hostname) && /^\/(anime|system)\//.test(u.pathname)) return u.href;
    if (u.protocol === "https:" && u.hostname === "image.tmdb.org" && u.pathname.startsWith("/t/p/")) return u.href;
    if (u.protocol === "https:" && ["cdn.myanimelist.net", "static.tvmaze.com"].includes(u.hostname)) return u.href;
    return u.protocol === "https:" &&
      /^(s4|s3)\.anilist\.co$/.test(u.hostname) &&
      u.pathname.startsWith("/file/anilistcdn/")
      ? u.href
      : "";
  } catch {
    return "";
  }
}
const genres = {
  Action: "اکشن",
  Adventure: "ماجراجویی",
  Comedy: "کمدی",
  Drama: "درام",
  Fantasy: "فانتزی",
  Horror: "ترسناک",
  Mystery: "معمایی",
  Romance: "عاشقانه",
  "Sci-Fi": "علمی‌تخیلی",
  Psychological: "روان‌شناختی",
  Sports: "ورزشی",
  Supernatural: "فراطبیعی",
  "Slice of Life": "زندگی روزمره",
  Thriller: "دلهره‌آور",
  Music: "موسیقی",
  Mecha: "مکا",
};
export async function search(search) {
  const r = await fetch("https://graphql.anilist.co", {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables: { search } }),
  });
  if (!r.ok) throw Error("AniList " + r.status);
  const data = await r.json();
  return data.data.Page.media.map((m) => {
    const aliases = Object.values(m.title).filter(Boolean);
    const movie = m.format === "MOVIE";
    return {
      aniId: m.id,
      year: m.startDate?.year || m.seasonYear,
      score: m.averageScore,
      status: m.status,
      studio: m.studios?.nodes[0]?.name,
      related: m.relations?.nodes.slice(0, 12).map((x) => x.title.romaji),
      genres: m.genres.map((g) => genres[g] || g),
      count: m.episodes,
      title: aliases[0],
      aliases,
      desc: (m.description || "").replace(/<[^>]*>/g, "").slice(0, 3500),
      cover: art(m.coverImage?.extraLarge || m.coverImage?.large),
      banner: art(m.bannerImage),
      movie,
      info: [
        movie ? "سینمایی" : m.format === "OVA" ? "اُوی‌اِی" : "سریال",
        m.startDate?.year || m.seasonYear,
        ...m.genres.slice(0, 3).map((g) => genres[g] || g),
        !movie && m.episodes ? m.episodes + " قسمت" : "",
      ]
        .filter(Boolean)
        .join(" • ")
        .replace(/[0-9]/g, (x) => "۰۱۲۳۴۵۶۷۸۹"[+x]),
    };
  });
}
