# AI Vault Memory

<div dir="rtl">

**دستیار هوش مصنوعی محلی و حافظهٔ معنایی برای Obsidian**

افزونهٔ **AI Vault Memory** یادداشت‌های Markdown را به‌صورت محلی ایندکس می‌کند، مرتبط‌ترین بخش‌ها را با جست‌وجوی ترکیبی (BM25 + Embedding + Rerank اختیاری) بازیابی می‌کند و فقط درخواست و context لازم را به ارائه‌دهندهٔ سازگار با OpenAI که خودتان تنظیم کرده‌اید ارسال می‌کند.

[English documentation below ↓](#english)

## قابلیت‌ها

- **چت هوشمند با استریم استاندارد:** سازگار با OpenAI، OpenRouter، NaraRouter، Groq، LM Studio و سرویس‌های self-hosted (با fallback خودکار غیر-stream در موبایل).
- **RAG ترکیبی و حافظهٔ محلی:** نرمال‌سازی فارسی، امتیازدهی BM25، cache افزایشی embedding بر اساس hash، ترکیب RRF و پشتیبانی اختیاری از `/v1/rerank`.
- **تغییر امن فایل (Human-in-the-loop):** پیشنهادهای `file-action` / `file-create` بدون تأیید کاربر اعمال نمی‌شوند؛ قبل از نوشتن، diff خط‌به‌خط و دکمه‌های Apply / Reject / Regenerate نمایش داده می‌شود و تاریخچهٔ عملیات ثبت می‌گردد.
- **نوت‌های مرتبط و جست‌وجوی معنایی:** تب‌های مجزا برای نوت‌های مرتبط با یادداشت فعال (با امکان مخفی/بازگردانی) و جست‌وجوی معنایی مستقل با drag-and-drop لینک `[[path#heading]]`.
- **ویرایش Inline با پیش‌نمایش Diff:** دکمه‌های آماده (خلاصه، بازنویسی، گسترش، ساده‌سازی، اصلاح نگارش، ترجمه، تبدیل به task) با پیش‌نمایش قبل از جایگزینی.
- **پروفایل‌ها و دستورات فارسی:** پروفایل‌های پیش‌فرض (پژوهشگر، ویراستار، خلاصه‌ساز جلسه، برنامه‌ریز، منتقد)، متغیرهای `{{selection}}`، `{{active_note}}`، `{{linked_notes}}`، `{{date}}` و override از طریق frontmatter (`ai-profile`, `ai-model`, `ai-context-folders`).
- **خروجی گفتگو به Markdown:** ذخیرهٔ چت همراه با frontmatter مدل، توکن‌ها، هزینهٔ تقریبی و منابع.
- **جست‌وجوی وب اختیاری (Opt-in):** دکمهٔ صریح وب با پشتیبانی `:online` و جداکردن واضح منابع وب از منابع vault.
- **دستیارهای پیشرفته:** پیشنهاد frontmatter و تسک با پیش‌نمایش YAML، گزارش روزانه/هفتگی (Digest)، بلوک `ai-context-pack`، تولید تصویر کاور، استخراج متن از تصویر (opt-in)، ساخت `.canvas` از یادداشت، خروجی تسک‌ها برای Bases و اجرای workflow سه‌مرحله‌ای با تأیید کاربر.
- **مدیریت مدل و هزینه:** presetهای `Fast / Balanced / Deep`، `fallbackModels` برای خطاهای `429`/`503`، `reasoning_effort` و ثبت آمار مصرف.

## نصب

### از بخش Community plugins
پس از تأیید در مخزن رسمی، از **Settings → Community plugins** عبارت **AI Vault Memory** را جست‌وجو، نصب و فعال کنید.

### نصب دستی از GitHub
1. فایل‌های `main.js`، `manifest.json` و `styles.css` را از آخرین release دانلود کنید.
2. در vault خود پوشهٔ زیر را بسازید:
   ```text
   <vault>/.obsidian/plugins/vault-ai-chat/
   ```
3. هر سه فایل را در این پوشه کپی کنید.
4. Obsidian را reload کرده و افزونه را فعال کنید.

## راه‌اندازی و استفاده
1. آیکون **AI Vault Memory** را از نوار کناری یا Command Palette باز کنید.
2. در تنظیمات افزونه، `API Base URL`، `API Key` و مدل چت را وارد کنید.
3. گزینهٔ **بازسازی کامل ایندکس** را اجرا کنید.
4. در چت سؤال بپرسید، از تب **نوت‌های مرتبط** یا **جست‌وجوی معنایی** استفاده کنید، یا فرمان‌های Command Palette را اجرا نمایید.

## حریم خصوصی و امنیت
- ایندکس، chunkها، تاریخچهٔ گفتگو و گزارش عملیات به‌صورت محلی ذخیره می‌شوند.
- در صورت در دسترس بودن **Secret Storage / Keychain** در Obsidian، کلید API در آن ذخیره می‌شود.
- هیچ فایلی بدون نمایش diff و تأیید صریح کاربر ایجاد، بازنویسی یا حذف نمی‌شود.
- embedding ابری و جست‌وجوی وب کاملاً اختیاری (opt-in) هستند.
- افزونه هیچ‌گونه telemetry، تبلیغات یا سرویس پرداخت داخلی ندارد.

</div>

---

<a id="english"></a>

## English

Local vault memory, hybrid RAG, and context-aware AI assistant for Obsidian.

**AI Vault Memory** indexes Markdown notes locally, retrieves relevant passages using hybrid search (BM25 + optional Embeddings + Rerank), and sends only the request and selected context to the OpenAI-compatible provider you configure.

### Features

- **Streaming chat (OpenAI-compatible):** Works with OpenAI, OpenRouter, NaraRouter, Groq, LM Studio, and self-hosted endpoints (with automatic non-streaming fallback on mobile).
- **Hybrid RAG & local memory:** Persian text normalization, BM25 ranking, hash-based incremental embedding cache, Reciprocal Rank Fusion (RRF), and optional `/v1/rerank`.
- **Human-in-the-loop file actions:** `file-action` / `file-create` proposals never overwrite files automatically. Every change goes through a path-validated diff modal with **Apply / Reject / Regenerate** and an audit log.
- **Related Notes & Semantic Lookup:** Dedicated sidebar tabs for active-note recommendations (with hide/unhide) and standalone semantic/hybrid lookup with drag-and-drop `[[path#heading]]` links.
- **Inline editing with diff preview:** Preset actions (summarize, rewrite, expand, simplify, proofread, translate, convert to tasks) shown as a diff before applying or inserting below.
- **Profiles, templates & frontmatter overrides:** Built-in Persian profiles, variable interpolation (`{{selection}}`, `{{active_note}}`, `{{linked_notes}}`, `{{date}}`), and frontmatter overrides (`ai-profile`, `ai-model`, `ai-context-folders`).
- **Conversation export:** Save chat sessions to Markdown with model, token usage, estimated cost, and linked vault citations in frontmatter.
- **Opt-in web research:** Explicit web toggle supporting `:online` / web plugin mode with web sources displayed separately from vault citations.
- **Workflows & Obsidian structure helpers:** Frontmatter & task assistant with YAML preview, daily/weekly digests, `ai-context-pack` blocks, cover image generation, opt-in image OCR, `.canvas` map generation, Bases-ready task table export, and a 3-step staged workflow runner.
- **Model presets & resiliency:** `Fast / Balanced / Deep` presets, `fallbackModels` with exponential backoff on `429`/`503`, `reasoning_effort`, and usage/cost logging.

### Install

#### From Community plugins
Once listed, open **Settings → Community plugins**, search for **AI Vault Memory**, then install and enable it.

#### Manually from GitHub
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest GitHub release.
2. Create this folder in your vault:
   ```text
   <vault>/.obsidian/plugins/vault-ai-chat/
   ```
3. Copy the three files into that folder.
4. Reload Obsidian and enable **AI Vault Memory** in **Settings → Community plugins**.

### Setup and use
1. Open **AI Vault Memory** from the ribbon icon or Command Palette.
2. Configure your API base URL, API key, and chat model in plugin settings.
3. Run **Rebuild vault memory index**.
4. Ask questions in chat, explore **Related Notes** / **Lookup**, or run assistant commands from the Command Palette.

### Privacy and network use
- The index, note chunks, chat history, and action audit log stay local in Obsidian plugin data.
- When Obsidian **Secret Storage / Keychain** is available, your API key is stored there instead of plain `data.json`.
- No vault file is created, modified, or deleted without a diff preview and explicit user approval.
- Cloud embeddings, rerank, image OCR, and web search are strictly opt-in.
- The plugin has no built-in telemetry, advertising, or payment service.

### Development

```powershell
npm install
npm run build
node --test tests/core.test.mjs
npm run lint
```

Release assets are `main.js`, `manifest.json`, and `styles.css`. Create a GitHub release with a tag matching `manifest.json` and attach those three files.

### License

Licensed under the [MIT License](./LICENSE).
