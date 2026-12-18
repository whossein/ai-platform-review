# Review comparisons

Use the same dataset file for every run. Keep team data authorized, sanitized and outside the repository. Have two reviewers resolve annotations before testing, and reserve the final set for evaluation.

For each configuration, run three times with the same provider settings and a separate output file. Live evaluation calls configured providers and may incur charges. Set a positive per-run limit explicitly, for example:

```sh
npm run eval:live -- --dataset /path/to/cases.json --max-cost-usd 2 --output /path/to/baseline1.json
```

The limit is divided across cases and enforced by the review budget guard using estimated model pricing and reported usage. Actual vendor bills can differ. Configure accurate model prices and use provider-side limits for a hard billing ceiling.

Compare the current and lower-cost configurations with three reports each:

```sh
npm run eval:compare -- baseline1.json baseline2.json baseline3.json candidate1.json candidate2.json candidate3.json
```

Repeat with the same model and AI_REVIEW_LLM_DEDUP set to 0 and 1 to assess deduplication. Retain the provider and model settings separately with the reports, without credentials. Compare raw counts, ranges, case latency p95 and cost per confirmed finding. Duplicate counts identify unmatched deliveries compatible with an already matched expectation. Category counts and duplicate counts are available per case. The important-finding check considers high and critical expectations detected in any baseline run and never detected in the candidate runs. Inspect individual runs and findings before changing defaults. Invalid runs and different datasets cannot be compared.

# مقایسه‌ی بررسی‌ها

برای همه‌ی اجراها از یک فایل داده استفاده کنید. داده‌ی تیم باید با اجازه و بدون اطلاعات حساس باشد. دو بازبین مستقل برچسب‌ها را بررسی کنند و اختلاف‌ها را حل کنند. داده‌ی نهایی را برای آزمون نگه دارید.

هر تنظیم را سه بار اجرا کنید و خروجی هر بار را جدا نگه دارید. اجرای زنده به سرویس مدل وصل می‌شود و ممکن است هزینه داشته باشد. با `--max-cost-usd` سقف هر اجرا را مشخص کنید. این سقف بر اساس قیمت تخمینی و مصرف گزارش‌شده بین نمونه‌ها تقسیم می‌شود. برای سقف قطعی از محدودیت سرویس‌دهنده هم استفاده کنید.

با دستور `eval:compare` سه گزارش از هر تنظیم را مقایسه کنید. برای سنجش ادغام، مدل را ثابت نگه دارید و `AI_REVIEW_LLM_DEDUP` را یک بار ۰ و یک بار ۱ بگذارید. تعداد یافته‌ها، بازه‌ی تغییر، زمان و هزینه را بررسی کنید. اگر یافته‌ی مهمی از دست رفته، تنظیم پیش‌فرض را تغییر ندهید. تنظیمات مدل را بدون کلیدها کنار گزارش نگه دارید.
