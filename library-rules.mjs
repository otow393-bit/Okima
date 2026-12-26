export function roots(env) {
  return [
    ...new Set(
      String(env.FOLDER_ID || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
}
export function playable(env, alias = "m") {
  // Only validated Drive identifiers enter the SQL literal list.
  const ids = roots(env)
    .filter((x) => /^[\w-]{5,150}$/.test(x))
    .map((x) => "'" + x + "'");
  const a = alias + ".";
  return `(${a}active=1 AND ${a}kind='video' AND (${a}root IS NULL OR ${a}root='' OR ${a}root IN (${ids.join(",") || "NULL"})) AND lower(coalesce(${a}name,'')) NOT GLOB '*_variant*.m3u8')`;
}
export const statuses = {
  FINISHED: ["Finished Airing", "Ended", "finished", "پایان‌یافته"],
  RELEASING: ["Currently Airing", "Running", "current", "در حال پخش"],
  NOT_YET_RELEASED: ["Not yet aired", "upcoming", "Unreleased", "به‌زودی"],
  HIATUS: ["On Hiatus", "Paused", "توقف موقت"],
  CANCELLED: ["Canceled", "لغوشده"],
};
export function canonicalStatus(value) {
  const s = String(value || "")
    .trim()
    .toLowerCase();
  return (
    Object.entries(statuses).find(([k, v]) =>
      [k, ...v].some((x) => x.toLowerCase() === s),
    )?.[0] || value
  );
}
