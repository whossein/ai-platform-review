# Team pilot / اجرای آزمایشی تیم

## English

For Compose volume and PostgreSQL recovery, see the [recovery guide](compose-recovery.md).

Run one API instance. Set a persistent random `CREDENTIAL_ENCRYPTION_KEY` in your secret manager. Set `GITLAB_BASE_URL` to your GitLab origin. Compose binds to localhost on port 4000 by default. Choose one configuration for a new installation.

```sh
# Pass the release tag into Docker, which builds without .git
export AI_REVIEW_BUILD_VERSION=$(git describe --tags --abbrev=0 --match "v[0-9]*")
# File storage
docker compose up -d --build --wait

# PostgreSQL 16, with REVIEW_DB_PASSWORD set to a persistent URL-safe password
docker compose -f compose.yaml -f compose.postgres.yaml build review
docker compose -f compose.yaml -f compose.postgres.yaml up -d --wait
```

Register a repository and give a second account reviewer access. Submit an MR in Review Queue, then check Team Metrics as admin. Switch accounts and verify the second user sees only their own jobs. The default limit is eight active reviews. Direct requests can return HTTP 429 at capacity. Interrupted jobs may run again after restart.

For one registered HTTPS project, set `AI_REVIEW_HOOK_PROJECT_ID` and `AI_REVIEW_HOOK_USER_ID` to local project and service account IDs, `AI_REVIEW_HOOK_GITLAB_ID` to the numeric GitLab project ID and `AI_REVIEW_HOOK_SECRET` to the webhook secret. Route GitLab merge request events through a protected HTTPS endpoint to `POST /api/hooks/gitlab`. Jobs review the current MR and do not publish comments automatically.

Stop the API before backup or import. Set a separate `AI_REVIEW_BACKUP_KEY` of 64 random hexadecimal characters and keep both keys outside the archive. Use an existing parent directory and a new restore destination. Back up PostgreSQL separately with pg_dump while the API remains stopped.

```sh
npm run backup -- backup /srv/review/.data /backups/team.enc
npm run backup -- restore /backups/team.enc /srv/recovery/.data
# Existing file installation only, with AI_REVIEW_DATABASE_URL and the original environment encryption key
npm run db:migrate -- import /srv/recovery/.data
```

Import requires an empty destination. Installations using only a generated security.key need key migration first. PostgreSQL stores users, sessions, projects, memberships, credentials and audit logs. Retain the data volume for jobs, memory and indexes. Verify login and credential access on a restored copy before switching.

## فارسی

برای بازیابی ولوم و PostgreSQL با Compose، [راهنمای بازیابی](compose-recovery.md) رو ببین.

فقط یک نمونه از سرور رو اجرا کن. کلید ثابت و تصادفی `CREDENTIAL_ENCRYPTION_KEY` رو توی محل امن نگه دار و `GITLAB_BASE_URL` رو روی آدرس گیت‌لب تیم بذار. از بین دو روش بالا یکی رو انتخاب کن. برنامه به‌صورت پیش‌فرض روی پورت ۴۰۰۰ همین دستگاه بالا میاد. برای PostgreSQL رمز ثابت و سازگار با URL لازم داری.

یک پروژه ثبت کن و به حساب دوم دسترسی بررسی بده. یه درخواست ادغام توی صف بذار و با حساب مدیر داشبورد رو ببین. با حساب دوم چک کن که فقط کارهای خودش رو می‌بینه. سقف پیش‌فرض ۸ بررسی هم‌زمانه. وقتی ظرفیت پره، درخواست مستقیم ممکنه خطای ۴۲۹ بگیره. بعد از راه‌اندازی دوباره، کار نیمه‌تمام ممکنه تکرار بشه.

برای وب‌هوک، چهار متغیر بالا رو با شناسه‌های داخلی پروژه و حساب سرویس، شناسه عددی پروژه در گیت‌لب و رمز وب‌هوک تنظیم کن. رویدادهای درخواست ادغام رو از مسیر امن HTTPS به `/api/hooks/gitlab` بفرست. این تنظیم برای یک پروژه‌ست. بررسی روی آخرین وضعیت درخواست اجرا می‌شه و خودش کامنت منتشر نمی‌کنه.

قبل از بکاپ و انتقال، سرور رو خاموش کن. کلید جداگانه بکاپ باید ۶۴ کاراکتر تصادفی هگز داشته باشه. هر دو کلید رو جدا از بکاپ نگه دار. با دستورهای بالا توی مسیر جدید بازیابی کن. از دیتابیس هم جداگانه با pg_dump بکاپ بگیر.

انتقال به دیتابیس خالی به کلید اصلی محیط نیاز داره. اگه فقط فایل security.key داری، اول باید کلید رو منتقل کنی. کاربران، نشست‌ها، پروژه‌ها، عضویت‌ها، اطلاعات ورود سرویس‌ها و گزارش فعالیت به دیتابیس می‌رن. فایل‌های صف، حافظه و ایندکس‌ها رو نگه دار. قبل از جابه‌جایی، ورود و دسترسی به سرویس‌ها رو روی نسخه بازیابی‌شده چک کن.
