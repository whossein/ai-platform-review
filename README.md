# 🤖 AI Code Review Platform

> Self-hosted, multi-agent AI code review for GitLab merge requests, GitHub pull requests and raw diffs. Choose approved AI providers and set a budget per review.
>
> ریویوی کد با هوش مصنوعی برای MRهای گیت‌لب، PRهای گیت‌هاب و Diffها؛ روی سرور خودت، با هر سرویس هوش مصنوعی که دوست داری و با سقف هزینه‌ای که خودت تعیین می‌کنی.

[![CI](https://github.com/whossein/ai-platform-review/actions/workflows/ci.yml/badge.svg)](https://github.com/whossein/ai-platform-review/actions/workflows/ci.yml) [![Security](https://github.com/whossein/ai-platform-review/actions/workflows/security.yml/badge.svg)](https://github.com/whossein/ai-platform-review/actions/workflows/security.yml) [![Downloads](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/whossein/ai-platform-review/badges/downloads.json)](https://github.com/whossein/ai-platform-review/releases)

**[English](#-english) · [فارسی](#-فارسی) · [Landing page](https://whossein.github.io/ai-platform-review/) · [Changelog](CHANGELOG.md)**

---

## 🇬🇧 English

### Team pilot

Each merge to main triggers a versioned release. The sidebar shows the latest available Git tag at build time. Submit a registered GitLab merge request in Review Queue, follow its progress or cancel a waiting job. Admins can check capacity and project activity in Team Metrics. Docker Compose supports file storage and optional PostgreSQL. You can also enable a GitLab webhook and make encrypted offline backups. [Setup and recovery](docs/team-pilot.md)

Live evaluation requires --max-cost-usd. Use npm run eval:compare with three reports per configuration to compare cost, latency and missed findings. Failed AI deduplication keeps the original findings and shows a warning.

The evaluation suite separates deterministic rule results by origin. A dedicated dataset covers 20 anonymized excerpts from public project PRs with provisional machine labels, separate from the synthetic and external examples.

Choose Persian or English during setup or from navigation. The interface remembers your choice after reload and displays Persian text in Vazirmatn. Comment language remains independently configurable.

For offline backups use scripts/compose-recovery.sh with a stopped Compose volume. Restore into a new volume and pair it with the matching database dump in PostgreSQL mode. See docs/compose-recovery.md.

The queue keeps the last known status and retries temporary failures. If direct review is busy, eligible registered changes can be queued with server settings.

Open a saved report from the queue or project history without running the model again. Members can inspect findings, evidence, coverage and the change digest. Reviewers can mark each finding useful or dismissed. Each project keeps its latest 100 review records. Deleting a project deletes its reports.

Review results and queued jobs show execution status, limitations and specialist coverage. Older reviews without execution details show coverage as unknown.

### What it does

Paste a diff or an MR/PR link. The platform runs free deterministic checks first, then sends the change only to the specialist AI reviewers that match the files you touched. A critic merges duplicate findings, a judge keeps the confident ones, and you get a report you can publish back to the merge request as inline comments.

### Features

**Review pipeline**
- 🤖 **14 specialist reviewers:** React, Next.js, React Native, Angular, Vue, TypeScript, .NET/C#, Python, Android, iOS, Security, Performance, general code quality, and contributing/governance.
- ⚡ **33 default code checks and 2 optional MR checks.** Enable the two metadata checks with `AI_REVIEW_GOVERNANCE_RULES=1`. The default checks run before AI on added lines, including hardcoded secrets, SQL injection, wildcard CORS, disabled TLS checks, `eval`, `child_process.exec` with a built-up command, prompt-injection attempts, plus language rules for Python, Java, C#, PHP, Go, Kotlin, Swift, shell and Dockerfiles. Tick **Rules only (no AI)** for an instant, free review. Rule messages follow the comment language (English or Persian).
- 🎯 **Smart routing:** a planner reads the changed files and wakes only the relevant specialists.
- 🛡️ **Hardened prompts:** the diff is treated as data, never as instructions. Docs changed in the MR (`AGENTS.md`, `.cursorrules`…) are reviewed, not obeyed, and injection attempts are reported as critical findings.
- **Specialist selection** — Use automatic planning, choose specialists manually after estimation, or run Rules only without AI calls. Estimates and reviews use stable IDs. Older clients can send unique names or an empty list for Rules only. Required specialists are locked and included in AI estimates even if previously disabled. Project settings cannot disable Security. Manual selection can omit it unless the server requires it.
- **Validated AI output** — Only valid responses enter the cache. A mix of valid and invalid findings produces a partial review with the rejected count and reasons. The optional correction request can incur extra tokens.
- 🧹 **One defect, one finding:** the critic merges reports of the same problem from different specialists. Optionally (`AI_REVIEW_LLM_DEDUP=1`) one cheap AI call also merges same-line findings that are worded differently.
- 🧠 **Index-aware context:** each project keeps a per-branch structural index (exports, imports, dependants), so reviewers see which untouched files a change can break.

**Inputs and outputs**
- 📥 Review a raw diff, a GitLab MR or a GitHub PR URL. ZIP, local folder and repository clone inputs are not implemented in the web review flow.
- 💬 With publishing enabled, administrators can publish accepted findings to GitLab MRs or GitHub PRs as inline comments plus a summary (set `GITHUB_TOKEN` / `GITLAB_TOKEN` in Settings).
- Review a ZIP (up to 20 MB), a local folder or the default branch of a public github.com or gitlab.com repository. Up to 500 supported source files (2 MB combined) are sent as added lines for analysis. Check for secrets first. Folder review leaves your files unchanged.
- In Review & Publish, filter by severity, confidence, file, specialist or status. Select critical and high findings together. The confidence threshold updates automatic choices. Manual edits and selections stay with each review in this browser. Negative feedback deselects the comment. Publishing includes checked findings hidden by filters and warns about omitted critical findings. Review again if the diff changes. Check individual results and retry selected failures.
- 🩹 **AI sample fix:** ask for a corrected snippet on a finding and, for GitLab MRs, commit it to the source branch after confirmation.
- 🔎 **Project scan:** run the built-in rules over every file of a branch and get a filterable report.

**Teams and projects**
- 📁 **Projects** with per-project guidelines. Guidelines are split by heading so each specialist only receives the sections that concern it.
- 🧩 **Per-project review settings (Skills & Rules tab):** managers switch specialists and rules on or off and give each specialist extra instructions. The Security reviewer and security rules can't be switched off for a whole project. Rejecting a rule finding can silence that rule.
- 🔐 **Users and roles:** first-run admin setup, system roles (`ADMIN`, `MEMBER`) and project roles (`OWNER`, `MANAGER`, `REVIEWER`, `VIEWER`), rate-limited login and an append-only audit log.
- 🔑 **Encrypted Git tokens:** personal GitLab/GitHub tokens are stored with AES-256-GCM and never returned by the API.
- 📊 **MR grades and developers:** reviewers grade each MR 0-10 (the system suggests a grade only after a complete AI review with specialist coverage), see per-developer averages, and can estimate how likely an MR was AI-written.

**Cost control**
- 🔌 **Any LLM provider:** Gemini, OpenAI, Anthropic, OpenRouter, DeepSeek, Azure OpenAI, Avalai, Ollama (local), or any OpenAI-compatible gateway. With no key configured it falls back to an offline mock.
- 🔀 **Several providers at once:** each specialist asks for a model tier (`cheap`, `mid`, `premium`), the active default is honored, and a failing provider hands the call to the next one. On HTTP 429 the review waits and retries instead of failing.
- 💰 **Review budgets** on tokens, dollars and wall-clock time per review, with cheapest-capable model routing, provider prompt caching and a response cache. Models missing from the price table are charged at a cautious fallback rate and the cost is marked as estimated. The cost estimate leaves out specialists a project switched off.

**Also included**
- 🖥️ Electron desktop app.
- 📐 An evaluation harness (`@ai-review/eval`) that scores reviewer precision and recall against ground-truth cases, including real open-source bug fixes: `npm run eval:rules` (offline) and `npm run eval:live -- --max-cost-usd 0.50` (uses your provider).

Release notes are in [GitHub Releases](https://github.com/whossein/ai-platform-review/releases) (older history in [CHANGELOG.md](CHANGELOG.md)).

### How it works

```mermaid
flowchart LR
    A[Diff / MR / PR] --> B[Context + project index]
    B --> C[Rule engine<br/>free, deterministic]
    C --> D1[Specialist 1]
    C --> D2[Specialist 2]
    C --> D3[Specialist N]
    D1 & D2 & D3 --> E[Critic<br/>merge duplicates]
    E --> F[Judge<br/>confidence filter]
    F --> G[Report<br/>Markdown / JSON / MR comments]
```

Specialists run in parallel. Each AI call goes through a router that picks the cheapest model able to do the job; the Security reviewer gets a premium-tier model when one is configured.

### Quick start

Requires **Node.js 18+** and npm 10+.

```bash
git clone https://github.com/whossein/ai-platform-review.git
cd ai-platform-review
npm install
npm run dev
```

Open <http://localhost:4000>. On first run you create the admin account, then add AI provider keys and Git connections under **Settings** (or use the environment variables below).

Forgot the admin password? Stop the server and run `npm run reset-password -- <email> <newPassword>`.

### Configuration

**Server access policy.** Before enabling real AI reviews, set `AI_REVIEW_LLM_ALLOWED_ORIGINS` on the server to a comma-separated list of approved origins, including fallback providers (e.g. `https://api.openai.com,http://localhost:11434`). If omitted, only the origin of the server's `AI_REVIEW_LLM_BASE_URL` is allowed. Without either setting, real LLM calls and model discovery are blocked. Redirects are rejected. Use HTTPS for remote providers.

Git writes are off by default. For registered projects only system administrators can publish (`AI_REVIEW_ALLOW_PUBLISH=true`) or commit suggestions (`AI_REVIEW_ALLOW_COMMIT=true`). Approval also requires `AI_REVIEW_ALLOW_APPROVE=true` and an explicit `approveWhenClean: true` request. Personal tokens are scoped to the configured `GITLAB_BASE_URL` or `GITHUB_BASE_URL` (default GitLab.com or GitHub.com). Configure self-hosted origins on the server.

For a single-user installation only, setting `AI_REVIEW_LOCAL_ROOT` to one repository directory enables administrator-only local writes and binds the API to loopback. Leave it unset on shared servers. Keep the original encryption key safe. Startup fails if existing credentials cannot be decrypted. Restore the matching key and data together.

| Variable | Purpose | Default |
| :--- | :--- | :--- |
| `AI_REVIEW_LLM_PROVIDER` | `openai`, `anthropic`, `gemini`, `openrouter`, `deepseek`, `azure`, `avalai`, `ollama`, `custom`, or `mock` | `openai` |
| `AI_REVIEW_<PROVIDER>_API_KEY` | Provider key, e.g. `AI_REVIEW_GEMINI_API_KEY`. Standard names like `GEMINI_API_KEY` / `OPENAI_API_KEY` also work. | none |
| `AI_REVIEW_<PROVIDER>_BASE_URL` | Point a provider at a proxy or gateway | provider default |
| `AI_REVIEW_LLM_API_KEY` / `_BASE_URL` / `_MODEL` | Provider-agnostic fallbacks | none |
| `AI_REVIEW_COMMENT_LANGUAGE` | Default language of review comments (`fa`, `en`, …); can also be chosen per review in the UI | `fa` |
| `AI_REVIEW_TOKEN_BUDGET` / `_DOLLAR_BUDGET` / `_EXECUTION_BUDGET_MS` | Per-review limits | `2000000` / `25` / `600000` |
| `AI_REVIEW_REQUIRED_AGENTS` | Comma-separated specialist IDs enforced by the server for AI reviews, e.g. `agent.security-reviewer` | empty |
| `AI_REVIEW_OUTPUT_REPAIR` | Set `1` to allow one uncached retry for unusable structured output within the review budget | off |
| `AI_REVIEW_LLM_CACHE` | Set `0` to disable the AI response cache | on |
| `AI_REVIEW_CACHE_WARMUP` | Set `0` to skip the prompt-cache warm-up call | on |
| `AI_REVIEW_LLM_MAX_CONCURRENCY` | Parallel requests per provider | `4` |
| `AI_REVIEW_LLM_DEDUP` | Set `1` to merge same-line duplicate findings with one cheap AI call | off |
| `AI_REVIEW_GOVERNANCE_RULES` | Set `1` to also check branch names and MR titles | off |
| `GITLAB_TOKEN` / `GITHUB_TOKEN` | Server-level Git tokens (per-user tokens in the app are preferred) | none |
| `GITLAB_BASE_URL` | Self-hosted GitLab URL | `https://gitlab.com` |
| `CREDENTIAL_ENCRYPTION_KEY` | Key for encrypting stored Git tokens. **Set this in production**; otherwise a key is generated in `.data/security.key`. | generated |
| `PORT` | Server port | `4000` |

### Operating a team pilot

- Previous suggested grades remain labeled as historical when a later review cannot produce a suggestion. Manual grades stay unchanged.
- پیشنهادهای قبلی وقتی ریویوی جدید نمره‌ای نده، به‌عنوان پیشنهاد قبلی نمایش داده می‌شن. نمره‌ای که خودت دادی عوض نمی‌شه.
- The web app shows write actions according to server permissions. Browser settings, drafts and history are scoped by account. Old unscoped entries stay on the device and are not automatically imported. Re-enter settings after upgrading. Use separate browser profiles on shared machines.
- `AI_REVIEW_MAX_ACTIVE_REVIEWS` defaults to 8 per process. Excess reviews receive HTTP 429 with a five-second retry hint. Admins can read aggregate counters at `GET /api/admin/review-metrics`. They reset on restart.
- Each routed review attempt reserves input and output costs before sending, including fallbacks. The default completion limit is 4,096 tokens, reduced for remaining budget. The preview uses client price quotes. Execution uses server rates or provider defaults and can differ from the preview. Estimates depend on model rates, tokenization and reported usage. Set billing limits with the provider for a guaranteed spending ceiling.
- Run one server per data directory. Each store publishes a change after a successful file replacement. Cross-file operations are not transactional. Docker runs as the node user. Mount a writable volume at `/app/.data` and check `/api/health`.
- For a cold backup stop the service, copy the entire `.data` directory with permissions preserved and secure the matching encryption key. Protect backups as sensitive data. Restore into a separate empty directory with the same key, start in isolation and verify users, permissions, history, credentials and audit logs before switching over. The team E2E test rehearses this with synthetic data.

### Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Full-stack dev server with auto-restart on port 4000 |
| `npm run build` | Build all packages and bundle the server to `dist/server.cjs` |
| `npm start` | Run the production build |
| `npm test` | Run all package tests |
| `npm run lint` | Type-check all packages |
| `npm run e2e` | End-to-end smoke test (after `npm run build`) |
| `npm run reset-password` | List users, or reset one user's password |
| `npm run eval:mock` | Run the evaluation harness on synthetic cases |
| `npm run eval:rules` | Score the built-in rules on the eval cases (no AI) |
| `npm run eval:live -- --max-cost-usd 0.50` | Score a full review with your provider (`--pace-ms <n>` for rate-limited keys) |
| `npm run repo:sync` | Print or `-- --apply` the GitHub description and topics; `-- --check` fails if docs show wrong counts |
| `npm run desktop` | Run the server and the Electron desktop app |
| `npm run build:desktop` | Package the desktop app for macOS, Windows, or Linux |

### Project structure

```
apps/
  web/               React + Vite UI
  api/               Auth, users, projects, security
packages/
  orchestrator/      Review pipeline: planner, specialists, critic, judge
  workflow-engine/   DAG stage executor
  agent-runtime/     Agent registry and capability-gated runtime
  llm/               Provider adapters, routing, budgets, caches
  config/            Rule engine and built-in rules
  project-index/     Per-branch structural repository index
  context-engine/    Context extraction and slicing
  git/               GitLab/GitHub access, MR URL parsing, publisher
  repository/        Unified diff parser
  reporting/         Markdown and JSON renderers
  memory/            Durable multi-scope memory
  skills/ tools/     Diff, import, symbol and filesystem helpers for agents
  eval/              Offline evaluation harness
  core/ shared/      Domain types, contracts and utilities
  prompts/ ui/ plugins/   Reserved for future work
server.ts            Express server used by `npm run dev` / `npm start`
main.cjs             Electron main process
```

---

<div dir="rtl">

## 🇮🇷 فارسی

وضعیت اجرا، دلیل محدودیت‌ها و پوشش متخصص‌ها را در نتیجه و صف بررسی ببینید. برای بررسی‌های قدیمی که این اطلاعات را ندارند، پوشش نامعلوم نمایش داده می‌شود.


### اجرای آزمایشی برای تیم

بعد از هر مرج در main، انتشار نسخه جدید خودکار شروع می‌شه. نسخه کنار صفحه از آخرین تگ موجود موقع ساخت میاد. لینک درخواست ادغام پروژه‌ای رو که قبلاً ثبت کردی، توی «صف بررسی» بذار. می‌تونی وضعیتش رو ببینی یا تا وقتی منتظره لغوش کنی. مدیرها هم توی داشبورد می‌تونن ظرفیت و فعالیت پروژه‌ها رو ببینن. با Docker Compose می‌تونی از فایل یا PostgreSQL استفاده کنی، وب‌هوک GitLab رو فعال کنی و آفلاین بکاپ رمزگذاری‌شده بگیری. [راهنمای راه‌اندازی و بازیابی](docs/team-pilot.md)

برای ارزیابی زنده سقف هزینه رو با --max-cost-usd مشخص کن. با npm run eval:compare و سه گزارش از هر تنظیم می‌تونی هزینه، زمان و موارد جاافتاده رو مقایسه کنی. اگه ادغام هوشمند خطا بده، یافته‌ها می‌مونن و هشدار می‌بینی.

نتیجه‌ی تست قوانین برای هر منبع جداست. ۲۰ نمونه‌ی بی‌نام از تغییرات عمومی همین پروژه هم داریم. برچسب‌ها ماشینی و موقتی‌ان و از نمونه‌های ساختگی و پروژه‌های دیگه جدا هستن.

زبان فارسی یا انگلیسی رو از صفحه‌ی ورود یا منو انتخاب کن. بعد از باز کردن دوباره هم همون زبان رو می‌بینی. متن فارسی با فونت وزیرمتن نمایش داده می‌شه. زبان کامنت‌ها رو جدا می‌تونی عوض کنی.

برای بکاپ آفلاین، اول سرویس رو متوقف کن و از scripts/compose-recovery.sh استفاده کن. بکاپ رو روی ولوم تازه برگردون. اگه PostgreSQL داری، نسخه‌ی هم‌زمان دیتابیس رو هم برگردون. راهنما در docs/compose-recovery.md هست.

اگه ارتباط موقتاً قطع بشه، صف آخرین وضعیت رو نگه می‌داره و دوباره تلاش می‌کنه. وقتی ظرفیت پره، می‌تونی درخواست‌های مجاز رو با تنظیمات سرور به صف بفرستی.

از صف یا تاریخچه‌ی پروژه گزارش رو باز کن. مدل دوباره اجرا نمی‌شه. اعضا یافته‌ها، شواهد، پوشش و اثر انگشت تغییر رو می‌بینن. بازبین می‌تونه هر مورد رو مفید یا ردشده علامت بزنه. فقط ۱۰۰ بررسی آخر هر پروژه می‌مونه. با حذف پروژه گزارش‌هاش هم پاک می‌شن.

### این پروژه چیه؟

یه ابزار ریویوی کد با هوش مصنوعیه که روی سرور خودت اجرا می‌شه. یه Diff یا لینک MR/PR بهش می‌دی؛ اول خودش با چندتا قانون ساده و رایگان کد رو چک می‌کنه، بعد فقط ریویوکننده‌هایی رو صدا می‌زنه که به فایل‌های تغییرکرده‌ت ربط دارن. آخرش یافته‌های تکراری رو یکی می‌کنه، موردهای مطمئن رو نگه می‌داره و یه گزارش تمیز تحویلت می‌ده که می‌تونی مستقیم به‌شکل کامنت روی MR بذاری.

### چه کارهایی می‌کنه؟

**ریویو**
- 🤖 **۱۴ تا ریویوکننده‌ی متخصص** داره: برای React، Next.js، React Native، Angular، Vue، TypeScript، ‏.NET/C#‏، Python، Android، iOS، امنیت، پرفورمنس، کیفیت کلی کد و قوانین تیم.
- ⚡ **۳۳ قانون پیش‌فرض** قبل از هوش مصنوعی اجرا می‌شن. برای دو بررسی اضافه روی اسم برنچ و عنوان MR، گزینه‌ی `AI_REVIEW_GOVERNANCE_RULES=1` رو فعال کن. قانون‌های پیش‌فرض فقط خط‌های جدید رو می‌بینن؛ مثلاً کلید API لو رفته، SQL Injection، ‏`eval`، یا کامنتی که بخواد هوش مصنوعی رو گول بزنه. اگه فقط همینا رو می‌خوای، تیک **Rules only (no AI)** رو بزن: فوریه و هیچ هزینه‌ای نداره. پیام این قانون‌ها هم مثل کامنت‌ها فارسی یا انگلیسیه.
- 🎯 فقط ریویوکننده‌هایی که لازمن صدا زده می‌شن، پس هم سریع‌تره هم ارزون‌تر.
- 🛡️ اگه کسی توی کد یا مستندات MR بخواد به هوش مصنوعی دستور بده، اون دستور اجرا نمی‌شه و به‌عنوان یه مشکل جدی گزارش می‌شه.
- می‌تونی انتخاب متخصص‌ها رو خودکار بذاری یا بعد از تخمین هزینه خودت انتخابشون کنی. «فقط قوانین» هیچ تماسی با مدل نمی‌گیره. انتخاب‌ها با شناسه ذخیره می‌شن. اسم‌های قدیمی اگه یکتا باشن هنوز کار می‌کنن. مدیر سرور می‌تونه شناسه‌های اجباری رو با کاما توی `AI_REVIEW_REQUIRED_AGENTS` بذاره. این متخصص‌ها توی تخمین هزینه قفل می‌شن. متخصص امنیت رو توی تنظیمات پروژه نمی‌شه خاموش کرد، ولی توی انتخاب دستی فقط وقتی اجباریه که مدیر سرور مشخصش کرده باشه.
- فقط جواب معتبر توی کش می‌مونه. اگه بعضی یافته‌ها خراب باشن، بقیه رو نگه می‌داریم و تعداد و دلیل حذف رو نشون می‌دیم. این ریویو ناقصه. برای جواب کاملاً خراب، با `AI_REVIEW_OUTPUT_REPAIR=1` می‌تونی یک تلاش اضافه بدون کش و در حد بودجه فعال کنی. این گزینه پیش‌فرض خاموشه و ممکنه توکن بیشتری مصرف کنه.
- 🧹 اگه چندتا ریویوکننده یه مشکل رو گزارش کنن، یه بار نشونت می‌ده. اگه `AI_REVIEW_LLM_DEDUP=1` رو بذاری، یه درخواست ارزون به هوش مصنوعی هم یافته‌هایی رو که توی یه خط هستن ولی جور دیگه نوشته شدن یکی می‌کنه.
- 🧠 ساختار پروژه‌ت رو می‌شناسه (کدوم فایل کدوم رو import کرده)، پس می‌فهمه تغییرت ممکنه کدوم فایل‌های دیگه رو خراب کنه.

**ورودی و خروجی**
- 📥 می‌تونی Diff، لینک MR گیت‌لب یا لینک PR گیت‌هاب بدی. ریویوی فایل ZIP، پوشه و کلون مخزن هنوز توی نسخه‌ی وب آماده نیست.
- 💬 یافته‌هایی که تأیید کردی رو مستقیم روی MR گیت‌لب یا PR گیت‌هاب کامنت می‌کنه. مدیر سیستم باید انتشار رو روی سرور فعال کنه.
- می‌تونی فایل ZIP تا ۲۰ مگابایت، پوشهٔ روی دستگاه یا شاخهٔ پیش‌فرض مخزن عمومی در github.com یا gitlab.com رو بررسی کنی. برنامه حداکثر ۵۰۰ فایل پشتیبانی‌شده با مجموع حجم ۲ مگابایت رو به شکل خط‌های جدید برای بررسی می‌فرسته. اول مطمئن شو اطلاعات محرمانه توی فایل‌ها نیست. فایل‌های پوشه تغییر نمی‌کنن.
- در بخش بررسی و انتشار، کامنت‌ها رو با شدت، میزان اطمینان، فایل، متخصص یا وضعیت فیلتر کن. می‌تونی موارد بحرانی و مهم رو یکجا انتخاب کنی. تغییر آستانه فقط انتخاب‌های خودکار رو عوض می‌کنه. ویرایش‌ها و انتخاب‌های دستی هر گزارش جدا توی همین مرورگر می‌مونن. بازخورد منفی تیک کامنت رو برمی‌داره. کامنت‌های تیک‌خورده حتی اگه فیلتر پنهانشون کنه ارسال می‌شن. اگه مورد بحرانی جا بمونه، هشدار می‌گیری. اگه تغییرات کد عوض شد، دوباره بررسی کن. نتیجهٔ هر ارسال رو ببین و فقط موارد ناموفق انتخاب‌شده رو دوباره بفرست.
- 🩹 برای هر یافته می‌تونی ازش بخوای یه نسخه‌ی اصلاح‌شده‌ی کد پیشنهاد بده و اگه خواستی، با تأیید خودت مستقیم روی برنچ MR کامیتش کنه.
- 🔎 می‌تونی کل یه برنچ رو با همون قانون‌های رایگان اسکن کنی.

**تیم و پروژه‌ها**
- 📁 هر پروژه می‌تونه راهنمای مخصوص خودش رو داشته باشه و هر ریویوکننده فقط بخشی رو می‌گیره که به کارش میاد.
- 🧩 توی تب **Skills & Rules** مدیر پروژه می‌تونه ریویوکننده‌ها و قانون‌ها رو برای پروژه‌ش روشن و خاموش کنه و به هر ریویوکننده دستور اضافه بده. ریویوکننده‌ی امنیت و قانون‌های امنیتی برای کل پروژه خاموش نمی‌شن.
- 🔐 کاربر و نقش داره: بار اول یه حساب مدیر می‌سازی، بعد برای هر نفر و هر پروژه سطح دسترسی تعیین می‌کنی.
- 🔑 توکن‌های گیت‌لب و گیت‌هابت رمزنگاری‌شده ذخیره می‌شن و هیچ‌وقت از API بیرون نمی‌آن.
- 📊 می‌تونی به هر MR از ۰ تا ۱۰ نمره بدی (سیستم فقط بعد از ریویوی کامل هوش مصنوعی با پوشش متخصص‌ها نمره پیشنهاد می‌ده)، میانگین هر توسعه‌دهنده رو ببینی و حتی تخمین بزنی MR با هوش مصنوعی نوشته شده یا نه.

**هزینه**
- 🔌 با هر سرویسی کار می‌کنه: Gemini، OpenAI، Anthropic، OpenRouter، DeepSeek، Azure، آوال‌ای (Avalai)، Ollama روی سیستم خودت، یا هر Gateway سازگار با OpenAI.
- 🔀 می‌تونی چندتا سرویس رو با هم داشته باشی. هر ریویوکننده مدل مناسب خودش رو می‌گیره و اگه یه سرویس وسط کار خطا بده، کار می‌ره سراغ بعدی. اگه سرویس بگه «زیادی درخواست دادی»، صبر می‌کنه و دوباره امتحان می‌کنه.
- 💰 برای هر ریویو سقف توکن، دلار و زمان می‌ذاری و خودش ارزون‌ترین مدلی رو انتخاب می‌کنه که از پس کار برمیاد. اگه قیمت یه مدل معلوم نباشه، با یه نرخ محتاطانه حساب می‌شه و هزینه «تخمینی» نوشته می‌شه.

تغییرات هر نسخه توی [GitHub Releases](https://github.com/whossein/ai-platform-review/releases) هست (تاریخچه‌ی قدیمی‌تر توی [CHANGELOG.md](CHANGELOG.md)).

### دسترسی‌ها و تنظیمات سرور

برای استفاده از مدل واقعی، آدرس سرویس‌های مجاز و مدل‌های جایگزین رو توی `AI_REVIEW_LLM_ALLOWED_ORIGINS` روی سرور بذار و با کاما جدا کن. مثلاً `https://api.openai.com,http://localhost:11434`. اگه این گزینه رو نذاری، فقط مبدأ `AI_REVIEW_LLM_BASE_URL` سرور مجازه. اگه هیچ‌کدوم تنظیم نشده باشه، تماس با مدل واقعی و گرفتن لیست مدل‌ها بسته می‌مونه. تغییر مسیر هم مجاز نیست.

برای پروژه‌های ثبت‌شده، فقط مدیر سیستم می‌تونه کامنت منتشر کنه یا پیشنهاد رو کامیت کنه. این دو کار پیش‌فرض خاموشن. برای فعال کردنشون به‌ترتیب `AI_REVIEW_ALLOW_PUBLISH=true` و `AI_REVIEW_ALLOW_COMMIT=true` رو روی سرور بذار. تأیید خودکار علاوه بر مجوز انتشار، به `AI_REVIEW_ALLOW_APPROVE=true` و درخواست صریح `approveWhenClean: true` نیاز داره. برای گیت داخلی، آدرس `GITLAB_BASE_URL` یا `GITHUB_BASE_URL` رو روی سرور تنظیم کن تا توکن شخصی فقط به همون مبدأ بره.

فقط روی سیستم شخصی، مسیر یک مخزن رو توی `AI_REVIEW_LOCAL_ROOT` بذار. این کار نوشتن محلی رو برای مدیر باز می‌کنه و سرور فقط روی همین کامپیوتر گوش می‌ده. اگه برنامه نتونه توکن‌ها رو با کلید فعلی باز کنه، بالا نمیاد. کلید اصلی و بکاپ داده‌ها رو با هم بازیابی کن.

### اجرای آزمایشی برای تیم

- دکمه‌های نوشتن با دسترسی حساب هماهنگن. تنظیمات، پیش‌نویس و تاریخچه‌ی هر حساب توی مرورگر جداست. داده‌های قدیمی سر جاشون می‌مونن و خودکار وارد حساب نمی‌شن. بعد از ارتقا، تنظیمات رو دوباره وارد کن. روی کامپیوتر مشترک برای هر نفر پروفایل مرورگر جدا بساز.
- هر سرور پیش‌فرض ۸ ریویوی هم‌زمان می‌پذیره. با `AI_REVIEW_MAX_ACTIVE_REVIEWS` عوضش کن. اگه ظرفیت پر شد، ۵ ثانیه بعد دوباره امتحان کن. مدیر می‌تونه آمار رو از `GET /api/admin/review-metrics` بگیره. آمار با ری‌استارت صفر می‌شه.
- قبل از هر درخواست ریویو، حتی موقع رفتن سراغ سرویس جایگزین، هزینه‌ی ورودی و خروجی تخمین زده می‌شه. سقف پیش‌فرض جواب ۴۰۹۶ توکنه و با بودجه‌ی باقی‌مونده کم می‌شه. پیش‌نمایش از قیمت‌های مرورگر استفاده می‌کنه. موقع اجرا نرخ سرور یا نرخ پیش‌فرض سرویس ملاکه، پس هزینه می‌تونه فرق کنه. برای سقف قطعی پرداخت، محدودیت رو توی خود سرویس هوش مصنوعی هم بذار.
- برای هر پوشه‌ی داده یک سرور اجرا کن. تغییر هر فایل بعد از ذخیره‌ی موفق دیده می‌شه. چند فایل با هم یک تراکنش نیستن. توی Docker مسیر `/app/.data` باید برای کاربر `node` قابل نوشتن باشه. وضعیت سرویس رو از `/api/health` ببین.
- برای بکاپ، سرور رو متوقف کن و کل پوشه‌ی `.data` رو با مجوزهای فایل‌ها کپی کن. کلید رمزنگاری اصلی و بکاپ رو امن نگه دار. برای بازیابی، داده‌ها رو با همون کلید توی پوشه‌ی خالی و محیط جدا بالا بیار. قبل از استفاده، حساب‌ها، دسترسی‌ها، تاریخچه، توکن‌ها و لاگ‌ها رو چک کن.

### چطوری راهش بندازم؟

فقط Node.js نسخه‌ی ۱۸ به بالا لازم داری. دستورها توی بخش [Quick start](#quick-start) هست. بعد از اجرا برو سراغ `http://localhost:4000`، حساب مدیر رو بساز و از قسمت **Settings** کلیدهای API و اتصال گیت رو وارد کن.

> **چندتا نکته:**
> - کامنت‌های ریویو به‌طور پیش‌فرض **فارسی** هستن. برای عوض کردنش، توی صفحه‌ی ریویو زبان رو انتخاب کن یا `AI_REVIEW_COMMENT_LANGUAGE` رو مثلاً روی `en` بذار.
> - اگه روی سرور واقعی نصبش می‌کنی، حتماً `CREDENTIAL_ENCRYPTION_KEY` رو تنظیم کن و از پوشه‌ی `.data` بکاپ بگیر.
> - رمز مدیر یادت رفت؟ سرور رو خاموش کن و `npm run reset-password` رو بزن.

</div>

---

## 📈 Stars & downloads

<p align="center">
  <a href="https://github.com/whossein/ai-platform-review/stargazers"><img alt="Star history" width="800" src="https://raw.githubusercontent.com/whossein/ai-platform-review/badges/stars.svg"></a>
  <a href="https://github.com/whossein/ai-platform-review/releases"><img alt="Installer downloads over time" width="800" src="https://raw.githubusercontent.com/whossein/ai-platform-review/badges/downloads.svg"></a>
</p>

---

## 📄 License

No license has been chosen yet. Until one is added, all rights are reserved by the author.
