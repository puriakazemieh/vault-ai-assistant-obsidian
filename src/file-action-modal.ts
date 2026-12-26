import { App, Modal, Notice, TFile, normalizePath } from "obsidian";
import type VaultAiMemoryPlugin from "./main";
import type { FileActionProposal } from "./types";

export interface DiffLine {
  type: "same" | "add" | "remove";
  text: string;
}

/**
 * Simple, deterministic line-by-line diff suitable for note preview modals.
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText.length === 0 ? [] : oldText.split(/\r?\n/);
  const newLines = newText.length === 0 ? [] : newText.split(/\r?\n/);

  const m = oldLines.length;
  const n = newLines.length;

  // Guard huge files with a fast positional fallback
  if (m * n > 200_000) {
    const result: DiffLine[] = [];
    for (const line of oldLines) result.push({ type: "remove", text: line });
    for (const line of newLines) result.push({ type: "add", text: line });
    return result;
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      diff.push({ type: "same", text: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ type: "remove", text: oldLines[i] });
      i++;
    } else {
      diff.push({ type: "add", text: newLines[j] });
      j++;
    }
  }
  while (i < m) diff.push({ type: "remove", text: oldLines[i++] });
  while (j < n) diff.push({ type: "add", text: newLines[j++] });
  return diff;
}

export function validateProposalPath(rawPath: string, excludedFolders = ""): { valid: boolean; normalizedPath?: string; error?: string } {
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (!trimmed) {
    return { valid: false, error: "مسیر فایل خالی است." };
  }
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("/")) {
    return { valid: false, error: "مسیر مطلق مجاز نیست." };
  }
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === ".." || seg === ".")) {
    return { valid: false, error: "مسیر شامل ارجاع غیرمجاز (.. یا .) است." };
  }
  if (segments.some((seg) => seg.startsWith("."))) {
    return { valid: false, error: "تغییر پوشه‌ها یا فایل‌های سیستمی مخفی مجاز نیست." };
  }
  if (/[<>:"|?*]/.test(trimmed)) {
    return { valid: false, error: "مسیر شامل نویسه‌های غیرمجاز است." };
  }

  let normalized = normalizePath(trimmed);
  if (!normalized.toLowerCase().endsWith(".md") && !normalized.toLowerCase().endsWith(".canvas")) {
    normalized += ".md";
  }

  const excluded = excludedFolders
    .split(",")
    .map((v) => normalizePath(v.trim()))
    .filter(Boolean);
  if (excluded.some((folder) => normalized === folder || normalized.startsWith(`${folder}/`))) {
    return { valid: false, error: `مسیر در پوشهٔ مستثنی‌شده قرار دارد: ${normalized}` };
  }

  return { valid: true, normalizedPath: normalized };
}

export interface ParsedProposalMatch {
  fullMatch: string;
  proposal: FileActionProposal;
}

/**
 * Extracts structured `file-action` JSON proposals and legacy `file-create` fenced blocks
 * WITHOUT applying them automatically.
 */
export function parseFileProposals(content: string): ParsedProposalMatch[] {
  const results: ParsedProposalMatch[] = [];

  // Structured JSON proposal blocks: ```file-action { ... } ```
  const jsonRegex = /```file-action\s*\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = jsonRegex.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const path = typeof rec.path === "string" ? rec.path : "";
        const opRaw = typeof rec.operation === "string" ? rec.operation : "create";
        const operation = opRaw === "modify" || opRaw === "delete" ? opRaw : "create";
        const body = typeof rec.content === "string" ? rec.content : "";
        const reason = typeof rec.reason === "string" ? rec.reason : undefined;
        if (path) {
          results.push({ fullMatch: match[0], proposal: { operation, path, content: body, reason } });
        }
      }
    } catch {
      // Ignore malformed JSON proposal blocks
    }
  }

  // Legacy fenced blocks: ```file-create\nFilename: ...\n...```
  const legacyRegex = /```file-create\s*\r?\nFilename:\s*(.+?)\r?\n([\s\S]*?)```/g;
  while ((match = legacyRegex.exec(content)) !== null) {
    results.push({
      fullMatch: match[0],
      proposal: {
        operation: "create",
        path: match[1].trim(),
        content: match[2].trim(),
        reason: "پیشنهاد ساخت/ویرایش فایل از پاسخ مدل"
      }
    });
  }

  return results;
}

export type FileActionOutcome = "applied" | "rejected" | "regenerate";

export class FileActionApprovalModal extends Modal {
  private resolved = false;

  constructor(
    app: App,
    private readonly plugin: VaultAiMemoryPlugin,
    private readonly proposal: FileActionProposal,
    private readonly onDone: (outcome: FileActionOutcome, finalPath?: string, error?: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    const lang = this.plugin.settings.language;
    contentEl.empty();
    contentEl.addClass("vault-ai-action-modal");

    const validation = validateProposalPath(this.proposal.path, this.plugin.settings.excludedFolders);
    const normalizedPath = validation.normalizedPath ?? this.proposal.path;
    const existing = validation.valid ? this.app.vault.getAbstractFileByPath(normalizedPath) : null;
    const isExistingFile = existing instanceof TFile;

    const effectiveOp = this.proposal.operation === "delete"
      ? "delete"
      : (isExistingFile ? "modify" : "create");

    contentEl.createEl("h2", {
      text: lang === "fa" ? "تأیید تغییر فایل" : "Review File Change"
    });

    const meta = contentEl.createDiv({ cls: "vault-ai-action-meta" });
    const badge = meta.createSpan({ cls: `vault-ai-badge vault-ai-badge--${effectiveOp}` });
    badge.setText(
      effectiveOp === "create"
        ? (lang === "fa" ? "ساخت فایل جدید" : "Create")
        : effectiveOp === "modify"
          ? (lang === "fa" ? "بازنویسی / ویرایش" : "Overwrite / Modify")
          : (lang === "fa" ? "حذف فایل" : "Delete")
    );
    meta.createEl("code", { text: normalizedPath });

    if (this.proposal.reason) {
      contentEl.createEl("p", { cls: "vault-ai-action-reason", text: this.proposal.reason });
    }

    if (!validation.valid) {
      contentEl.createDiv({
        cls: "vault-ai-error-box",
        text: validation.error || (lang === "fa" ? "مسیر نامعتبر است." : "Invalid path.")
      });
      const actions = contentEl.createDiv({ cls: "vault-ai-modal-actions" });
      actions.createEl("button", { text: lang === "fa" ? "رد کردن" : "Reject" }).addEventListener("click", () => {
        this.finish("rejected", normalizedPath, validation.error);
      });
      return;
    }

    const diffContainer = contentEl.createDiv({ cls: "vault-ai-diff-container" });
    void this.renderDiff(diffContainer, existing instanceof TFile ? existing : null, effectiveOp);

    const actions = contentEl.createDiv({ cls: "vault-ai-modal-actions" });
    const applyBtn = actions.createEl("button", {
      cls: "mod-cta",
      text: lang === "fa" ? "اعمال تغییر (Apply)" : "Apply"
    });
    const regenBtn = actions.createEl("button", {
      text: lang === "fa" ? "بازتولید (Regenerate)" : "Regenerate"
    });
    const rejectBtn = actions.createEl("button", {
      text: lang === "fa" ? "رد کردن (Reject)" : "Reject"
    });

    applyBtn.addEventListener("click", () => {
      void this.applyChange(normalizedPath, existing instanceof TFile ? existing : null, effectiveOp);
    });
    regenBtn.addEventListener("click", () => {
      this.finish("regenerate", normalizedPath);
    });
    rejectBtn.addEventListener("click", () => {
      this.plugin.store.addActionLog({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        operation: effectiveOp,
        path: normalizedPath,
        status: "rejected",
        reason: this.proposal.reason
      });
      this.finish("rejected", normalizedPath);
    });
  }

  private async renderDiff(container: HTMLElement, existing: TFile | null, effectiveOp: "create" | "modify" | "delete"): Promise<void> {
    const oldText = existing ? await this.app.vault.read(existing) : "";
    const newText = effectiveOp === "delete" ? "" : this.proposal.content;
    const lines = computeLineDiff(oldText, newText);

    if (lines.length === 0) {
      container.createDiv({ cls: "vault-ai-diff-empty", text: "محتوای فایل خالی است." });
      return;
    }

    const pre = container.createDiv({ cls: "vault-ai-diff-lines" });
    for (const line of lines.slice(0, 600)) {
      const row = pre.createDiv({ cls: `vault-ai-diff-line vault-ai-diff-line--${line.type}` });
      const prefix = line.type === "add" ? "+ " : line.type === "remove" ? "- " : "  ";
      row.setText(prefix + line.text);
    }
    if (lines.length > 600) {
      pre.createDiv({ cls: "vault-ai-diff-truncated", text: `... ${lines.length - 600} خط دیگر نمایش داده نشد.` });
    }
  }

  private async applyChange(normalizedPath: string, existing: TFile | null, effectiveOp: "create" | "modify" | "delete"): Promise<void> {
    try {
      if (effectiveOp === "delete") {
        if (existing) {
          await this.app.fileManager.trashFile(existing);
        }
      } else if (existing) {
        await this.app.vault.modify(existing, this.proposal.content);
      } else {
        const folder = normalizedPath.includes("/") ? normalizedPath.slice(0, normalizedPath.lastIndexOf("/")) : "";
        if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
          await this.app.vault.createFolder(folder);
        }
        await this.app.vault.create(normalizedPath, this.proposal.content);
      }

      this.plugin.store.addActionLog({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        operation: effectiveOp,
        path: normalizedPath,
        status: "applied",
        reason: this.proposal.reason
      });
      new Notice(`تغییر فایل اعمال شد: ${normalizedPath}`);
      this.finish("applied", normalizedPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.plugin.store.addActionLog({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        operation: effectiveOp,
        path: normalizedPath,
        status: "failed",
        reason: this.proposal.reason,
        error: msg
      });
      new Notice(`خطا در اعمال تغییر فایل: ${msg}`);
      this.finish("rejected", normalizedPath, msg);
    }
  }

  private finish(outcome: FileActionOutcome, finalPath?: string, error?: string): void {
    if (this.resolved) return;
    this.resolved = true;
    this.onDone(outcome, finalPath, error);
    this.close();
  }

  onClose(): void {
    if (!this.resolved) {
      this.resolved = true;
      this.onDone("rejected", this.proposal.path);
    }
    this.contentEl.empty();
  }
}
