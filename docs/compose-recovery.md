# Compose recovery / بازیابی با Compose

## English

Stop the API first. Identify the data volume with `docker volume ls` and the Compose container mounts. Keep the backup key and the original credential encryption key separately in your secret manager. Set `AI_REVIEW_BACKUP_KEY` to the 64-character hexadecimal backup key in your shell.

```sh
docker compose stop review
bash scripts/compose-recovery.sh backup SOURCE_VOLUME /absolute/path/team.enc
bash scripts/compose-recovery.sh restore /absolute/path/team.enc NEW_VOLUME
```

Use a new volume name for restore. The script refuses an existing volume and refuses to back up a volume used by a running container. The archive parent directory must exist. If restore fails, inspect the newly created volume before removing it and retrying. The helper uses the local node:22-alpine image.

For PostgreSQL, keep the API stopped while dumping the database. Substitute the actual database container name. Store the dump securely alongside the encrypted archive, as the dump itself is not encrypted.

```sh
docker exec DB_CONTAINER pg_dump -U review -Fc review > /absolute/path/team.dump
# On an isolated destination database container
docker exec NEW_DB_CONTAINER createdb -U review review_restored
docker exec -i NEW_DB_CONTAINER pg_restore -U review --exit-on-error -d review_restored < /absolute/path/team.dump
```

Start an isolated Compose deployment with the restored volume mounted at /app/.data and, for PostgreSQL, the restored database URL and original credential key. Verify login, credential access, reports and queued jobs before switching traffic. Keep the original deployment and backups until verification succeeds.

## فارسی

اول سرور API رو خاموش کن. اسم ولوم داده رو با `docker volume ls` و اطلاعات کانتینر پیدا کن. کلید بکاپ و کلید اصلی رمزگذاری اطلاعات ورود رو جدا و امن نگه دار. کلید هگز ۶۴ کاراکتری بکاپ رو در متغیر `AI_REVIEW_BACKUP_KEY` بذار.

دستورهای بالا رو با اسم ولوم و مسیر واقعی اجرا کن. مسیر پوشه بکاپ باید وجود داشته باشه. برای بازیابی اسم یک ولوم تازه بده. اگه بازیابی شکست خورد، قبل از تلاش دوباره ولوم تازه رو بررسی کن.

برای PostgreSQL موقع گرفتن بکاپ سرور رو خاموش نگه دار. اسم کانتینرها رو در دستورهای بالا عوض کن. فایل dump خودش رمزگذاری نشده، پس امن نگهش دار.

یک اجرای جدا با ولوم بازیابی‌شده و در صورت نیاز دیتابیس بازیابی‌شده بالا بیار. کلید اصلی رو استفاده کن. ورود، دسترسی به اطلاعات سرویس‌ها، گزارش‌ها و صف رو بررسی کن. تا وقتی همه چیز درست نشده، نسخه اصلی و بکاپ‌ها رو نگه دار.

## Recovery drills / تمرین بازیابی

After building the server, run both commands from a disposable checkout with Docker running. They create temporary volumes, a synthetic Git service and a fresh destination. The second also creates a PostgreSQL 16 container. Each drill checks a fresh login, reviewer access, an identical report, the original queue entry and a Git request with the decrypted credential. The reported duration includes backup and verification. It is not a production recovery target.

بعد از بیلد سرور، Docker رو روشن کن و این دو دستور رو اجرا کن. هر دو تمرین داده‌ی آزمایشی می‌سازن و ورود دوباره، دسترسی بازبین، گزارش، صف و استفاده از کلید بازیابی‌شده رو چک می‌کنن. زمان نمایش‌داده‌شده شامل گرفتن بکاپ و بررسی نتیجه هم هست.

```sh
node scripts/test-compose-recovery.mjs
node scripts/test-compose-recovery.mjs postgres
```
