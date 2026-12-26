import { App, Modal, Notice, Setting, TFile, normalizePath } from "obsidian";
import type VaultAiMemoryPlugin from "./main";
import { FileActionApprovalModal } from "./file-action-modal";

interface SuggestedMetadata {
  type?: string;
  project?: string;
  status?: string;
  tags?: string[];
  tasks?: string[];
  confidence?: number;
}

/**
 * P2 #11: Frontmatter & Task Assistant with YAML preview and explicit user approval.
 */
export async function runFrontmatterAssistant(plugin: VaultAiMemoryPlugin): Promise<void> {
  const file = plugin.app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("یک فایل Markdown فعال کنید.");
    return;
  }

  new Notice("در حال تحلیل یادداشت برای پیشنهاد frontmatter و تسک‌ها...");
  const content = await plugin.app.vault.read(file);

  const system = `Analyze the Obsidian note and respond ONLY with a valid JSON object (no markdown fences) matching this schema:
{
  "type": "note|meeting|project|reference|idea",
  "project": "optional project name",
  "status": "draft|active|done|archived",
  "tags": ["tag1", "tag2"],
  "tasks": ["actionable task 1"],
  "confidence": 0.0
}`;

  try {
    const res = await plugin.client.chatDetailed(system, content.slice(0, 10000), { temperature: 0.1 });
    const cleanJson = res.content.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
    const suggested = JSON.parse(cleanJson) as SuggestedMetadata;
    new FrontmatterPreviewModal(plugin.app, plugin, file, suggested).open();
  } catch (err) {
    new Notice(`خطا در پیشنهاد frontmatter: ${err instanceof Error ? err.message : String(err)}`);
  }
}

class FrontmatterPreviewModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: VaultAiMemoryPlugin,
    private readonly file: TFile,
    private readonly suggested: SuggestedMetadata
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "پیش‌نمایش frontmatter و taskهای پیشنهادی" });
    contentEl.createEl("p", {
      cls: "vault-ai-muted",
      text: `فایل: ${this.file.path} | اطمینان: ${Math.round((this.suggested.confidence ?? 0.7) * 100)}%`
    });

    const yamlLines = [
      "---",
      ...(this.suggested.type ? [`type: ${this.suggested.type}`] : []),
      ...(this.suggested.project ? [`project: ${this.suggested.project}`] : []),
      ...(this.suggested.status ? [`status: ${this.suggested.status}`] : []),
      ...(this.suggested.tags?.length ? [`tags: [${this.suggested.tags.join(", ")}]`] : []),
      "---"
    ];
    contentEl.createEl("pre", { cls: "vault-ai-code-preview", text: yamlLines.join("\n") });

    const tasks = this.suggested.tasks ?? [];
    if (tasks.length > 0) {
      contentEl.createEl("h4", { text: "تسک‌های پیشنهادی:" });
      const ul = contentEl.createEl("ul");
      for (const task of tasks) ul.createEl("li", { text: `- [ ] ${task}` });
    }

    const actions = contentEl.createDiv({ cls: "vault-ai-modal-actions" });
    actions.createEl("button", { cls: "mod-cta", text: "اعمال تغییرات" }).addEventListener("click", () => {
      void this.apply();
    });
    actions.createEl("button", { text: "انصراف" }).addEventListener("click", () => this.close());
  }

  private async apply(): Promise<void> {
    await this.app.fileManager.processFrontMatter(this.file, (fm: Record<string, unknown>) => {
      if (this.suggested.type && !fm.type) fm.type = this.suggested.type;
      if (this.suggested.project && !fm.project) fm.project = this.suggested.project;
      if (this.suggested.status && !fm.status) fm.status = this.suggested.status;
      if (this.suggested.tags?.length) {
        const existing = Array.isArray(fm.tags) ? fm.tags.map(String) : [];
        fm.tags = [...new Set([...existing, ...this.suggested.tags])];
      }
    });

    if (this.suggested.tasks?.length) {
      const taskBlock = `\n\n## تسک‌های استخراج‌شده\n${this.suggested.tasks.map((t) => `- [ ] ${t}`).join("\n")}\n`;
      await this.app.vault.append(this.file, taskBlock);
    }

    this.plugin.store.addActionLog({
      id: `${Date.now()}`,
      timestamp: Date.now(),
      operation: "modify",
      path: this.file.path,
      status: "applied",
      reason: "Frontmatter & Task Assistant"
    });
    new Notice("Frontmatter و تسک‌ها با موفقیت اعمال شدند.");
    this.close();
  }
}

/**
 * P2 #11: Daily / Weekly Digest of recently modified notes.
 */
export async function runDigest(plugin: VaultAiMemoryPlugin, days: number): Promise<void> {
  const cutoff = Date.now() - days * 86_400_000;
  const recent = plugin.app.vault
    .getMarkdownFiles()
    .filter((f) => plugin.store.isIncluded(f) && f.stat.mtime >= cutoff)
    .sort((a, b) => b.stat.mtime - a.stat.mtime)
    .slice(0, 20);

  if (recent.length === 0) {
    new Notice(`در ${days} روز گذشته یادداشت تغییریافته‌ای پیدا نشد.`);
    return;
  }

  new Notice(`در حال تهیه گزارش ${days === 1 ? "روزانه" : "هفتگی"} از ${recent.length} یادداشت...`);
  const snippets: string[] = [];
  for (const file of recent) {
    const text = (await plugin.app.vault.read(file)).slice(0, 800);
    snippets.push(`### [[${file.path}]]\n${text}`);
  }

  const label = days === 1 ? "روزانه" : "هفتگی";
  const system = `شما دستیار مرور دانش شخصی هستید. یک گزارش ${label} فارسی و ساختاریافته بسازید شامل: ۱) موضوعات اصلی، ۲) پیشرفت‌ها و تصمیم‌ها، ۳) تسک‌های باز، ۴) پیشنهاد گام بعدی. به نوت‌ها با [[مسیر]] ارجاع دهید.`;
  try {
    const res = await plugin.client.chatDetailed(system, snippets.join("\n\n"));
    const dateStr = new Date().toISOString().slice(0, 10);
    const folder = normalizePath(plugin.settings.conversationsFolder.trim() || "AI Conversations");
    const targetPath = normalizePath(`${folder}/Digest-${days}d-${dateStr}.md`);
    new FileActionApprovalModal(
      plugin.app,
      plugin,
      {
        operation: "create",
        path: targetPath,
        content: `---\ntype: digest\nperiod_days: ${days}\ndate: ${dateStr}\n---\n\n${res.content}`,
        reason: `گزارش ${label} از ${recent.length} یادداشت`
      },
      () => {}
    ).open();
  } catch (err) {
    new Notice(`خطا در ساخت گزارش: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * P3: Generate a cover image and save it in assetsFolder (with confirmation).
 */
export function openCoverImageModal(plugin: VaultAiMemoryPlugin): void {
  const modal = new PromptInputModal(
    plugin.app,
    "تولید تصویر کاور (Cover Image)",
    "توصیف تصویر مورد نظر را بنویسید...",
    async (prompt) => {
      new Notice("در حال تولید تصویر...");
      try {
        const result = await plugin.client.generateImage(prompt);
        const folder = normalizePath(plugin.settings.assetsFolder.trim() || "AI Assets");
        if (!plugin.app.vault.getAbstractFileByPath(folder)) {
          await plugin.app.vault.createFolder(folder);
        }
        const filename = normalizePath(`${folder}/cover-${Date.now()}.png`);
        if (result.b64) {
          const binary = Uint8Array.from(atob(result.b64), (c) => c.charCodeAt(0));
          await plugin.app.vault.createBinary(filename, binary.buffer);
          const active = plugin.app.workspace.getActiveFile();
          if (active && active.extension === "md") {
            await plugin.app.vault.append(active, `\n\n![[${filename}]]\n`);
          }
          new Notice(`تصویر ذخیره شد: ${filename}`);
        } else if (result.url) {
          const active = plugin.app.workspace.getActiveFile();
          if (active && active.extension === "md") {
            await plugin.app.vault.append(active, `\n\n![Cover](${result.url})\n`);
          }
          new Notice("لینک تصویر به یادداشت فعال اضافه شد.");
        }
      } catch (err) {
        new Notice(`خطا در تولید تصویر: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  );
  modal.open();
}

/**
 * P3: Opt-in image text extraction via vision model with explicit privacy warning.
 */
export function openExtractMediaTextModal(plugin: VaultAiMemoryPlugin): void {
  const modal = new Modal(plugin.app);
  const { contentEl } = modal;
  contentEl.createEl("h2", { text: "استخراج متن از تصویر (opt-in)" });
  contentEl.createDiv({
    cls: "vault-ai-warning-box",
    text: "هشدار حریم خصوصی: فایل انتخاب‌شده برای استخراج متن به provider تنظیم‌شده ارسال می‌شود."
  });

  const fileInput = contentEl.createEl("input", { type: "file" });
  fileInput.accept = "image/*";

  const statusEl = contentEl.createDiv({ cls: "vault-ai-muted" });
  const actions = contentEl.createDiv({ cls: "vault-ai-modal-actions" });
  actions.createEl("button", { cls: "mod-cta", text: "ارسال و استخراج متن" }).addEventListener("click", () => {
    const file = fileInput.files?.[0];
    if (!file) {
      new Notice("ابتدا یک تصویر انتخاب کنید.");
      return;
    }
    statusEl.setText("در حال استخراج...");
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const raw = reader.result;
        if (typeof raw !== "string") throw new Error("Could not read image as data URL.");
        const extracted = await plugin.client.extractFromImage(
          raw,
          "Extract all readable text faithfully in Markdown preserving structure and language (Persian/English)."
        );
        const targetPath = normalizePath(`${plugin.settings.conversationsFolder || "AI Conversations"}/OCR-${Date.now()}.md`);
        modal.close();
        new FileActionApprovalModal(
          plugin.app,
          plugin,
          { operation: "create", path: targetPath, content: extracted, reason: `استخراج متن از ${file.name}` },
          () => {}
        ).open();
      } catch (err) {
        statusEl.setText(`خطا: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    reader.readAsDataURL(file);
  });
  actions.createEl("button", { text: "انصراف" }).addEventListener("click", () => modal.close());
  modal.open();
}

/**
 * P3: Create an Obsidian `.canvas` project map from the active note (with approval).
 */
export async function generateCanvasFromActiveNote(plugin: VaultAiMemoryPlugin): Promise<void> {
  const file = plugin.app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("یک فایل Markdown فعال کنید.");
    return;
  }

  new Notice("در حال ساخت نقشهٔ canvas...");
  const content = await plugin.app.vault.read(file);
  const system = `Extract a concise concept/project map from the note and output ONLY valid JSON (no markdown fences) with this structure:
{
  "nodes": [{ "id": "n1", "text": "Title", "x": 0, "y": 0 }],
  "edges": [{ "from": "n1", "to": "n2", "label": "optional" }]
}
Keep 4-10 nodes laid out cleanly without overlapping (width ~260, height ~120).`;

  try {
    const res = await plugin.client.chatDetailed(system, content.slice(0, 10000), { temperature: 0.2 });
    const clean = res.content.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
    const parsed = JSON.parse(clean) as {
      nodes: Array<{ id: string; text: string; x?: number; y?: number }>;
      edges: Array<{ from: string; to: string; label?: string }>;
    };

    const canvasObj = {
      nodes: (parsed.nodes ?? []).map((n, idx) => ({
        id: n.id || `n${idx}`,
        type: "text",
        text: n.text || "",
        x: typeof n.x === "number" ? n.x : (idx % 3) * 320,
        y: typeof n.y === "number" ? n.y : Math.floor(idx / 3) * 180,
        width: 260,
        height: 120
      })),
      edges: (parsed.edges ?? []).map((e, idx) => ({
        id: `e${idx}`,
        fromNode: e.from,
        fromSide: "right",
        toNode: e.to,
        toSide: "left",
        label: e.label ?? ""
      }))
    };

    const targetPath = normalizePath(file.path.replace(/\.md$/i, ".canvas"));
    new FileActionApprovalModal(
      plugin.app,
      plugin,
      {
        operation: "create",
        path: targetPath,
        content: JSON.stringify(canvasObj, null, 2),
        reason: `ساخت Canvas از یادداشت ${file.basename}`
      },
      () => {}
    ).open();
  } catch (err) {
    new Notice(`خطا در ساخت Canvas: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * P3: Export structured project/tasks table compatible with Obsidian Bases / Markdown.
 */
export async function exportTasksForBases(plugin: VaultAiMemoryPlugin): Promise<void> {
  const file = plugin.app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("یک فایل Markdown فعال کنید.");
    return;
  }

  const content = await plugin.app.vault.read(file);
  const taskRegex = /^[-*]\s+\[([ xX])\]\s+(.+)$/gm;
  const rows: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = taskRegex.exec(content)) !== null) {
    const status = match[1].trim() ? "done" : "open";
    const text = match[2].trim().replace(/\|/g, "\\|");
    rows.push(`| ${text} | ${status} | [[${file.path}]] |`);
  }

  if (rows.length === 0) {
    new Notice("تسکی در این یادداشت پیدا نشد.");
    return;
  }

  const md = [
    "---",
    "type: bases-export",
    `source: "[[${file.path}]]"`,
    `date: ${new Date().toISOString().slice(0, 10)}`,
    "---",
    "",
    "| Task | Status | Source |",
    "| --- | --- | --- |",
    ...rows,
    ""
  ].join("\n");

  const targetPath = normalizePath(`${plugin.settings.conversationsFolder || "AI Conversations"}/Tasks-${file.basename}.md`);
  new FileActionApprovalModal(
    plugin.app,
    plugin,
    { operation: "create", path: targetPath, content: md, reason: "خروجی ساختاریافتهٔ تسک‌ها برای Bases" },
    () => {}
  ).open();
}

/**
 * P3: Staged multi-step workflow runner with human-in-the-loop confirmation at each step.
 */
export async function runStagedWorkflow(plugin: VaultAiMemoryPlugin): Promise<void> {
  const file = plugin.app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("یک فایل Markdown فعال کنید.");
    return;
  }
  const sourceText = await plugin.app.vault.read(file);
  const steps = [
    { name: "۱. خلاصه و نکات کلیدی", prompt: "نکات کلیدی و خلاصهٔ اجرایی این یادداشت را استخراج کن." },
    { name: "۲. شناسایی شکاف‌ها و سؤالات باز", prompt: "بر اساس خلاصه، شکاف‌های اطلاعاتی و پرسش‌های باز را مشخص کن." },
    { name: "۳. برنامهٔ اقدام (Action Plan)", prompt: "یک چک‌لیست تسک‌های عملیاتی اولویت‌بندی‌شده بساز." }
  ];

  let accumulated = "";
  for (const step of steps) {
    const approved = await confirmStepModal(plugin.app, `اجرای مرحله: ${step.name}`, step.prompt);
    if (!approved) {
      new Notice("اجرای workflow متوقف شد.");
      return;
    }
    try {
      const res = await plugin.client.chatDetailed(
        "شما یک دستیار تحلیل مرحله‌به‌مرحله فارسی هستید. پاسخ دقیق و ساختاریافته بدهید.",
        `${step.prompt}\n\nSOURCE:\n${sourceText.slice(0, 8000)}\n\nPREVIOUS OUTPUT:\n${accumulated.slice(0, 4000)}`
      );
      accumulated += `\n\n## ${step.name}\n\n${res.content}`;
    } catch (err) {
      new Notice(`خطا در مرحله ${step.name}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }

  const targetPath = normalizePath(`${plugin.settings.conversationsFolder || "AI Conversations"}/Workflow-${file.basename}.md`);
  new FileActionApprovalModal(
    plugin.app,
    plugin,
    { operation: "create", path: targetPath, content: accumulated.trim(), reason: `خروجی workflow سه‌مرحله‌ای برای ${file.basename}` },
    () => {}
  ).open();
}

function confirmStepModal(app: App, title: string, desc: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const modal = new Modal(app);
    modal.contentEl.createEl("h3", { text: title });
    modal.contentEl.createEl("p", { text: desc });
    const row = modal.contentEl.createDiv({ cls: "vault-ai-modal-actions" });
    row.createEl("button", { cls: "mod-cta", text: "تأیید و اجرا" }).addEventListener("click", () => {
      done = true;
      resolve(true);
      modal.close();
    });
    row.createEl("button", { text: "توقف" }).addEventListener("click", () => {
      done = true;
      resolve(false);
      modal.close();
    });
    modal.onClose = () => {
      if (!done) resolve(false);
    };
    modal.open();
  });
}

/**
 * P0 #2: View audit history of all file proposals (applied/rejected/failed).
 */
export function openActionHistoryModal(plugin: VaultAiMemoryPlugin): void {
  const modal = new Modal(plugin.app);
  const { contentEl } = modal;
  contentEl.createEl("h2", { text: "تاریخچهٔ عملیات فایل" });
  const logs = plugin.store.getActionLogs();
  if (logs.length === 0) {
    contentEl.createEl("p", { cls: "vault-ai-muted", text: "هنوز عملیاتی ثبت نشده است." });
  } else {
    for (const log of logs.slice(0, 50)) {
      const row = contentEl.createDiv({ cls: "vault-ai-log-row" });
      const badge = row.createSpan({ cls: `vault-ai-badge vault-ai-badge--${log.status}` });
      badge.setText(log.status);
      row.createSpan({ text: ` ${log.operation} → ${log.path}` });
      const time = new Date(log.timestamp).toLocaleString("fa-IR");
      row.createEl("small", { cls: "vault-ai-muted", text: ` (${time})${log.error ? ` — ${log.error}` : ""}` });
    }
  }
  modal.open();
}

/**
 * P2 #12: Insert a Context Pack code block in the active note.
 */
export function insertContextPackBlock(plugin: VaultAiMemoryPlugin): void {
  const file = plugin.app.workspace.getActiveFile();
  if (!file) {
    new Notice("یک یادداشت فعال کنید.");
    return;
  }
  const modal = new PromptInputModal(
    plugin.app,
    "ساخت Context Pack",
    "نام بستهٔ context را وارد کنید (مثلاً: آماده‌سازی جلسه)",
    async (name) => {
      const pack = {
        id: `pack-${Date.now()}`,
        name,
        description: `Context pack for ${file.basename}`,
        paths: [file.path],
        query: "",
        instructions: ""
      };
      plugin.settings.contextPacks = [...plugin.settings.contextPacks, pack];
      await plugin.saveSettings();
      const block = `\n\`\`\`ai-context-pack\n${JSON.stringify(pack, null, 2)}\n\`\`\`\n`;
      await plugin.app.vault.append(file, block);
      new Notice(`Context Pack «${name}» ساخته و درج شد.`);
    }
  );
  modal.open();
}

class PromptInputModal extends Modal {
  private value = "";

  constructor(
    app: App,
    private readonly titleText: string,
    private readonly placeholder: string,
    private readonly onSubmit: (value: string) => void | Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: this.titleText });
    new Setting(contentEl).addText((text) => {
      text.setPlaceholder(this.placeholder).onChange((v) => { this.value = v; });
      text.inputEl.addClass("vault-ai-full-width");
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const v = this.value.trim();
          if (v) {
            this.close();
            void this.onSubmit(v);
          }
        }
      });
      window.setTimeout(() => text.inputEl.focus(), 50);
    });
    const row = contentEl.createDiv({ cls: "vault-ai-modal-actions" });
    row.createEl("button", { cls: "mod-cta", text: "تأیید" }).addEventListener("click", () => {
      const v = this.value.trim();
      if (!v) return;
      this.close();
      void this.onSubmit(v);
    });
  }
}
