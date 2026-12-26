import { App, Editor, Modal, Notice, Setting } from "obsidian";
import type VaultAiMemoryPlugin from "./main";
import { t } from "./i18n";
import { computeLineDiff } from "./file-action-modal";
import { getFrontmatterOverrides, interpolatePromptTemplate, resolveActiveProfile } from "./profiles";

export class InlineAiModal extends Modal {
  private instruction = "";
  private generatedText = "";
  private submitButton: HTMLButtonElement | null = null;
  private abortController: AbortController | null = null;
  private previewContainer: HTMLElement | null = null;
  private selectedProfileId = "";

  constructor(
    app: App,
    private readonly plugin: VaultAiMemoryPlugin,
    private readonly editor: Editor,
    private readonly selectedText: string
  ) {
    super(app);
    const activeFile = app.workspace.getActiveFile();
    const overrides = getFrontmatterOverrides(app, activeFile);
    this.selectedProfileId = overrides.profileId || plugin.settings.activeProfileId;
  }

  onOpen(): void {
    const { contentEl } = this;
    const lang = this.plugin.settings.language;
    contentEl.empty();
    contentEl.addClass("vault-ai-inline-modal");

    contentEl.createEl("h2", { text: t("inline.modal.title", lang) });

    // Quick preset command chips
    const chips = contentEl.createDiv({ cls: "vault-ai-chip-row" });
    for (const cmd of this.plugin.settings.commands) {
      const btn = chips.createEl("button", { cls: "vault-ai-chip-btn", text: cmd.name });
      btn.addEventListener("click", () => {
        this.instruction = cmd.prompt;
        const input = contentEl.querySelector<HTMLTextAreaElement>(".vault-ai-inline-input");
        if (input) input.value = cmd.name;
        void this.generate(cmd.prompt);
      });
    }

    // Profile selector (respects frontmatter override)
    new Setting(contentEl)
      .setName(lang === "fa" ? "پروفایل / لحن" : "Profile / Tone")
      .addDropdown((dd) => {
        for (const profile of this.plugin.settings.profiles) {
          dd.addOption(profile.id, profile.name);
        }
        dd.setValue(this.selectedProfileId).onChange((val) => {
          this.selectedProfileId = val;
        });
      });

    // Instruction input
    const textarea = contentEl.createEl("textarea", {
      cls: "vault-ai-inline-input",
      placeholder: t("inline.modal.placeholder", lang)
    });
    textarea.rows = 3;
    textarea.addEventListener("input", () => {
      this.instruction = textarea.value;
    });
    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void this.generate();
      }
    });
    window.setTimeout(() => textarea.focus(), 50);

    const actions = contentEl.createDiv({ cls: "vault-ai-modal-actions" });
    this.submitButton = actions.createEl("button", {
      cls: "mod-cta",
      text: lang === "fa" ? "تولید پیش‌نمایش" : "Generate Preview"
    });
    this.submitButton.addEventListener("click", () => { void this.generate(); });

    this.previewContainer = contentEl.createDiv({ cls: "vault-ai-inline-preview" });
  }

  onClose(): void {
    if (this.abortController) {
      this.abortController.abort();
    }
    this.contentEl.empty();
  }

  private async generate(templateOverride?: string): Promise<void> {
    const rawInstruction = (templateOverride ?? this.instruction).trim();
    if (!rawInstruction) return;
    if (this.submitButton?.disabled) return;

    const lang = this.plugin.settings.language;
    const activeFile = this.app.workspace.getActiveFile();
    const overrides = getFrontmatterOverrides(this.app, activeFile);
    const profile = resolveActiveProfile(this.plugin.settings, this.selectedProfileId);

    const interpolated = interpolatePromptTemplate(rawInstruction, {
      selection: this.selectedText,
      title: activeFile?.basename ?? ""
    });

    if (this.submitButton) {
      this.submitButton.disabled = true;
      this.submitButton.setText(lang === "fa" ? "در حال پردازش..." : "Processing...");
    }

    if (this.previewContainer) {
      this.previewContainer.empty();
      this.previewContainer.createDiv({ cls: "vault-ai-muted", text: lang === "fa" ? "در حال تولید پیشنهاد..." : "Generating suggestion..." });
    }

    try {
      const systemPrompt = `${profile.systemPrompt}\n\nAct as an editor. Output ONLY the final modified text without preamble or markdown fences wrapping the whole response.`;
      const userPrompt = rawInstruction.includes("{{selection}}")
        ? interpolated
        : `INSTRUCTION:\n${interpolated}\n\nSELECTED TEXT:\n${this.selectedText.slice(0, 12000) || "None"}`;

      this.abortController = new AbortController();
      const response = await this.plugin.client.chatDetailed(systemPrompt, userPrompt, {
        modelOverride: overrides.model || profile.model,
        temperature: profile.temperature ?? 0.2,
        signal: this.abortController.signal
      });
      this.generatedText = response.content.trim();
      this.renderDiffPreview();
    } catch (error) {
      if (error instanceof Error && error.message.includes("AbortError")) return;
      if (this.previewContainer) {
        this.previewContainer.empty();
        this.previewContainer.createDiv({
          cls: "vault-ai-error-box",
          text: `${lang === "fa" ? "خطا" : "Error"}: ${error instanceof Error ? error.message : String(error)}`
        });
      }
    } finally {
      if (this.submitButton) {
        this.submitButton.disabled = false;
        this.submitButton.setText(lang === "fa" ? "تولید مجدد" : "Regenerate");
      }
    }
  }

  private renderDiffPreview(): void {
    if (!this.previewContainer) return;
    const lang = this.plugin.settings.language;
    this.previewContainer.empty();

    this.previewContainer.createEl("h4", { text: lang === "fa" ? "پیش‌نمایش تغییرات (Diff)" : "Preview Changes (Diff)" });
    const diffBox = this.previewContainer.createDiv({ cls: "vault-ai-diff-container" });
    const lines = computeLineDiff(this.selectedText, this.generatedText);
    const list = diffBox.createDiv({ cls: "vault-ai-diff-lines" });
    for (const line of lines.slice(0, 400)) {
      const row = list.createDiv({ cls: `vault-ai-diff-line vault-ai-diff-line--${line.type}` });
      row.setText((line.type === "add" ? "+ " : line.type === "remove" ? "- " : "  ") + line.text);
    }

    const bar = this.previewContainer.createDiv({ cls: "vault-ai-modal-actions" });

    bar.createEl("button", {
      cls: "mod-cta",
      text: lang === "fa" ? "جایگزینی انتخاب (Replace)" : "Replace selection"
    }).addEventListener("click", () => {
      this.editor.replaceSelection(this.generatedText);
      this.close();
    });

    bar.createEl("button", {
      text: lang === "fa" ? "درج در پایین (Insert below)" : "Insert below"
    }).addEventListener("click", () => {
      const cursor = this.editor.getCursor("to");
      this.editor.replaceRange(`\n\n${this.generatedText}`, cursor);
      this.close();
    });

    bar.createEl("button", {
      text: lang === "fa" ? "کپی (Copy)" : "Copy"
    }).addEventListener("click", () => {
      void navigator.clipboard.writeText(this.generatedText).then(() => {
        new Notice(lang === "fa" ? "کپی شد." : "Copied.");
      });
    });

    bar.createEl("button", {
      text: lang === "fa" ? "بازتولید (Regenerate)" : "Regenerate"
    }).addEventListener("click", () => {
      void this.generate();
    });
  }
}
