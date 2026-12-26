> برای ارتقا، تغییرات این نسخه و مدیریت فایل‌های Google Drive ابتدا UPDATE.fa.md و DRIVE-MANAGER.fa.md را بخوانید.

# Okima 3 • GitHub + Cloudflare Workers

برای نصب اوکیما از یک مخزن خصوصی استفاده کن. ریشهٔ مخزن باید شامل package.json و worker.mjs و wrangler.jsonc باشد. اگر فقط ZIP را آپلود کرده‌ای، در Codespaces مخزن جدید دستور زیر را اجرا کن. این دستور README اولیهٔ مخزن را جایگزین می‌کند. اگر قبلاً سایت را تنظیم کرده‌ای، پیش از جایگزینی فایل‌ها از wrangler.jsonc کپی بگیر و مقادیر دامنه، پوشهٔ درایو و شناسهٔ D1 خودت را حفظ کن.

```sh
unzip -o Okima-GitHub-Reviewed.zip && git rm -- Okima-GitHub-Reviewed.zip
```

۱. در Cloudflare یک پایگاه داده D1 با نام okima بساز و شناسه‌اش را بردار. در Console پایگاه داده دستورهای فایل schema.sql را اجرا کن. برای نصب جدید از پوشه آزمایشی خصوصی گوگل درایو استفاده کن.

۲. در ترمینال Codespaces این دستور را اجرا کن. به ترتیب شناسه پایگاه داده، لینک یا شناسه پوشه، و آدرس کامل سایت مانند https://okima.YOUR-SUBDOMAIN.workers.dev را با زیردامنه واقعی حسابت وارد کن. در این مرحله هیچ رمز یا توکنی وارد نکن. مقادیر در فایل خصوصی .env.deploy ذخیره می‌شوند که در Git ثبت نمی‌شود. آن‌ها را در wrangler.jsonc ننویس.

```sh
node tools/configure.mjs
```

۳. در مخزن جدید مخصوص اوکیما، فایل‌ها را ثبت کن. اگر قبلاً فایل‌ها را بدون ZIP منتقل کرده‌ای از همین دستورها بعد از تنظیم استفاده کن.

```sh
git add .
git status --short
git commit -m "Set up Okima on Cloudflare Workers"
git push
```

۴. در Cloudflare از Workers & Pages گزینه Create application و سپس GitHub را انتخاب کن. مخزن را وصل کن. نام Worker باید okima باشد. مسیر ریشه را پیش‌فرض بگذار. نسخه Node را با NODE_VERSION روی 24 بگذار. Build command برابر npm run build و Deploy command برابر npx wrangler deploy است. در Settings > Build > Build variables and secrets سه متغیر OKIMA_D1_ID (شناسه پایگاه داده)، OKIMA_FOLDER_ID (شناسه پوشه) و OKIMA_ORIGIN (آدرس کامل سایت) را از نوع Secret اضافه کن. بدون آن‌ها ساخت عمداً متوقف می‌شود. اگر آدرس Worker تغییر کرد فقط OKIMA_ORIGIN را در همان بخش اصلاح و دوباره Deploy کن.

۵. برای ورود و دسترسی درایو، GOOGLE_ID و GOOGLE_SECRET و DRIVE_REFRESH را در تنظیمات Worker به صورت Secret اضافه کن. برای ورود مستقل مدیر، تنظیمات زیر را انجام بده. برای تنظیم با آیفون می‌توانی از OAuth Playground با Use your own OAuth credentials و مجوز drive.readonly استفاده کنی. برای این کار https://developers.google.com/oauthplayground و آدرس callback چاپ‌شده را در Redirect URIs کلاینت وب ثبت کن. پس از دریافت Refresh token نشانی Playground را از کلاینت حذف کن. جزئیات بیشتر در [راهنمای نصب](INSTALL.fa.md) است. ابزار authorize.py در آن راهنما مخصوص اجرای محلی روی کامپیوتر است.

## ورود مستقل مدیر

در Cloudflare به Workers & Pages برو، Worker اوکیما را باز کن و در Settings بخش Variables and Secrets دو مقدار با نوع Secret اضافه کن.

- ADMIN_USERNAME نام کاربری دلخواه بین ۱ تا ۱۰۰ نویسه
- ADMIN_PASSWORD رمز منحصربه‌فرد با طول ۱۵ تا ۲۵۶ نویسه

تغییرات را با Deploy ثبت کن. رمز در هیچ فایل پروژه، پایگاه داده D1 یا متغیر VITE قرار نمی‌گیرد. اگر این دو مقدار تنظیم نشده باشند ورود مالک غیرفعال است. آدرس سایت را با /admin باز کن. لینک پنل در سایت کاربران نمایش داده نمی‌شود. نشست مالک یک ساعت اعتبار دارد و با تغییر هر کدام از دو مقدار نشست قبلی معتبر نخواهد بود. برای بازیابی رمز مقدار ADMIN_PASSWORD را در کلادفلر جایگزین کن. خروج از حساب کاربر و خروج مدیر دو عملیات مستقل هستند.

برای ارتقا، فایل schema.sql را روی همان پایگاه داده اجرا کن تا جدول admin_sessions اضافه شود. در صورت اجرای قبلی اسکیمای نسخه ۳، تنها دستور زیر کافی است.

```sql
CREATE TABLE IF NOT EXISTS admin_sessions(k TEXT PRIMARY KEY, expires INTEGER NOT NULL);
```

ADMIN_SUB برای ورود مالک استفاده نمی‌شود. نقش ویرایشگر قبلی همچنان با حساب گوگل و مراجعه مستقیم به /admin به ویرایش محتوا دسترسی دارد. فقط مالک با رمز مستقل به مدیریت کاربران دسترسی دارد. نقش‌های قبلی را در /admin/users بررسی کن. اگر فقط خودت باید به پنل دسترسی داشته باشی هیچ نقش ویرایشگر فعالی باقی نگذار. این بسته برای نسخه اصلی Worker است و روی نسخهٔ نمایشی Netlify اثر ندارد.

## شروع کار

۶. به /admin برو، همگام‌سازی را شروع و عنوان آزمایشی را پس از بررسی منتشر کن. تأیید عضویت و پیش‌نویس بودن عناوین جدید پیش‌فرض است.

فایل گردش کار GitHub Actions فقط تست و ساخت آزمایشی را اجرا می‌کند. انتشار از طریق اتصال Git کلادفلر انجام می‌شود. پوشه dist هنگام build تولید می‌شود و در مخزن ذخیره نمی‌شود. برای دموی محلی ابتدا npm ci و npm run build و سپس npm run demo اجرا کن.
