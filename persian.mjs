// Persian labels for genres and studio names coming from metadata providers.
const key = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const table = (text) => new Map(text.split("|").flatMap((row) => {
  const [fa, ...names] = row.split(",");
  return [fa, ...names].map((n) => [key(n), fa]);
}));
const GENRES = table(
  "اکشن,Action|ماجراجویی,Adventure|کمدی,Comedy|درام,Drama|فانتزی,Fantasy|ترسناک,Horror|معمایی,Mystery|عاشقانه,Romance|" +
  "علمی‌تخیلی,Sci-Fi,Science Fiction,Science-Fiction|زندگی روزمره,Slice of Life|روان‌شناختی,Psychological|ورزشی,Sports,Sport|" +
  "فراطبیعی,Supernatural|دلهره‌آور,Thriller,Suspense|موسیقی,Music|مکا,Mecha|تاریخی,Historical,History|جنایی,Crime|جادویی,Magic|" +
  "ایسکای,Isekai|مدرسه‌ای,School,School Life|خانوادگی,Family|شونن,Shounen,Shonen|سینن,Seinen|شوجو,Shoujo,Shojo|جوسی,Josei|" +
  "ماهو شوجو,Mahou Shoujo,Magical Girl|هنرهای رزمی,Martial Arts|نظامی,Military|جنگی,War|قدرت‌های ماورایی,Super Power|" +
  "شیاطین,Demons,Demon|خون‌آشام,Vampire|سامورایی,Samurai|فضایی,Space|بازی,Game,Video Game|پارودی,Parody|آشپزی,Gourmet,Cooking|" +
  "پلیسی,Police|کارآگاهی,Detective|سفر در زمان,Time Travel|بقا,Survival|تناسخ,Reincarnation|هیولا,Monster|تراژدی,Tragedy|" +
  "کودکانه,Kids,Children|هارم,Harem|اچی,Ecchi|وسترن,Western|انیمیشن,Animation|نینجا,Ninja|دوستی,Friendship",
);
const STUDIOS = table(
  "ماپا,MAPPA|یوفوتیبل,ufotable|توئی انیمیشن,Toei Animation|مدهاوس,Madhouse|بونز,Bones,Studio Bones,Bones Film|کیوتو انیمیشن,Kyoto Animation|" +
  "ای‌وان پیکچرز,A-1 Pictures|ویت استودیو,Wit Studio|کلاورورکس,CloverWorks|استودیو جیبلی,Studio Ghibli|کامیکس ویو فیلمز,CoMix Wave Films|" +
  "استودیو پیه‌رو,Pierrot,Studio Pierrot|سان‌رایز,Sunrise|پروداکشن آی‌جی,Production I.G|جی‌سی استاف,J.C.Staff|تریگر,Trigger,Studio Trigger|" +
  "شفت,Shaft|دیوید پروداکشن,David Production|او‌ال‌ام,OLM|تی‌ام‌اس انترتینمنت,TMS Entertainment|ساینس سارو,Science SARU|دوگا کوبو,Doga Kobo|" +
  "پی‌ای ورکس,P.A. Works|وایت فاکس,White Fox|سیلور لینک,Silver Link|لرشه,Lerche|لیدن فیلمز,LIDENFILMS|گایناکس,Gainax|استودیو خارا,Studio Khara|" +
  "اورنج,Orange|هشت‌بیت,8bit|استودیو دین,Studio Deen|برینز بیس,Brain's Base|ساتلایت,Satelight|کینما سیتروس,Kinema Citrus|استودیو بایند,Studio Bind|" +
  "تاتسونوکو,Tatsunoko Production|شین‌ای انیمیشن,Shin-Ei Animation|نیپون انیمیشن,Nippon Animation|پاسیونه,Passione|فیل,feel.|" +
  "دیزنی,Walt Disney Animation Studios,Disney|پیکسار,Pixar,Pixar Animation Studios|دریم‌ورکس,DreamWorks Animation|ایلومینیشن,Illumination",
);
export const split = (v) => (Array.isArray(v) ? v : String(v || "").split(/[,،]/)).map((x) => String(x).trim()).filter(Boolean);
export function faGenres(value) {
  const all = split(value);
  const known = all.map((g) => GENRES.get(key(g))).filter(Boolean);
  return [...new Set(known.length ? known : all)].slice(0, 8);
}
export const faStudio = (value) => [...new Set(split(value).map((s) => STUDIOS.get(key(s)) || s))].join("، ");
