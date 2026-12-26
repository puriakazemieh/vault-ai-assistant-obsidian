import { ItemView, Menu, Notice, setIcon, MarkdownRenderer, WorkspaceLeaf, TFile } from "obsidian";
import { ConfirmModal } from "./confirm-modal";
import { MarkdownFilePicker } from "./file-picker";
import { FileActionApprovalModal, parseFileProposals } from "./file-action-modal";
import { exportActiveSessionToMarkdown } from "./conversation-export";
import { openActionHistoryModal } from "./assistants";
import { getFrontmatterOverrides, getLinkedNotesContent, interpolatePromptTemplate, resolveActiveProfile } from "./profiles";
import { t } from "./i18n";
import type VaultAiMemoryPlugin from "./main";
import type { Citation, ModelPreset, SearchResult, WebSource } from "./types";
import type { RelatedNoteResult } from "./memory-store";

export const VIEW_TYPE_VAULT_AI_MEMORY = "vault-ai-memory-view";
type ViewTab = "chat" | "related" | "search";

export class VaultAiMemoryView extends ItemView {
  private activeTab: ViewTab = "chat";
  private attachedPaths: string[] = [];
  private selectedText = "";
  private activePackId: string | null = null;
  private webSearchActive = false;
  private isThinking = false;
  private currentAbortController: AbortController | null = null;
  private historyEl: HTMLElement | null = null;
  private shouldAutoScroll = true;
  private prevScrollTop = 0;

  // Related & Semantic Search state
  private relatedItems: RelatedNoteResult[] = [];
  private relatedForPath = "";
  private showHiddenRelated = false;
  private searchQuery = "";
  private searchResults: SearchResult[] = [];

  constructor(leaf: WorkspaceLeaf, private readonly plugin: VaultAiMemoryPlugin) {
    super(leaf);
    this.webSearchActive = plugin.settings.enableWebSearch;
  }

  getViewType(): string { return VIEW_TYPE_VAULT_AI_MEMORY; }
  getDisplayText(): string { return "AI vault memory"; }
  getIcon(): string { return "brain-circuit"; }

  async onOpen(): Promise<void> {
    this.registerEvent(
      this.plugin.app.workspace.on("active-leaf-change", () => {
        if (this.activeTab === "related") {
          void this.refreshRelatedNotes();
        }
      })
    );
    this.render();
  }

  setSelectedTextContext(text: string): void {
    this.selectedText = text.trim();
    this.activeTab = "chat";
    this.render();
  }

  openTab(tab: ViewTab): void {
    this.activeTab = tab;
    if (tab === "related") {
      void this.refreshRelatedNotes();
    } else {
      this.render();
    }
  }

  reRender(): void { this.render(); }

  private render(): void {
    this.prevScrollTop = this.historyEl ? this.historyEl.scrollTop : 0;
    const root = this.contentEl;
    root.empty();
    root.addClass("vault-ai-memory-view");
    const lang = this.plugin.settings.language;

    // Header
    const header = root.createDiv({ cls: "vault-ai-header" });
    const titleArea = header.createDiv({ cls: "vault-ai-header-title" });
    const headerIcon = titleArea.createSpan({ cls: "vault-ai-header-icon" });
    setIcon(headerIcon, "brain-circuit");
    titleArea.createSpan({ text: "AI Vault" });

    const headerActions = header.createDiv({ cls: "vault-ai-header-actions" });
    this.createIconButton(headerActions, "download", lang === "fa" ? "خروجی گفتگو به Markdown" : "Export chat to Markdown")
      .addEventListener("click", () => { void exportActiveSessionToMarkdown(this.plugin); });
    this.createIconButton(headerActions, "shield-check", lang === "fa" ? "تاریخچهٔ عملیات فایل" : "File action history")
      .addEventListener("click", () => openActionHistoryModal(this.plugin));
    this.createIconButton(headerActions, "history", t("history.title", lang))
      .addEventListener("click", (event) => this.showHistoryMenu(event));
    this.createIconButton(headerActions, "trash", t("chat.deleteCurrent", lang))
      .addEventListener("click", () => this.deleteCurrentChat());
    this.createIconButton(headerActions, "plus", t("chat.new", lang))
      .addEventListener("click", () => {
        this.plugin.store.clearChat();
        this.attachedPaths = [];
        this.selectedText = "";
        this.activePackId = null;
        this.render();
      });

    // Navigation Tabs: Chat / Related Notes / Semantic Lookup
    const tabs = root.createDiv({ cls: "vault-ai-tabs" });
    const tabDefs: Array<{ id: ViewTab; label: string }> = [
      { id: "chat", label: lang === "fa" ? "گفتگو" : "Chat" },
      { id: "related", label: lang === "fa" ? "نوت‌های مرتبط" : "Related Notes" },
      { id: "search", label: lang === "fa" ? "جست‌وجوی معنایی" : "Lookup" }
    ];
    for (const def of tabDefs) {
      const btn = tabs.createEl("button", {
        cls: `vault-ai-tab${this.activeTab === def.id ? " is-active" : ""}`,
        text: def.label
      });
      btn.addEventListener("click", () => this.openTab(def.id));
    }

    if (this.activeTab === "related") {
      this.renderRelatedTab(root, lang);
    } else if (this.activeTab === "search") {
      this.renderSearchTab(root, lang);
    } else {
      this.renderChat(root);
    }
  }

  private createIconButton(parent: HTMLElement, icon: string, title: string): HTMLButtonElement {
    const button = parent.createEl("button", { cls: "vault-ai-header-action", title });
    setIcon(button, icon);
    return button;
  }

  private async refreshRelatedNotes(): Promise<void> {
    const activeFile = this.plugin.app.workspace.getActiveFile();
    if (!activeFile || activeFile.extension !== "md") {
      this.relatedItems = [];
      this.relatedForPath = "";
      this.render();
      return;
    }
    this.relatedForPath = activeFile.path;
    this.relatedItems = await this.plugin.store.getRelatedNotes(activeFile.path, 10, this.showHiddenRelated);
    this.render();
  }

  private renderRelatedTab(root: HTMLElement, lang: "en" | "fa"): void {
    const wrap = root.createDiv({ cls: "vault-ai-panel-scroll" });
    const topBar = wrap.createDiv({ cls: "vault-ai-panel-bar" });
    topBar.createSpan({
      cls: "vault-ai-muted",
      text: this.relatedForPath
        ? `${lang === "fa" ? "مرتبط با:" : "Related to:"} ${this.relatedForPath}`
        : (lang === "fa" ? "یک یادداشت Markdown باز کنید." : "Open a Markdown note.")
    });

    const toggleHiddenBtn = topBar.createEl("button", {
      cls: "vault-ai-chip-btn",
      text: this.showHiddenRelated
        ? (lang === "fa" ? "مخفی کردن حذف‌شده‌ها" : "Hide ignored")
        : (lang === "fa" ? "نمایش حذف‌شده‌ها" : "Show ignored")
    });
    toggleHiddenBtn.addEventListener("click", () => {
      this.showHiddenRelated = !this.showHiddenRelated;
      void this.refreshRelatedNotes();
    });

    if (this.relatedItems.length === 0) {
      wrap.createEl("p", {
        cls: "vault-ai-muted",
        text: lang === "fa" ? "پیشنهاد مرتبطی پیدا نشد. مطمئن شوید ایندکس ساخته شده است." : "No related notes found. Ensure index is built."
      });
      return;
    }

    const hiddenSet = new Set(this.relatedForPath ? this.plugin.store.getHiddenRelated(this.relatedForPath) : []);
    for (const item of this.relatedItems) {
      const card = wrap.createDiv({ cls: "vault-ai-memory-result", attr: { draggable: "true" } });
      card.addEventListener("dragstart", (e) => {
        const link = item.heading ? `[[${item.filePath}#${item.heading}]]` : `[[${item.filePath}]]`;
        e.dataTransfer?.setData("text/plain", link);
      });

      const titleBtn = card.createEl("button", {
        text: item.heading ? `${item.filePath} › ${item.heading}` : item.filePath
      });
      titleBtn.addEventListener("click", () => {
        const target = item.heading ? `${item.filePath}#${item.heading}` : item.filePath;
        void this.plugin.app.workspace.openLinkText(target, "", false);
      });

      const metaRow = card.createDiv({ cls: "vault-ai-result-meta" });
      metaRow.createEl("small", { text: `score: ${item.score.toFixed(3)}` });
      const isHidden = hiddenSet.has(item.filePath);
      const hideBtn = metaRow.createEl("button", {
        cls: "vault-ai-mini-btn",
        text: isHidden ? (lang === "fa" ? "بازگردانی" : "Unhide") : (lang === "fa" ? "مخفی" : "Hide")
      });
      hideBtn.addEventListener("click", () => {
        if (!this.relatedForPath) return;
        if (isHidden) this.plugin.store.unhideRelated(this.relatedForPath, item.filePath);
        else this.plugin.store.hideRelated(this.relatedForPath, item.filePath);
        void this.refreshRelatedNotes();
      });

      card.createEl("p", { text: item.snippet });
    }
  }

  private renderSearchTab(root: HTMLElement, lang: "en" | "fa"): void {
    const wrap = root.createDiv({ cls: "vault-ai-panel-scroll" });
    const form = wrap.createDiv({ cls: "vault-ai-search-form" });
    const input = form.createEl("input", {
      type: "text",
      placeholder: lang === "fa" ? "جست‌وجوی معنایی / ترکیبی در vault..." : "Semantic / hybrid search..."
    });
    input.value = this.searchQuery;
    const goBtn = form.createEl("button", { cls: "mod-cta", text: lang === "fa" ? "جست‌وجو" : "Search" });

    const runSearch = async (): Promise<void> => {
      this.searchQuery = input.value.trim();
      if (!this.searchQuery) return;
      this.searchResults = await this.plugin.store.search(this.searchQuery, 15);
      this.render();
    };
    goBtn.addEventListener("click", () => { void runSearch(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void runSearch();
    });

    if (this.searchResults.length === 0 && this.searchQuery) {
      wrap.createEl("p", { cls: "vault-ai-muted", text: lang === "fa" ? "نتیجه‌ای پیدا نشد." : "No results found." });
      return;
    }

    for (const item of this.searchResults) {
      const card = wrap.createDiv({ cls: "vault-ai-memory-result", attr: { draggable: "true" } });
      card.addEventListener("dragstart", (e) => {
        const link = item.heading ? `[[${item.filePath}#${item.heading}]]` : `[[${item.filePath}]]`;
        e.dataTransfer?.setData("text/plain", link);
      });

      const titleBtn = card.createEl("button", {
        text: item.heading ? `${item.filePath} › ${item.heading}` : item.filePath
      });
      titleBtn.addEventListener("click", () => {
        const target = item.heading ? `${item.filePath}#${item.heading}` : item.filePath;
        void this.plugin.app.workspace.openLinkText(target, "", false);
      });

      const badges: string[] = [`score: ${item.score.toFixed(3)}`];
      if (item.bm25Score !== undefined) badges.push(`bm25: ${item.bm25Score.toFixed(2)}`);
      if (item.semanticScore !== undefined) badges.push(`vec: ${item.semanticScore.toFixed(2)}`);
      if (item.rerankScore !== undefined) badges.push(`rerank: ${item.rerankScore.toFixed(2)}`);
      card.createEl("small", { text: badges.join(" • ") });
      card.createEl("p", { text: item.text.slice(0, 220) + (item.text.length > 220 ? "…" : "") });
    }
  }

  private showHistoryMenu(event: MouseEvent): void {
    const lang = this.plugin.settings.language;
    const menu = new Menu();
    const sessions = this.plugin.store.getSessions();
    if (sessions.length === 0) {
      menu.addItem((item) => item.setTitle(t("history.empty", lang)).setDisabled(true));
    } else {
      sessions.forEach((session) => {
        menu.addItem((item) => item.setTitle(session.title).onClick(() => {
          this.plugin.store.switchSession(session.id);
          this.attachedPaths = [];
          this.selectedText = "";
          this.render();
        }));
        menu.addItem((item) => item.setTitle(`${t("history.deletePrefix", lang)}${session.title}`).setIcon("trash").onClick(() => {
          this.plugin.store.deleteSession(session.id);
          this.render();
        }));
        menu.addSeparator();
      });
      menu.addItem((item) => item.setTitle(t("history.deleteAll", lang)).setIcon("trash").onClick(() => this.confirmDeleteAllSessions()));
    }
    menu.showAtMouseEvent(event);
  }

  private confirmDeleteAllSessions(): void {
    const lang = this.plugin.settings.language;
    new ConfirmModal(this.app, t("history.confirmDeleteAll", lang), () => {
      this.plugin.store.getSessions().forEach((session) => this.plugin.store.deleteSession(session.id));
      this.render();
    }, t("history.deleteAll", lang)).open();
  }

  private deleteCurrentChat(): void {
    const activeId = this.plugin.store.exportDatabase().activeSessionId;
    if (!activeId) return;
    this.plugin.store.deleteSession(activeId);
    this.attachedPaths = [];
    this.selectedText = "";
    this.render();
  }

  private renderChat(root: HTMLElement): void {
    const lang = this.plugin.settings.language;
    const historyWrapper = root.createDiv({ cls: "vault-ai-history-wrapper" });
    const history = historyWrapper.createDiv({ cls: "vault-ai-memory-chat-history" });
    this.historyEl = history;

    const messages = this.plugin.store.getChatMessages();
    if (messages.length === 0) {
      history.createEl("p", { text: t("chat.emptyPlaceholder", lang), cls: "vault-ai-memory-message" });
    }

    messages.forEach((message, index) => {
      const bubble = history.createDiv({ cls: `vault-ai-memory-message vault-ai-memory-message--${message.role}` });
      const body = bubble.createDiv({ cls: "markdown-rendered" });
      void MarkdownRenderer.render(this.plugin.app, message.content, body, "", this)
        .catch((error: unknown) => console.error("Could not render chat message", error));

      // Citations chips (vault)
      if (message.role === "assistant" && message.citations && message.citations.length > 0) {
        const citeBox = bubble.createDiv({ cls: "vault-ai-citations" });
        citeBox.createSpan({ cls: "vault-ai-citations-label", text: lang === "fa" ? "منابع vault:" : "Vault sources:" });
        for (const c of message.citations) {
          const linkText = c.heading ? `${c.filePath}#${c.heading}` : c.filePath;
          const chip = citeBox.createEl("button", {
            cls: "vault-ai-citation-chip",
            text: `[[${c.filePath.split("/").pop()}${c.heading ? `#${c.heading}` : ""}]]`,
            title: `${linkText} (score: ${c.score.toFixed(3)})\n${c.snippet}`
          });
          chip.addEventListener("click", () => {
            void this.plugin.app.workspace.openLinkText(linkText, "", false);
          });
        }
      }

      // Web sources (clearly separated from vault content)
      if (message.role === "assistant" && message.webSources && message.webSources.length > 0) {
        const webBox = bubble.createDiv({ cls: "vault-ai-web-sources" });
        webBox.createSpan({ cls: "vault-ai-citations-label", text: lang === "fa" ? "منابع وب:" : "Web sources:" });
        for (const src of message.webSources) {
          webBox.createEl("a", {
            cls: "vault-ai-web-link",
            text: src.title,
            href: src.url,
            attr: { target: "_blank", rel: "noopener noreferrer" }
          });
        }
      }

      // Usage, model & latency footer
      if (message.role === "assistant" && (message.model || message.usage || message.cancelled)) {
        const parts: string[] = [];
        if (message.model) parts.push(message.model);
        if (message.usage?.totalTokens) parts.push(`${message.usage.totalTokens} tok`);
        if (message.usage?.latencyMs) parts.push(`${(message.usage.latencyMs / 1000).toFixed(1)}s`);
        if (message.usage?.estimatedCostUsd) parts.push(`$${message.usage.estimatedCostUsd.toFixed(5)}`);
        if (message.cancelled) parts.push(lang === "fa" ? "ناقص / لغوشده" : "cancelled");
        bubble.createDiv({ cls: "vault-ai-usage-meta", text: parts.join(" · ") });
      }

      const actions = bubble.createDiv({ cls: "vault-ai-message-actions" });
      const copyButton = actions.createEl("button", { cls: "vault-ai-message-action-btn", title: t("chat.copyTooltip", lang) });
      setIcon(copyButton, "copy");
      copyButton.addEventListener("click", () => { void this.copyMessage(message.content); });
      const deleteButton = actions.createEl("button", { cls: "vault-ai-message-action-btn delete", title: t("chat.deleteTooltip", lang) });
      setIcon(deleteButton, "trash");
      deleteButton.addEventListener("click", () => {
        this.plugin.store.deleteMessage(index);
        this.render();
      });

      if (message.role === "assistant" && (message.content.includes("**Error:**") || message.cancelled) && index === messages.length - 1) {
        const retryButton = actions.createEl("button", { cls: "vault-ai-message-action-btn", title: lang === "fa" ? "تلاش مجدد" : "Retry" });
        setIcon(retryButton, "refresh-cw");
        retryButton.addEventListener("click", () => {
          this.plugin.store.deleteMessage(index);
          const prevMsg = this.plugin.store.getChatMessages()[index - 1];
          if (prevMsg && prevMsg.role === "user") {
            this.plugin.store.deleteMessage(index - 1);
            const rawQuestion = prevMsg.content.split("\n\nفایل‌های پیوست:")[0].split("\n\nAttached files:")[0];
            void this.submitQuestion(rawQuestion);
          }
        });
      }
    });

    this.renderSelectedText(history, lang);
    this.renderAttachments(history, lang);
    if (this.plugin.settings.showContextTransparency) {
      this.renderTransparencyBar(root, lang);
    }
    this.renderComposer(root, lang);

    const scrollBtn = historyWrapper.createEl("button", { cls: "vault-ai-scroll-bottom-btn" });
    setIcon(scrollBtn, "chevron-down");
    scrollBtn.addEventListener("click", () => {
      this.shouldAutoScroll = true;
      history.scrollTo({ top: history.scrollHeight, behavior: "smooth" });
    });

    history.addEventListener("scroll", () => {
      const atBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 100;
      this.shouldAutoScroll = atBottom;
      scrollBtn.toggleClass("is-visible", !atBottom);
    });

    history.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      if (target.matches("a.internal-link")) {
        event.preventDefault();
        const linktext = target.getAttribute("data-href");
        if (linktext) void this.plugin.app.workspace.openLinkText(linktext, "", false);
      }
    });

    const observer = new MutationObserver(() => {
      if (this.shouldAutoScroll) history.scrollTo({ top: history.scrollHeight, behavior: "auto" });
    });
    observer.observe(history, { childList: true, subtree: true, characterData: true });

    window.setTimeout(() => {
      history.scrollTo({ top: this.shouldAutoScroll ? history.scrollHeight : this.prevScrollTop, behavior: "auto" });
    }, 50);
  }

  private renderTransparencyBar(root: HTMLElement, lang: "en" | "fa"): void {
    const activeFile = this.app.workspace.getActiveFile();
    const overrides = getFrontmatterOverrides(this.app, activeFile);
    const profile = resolveActiveProfile(this.plugin.settings, overrides.profileId);
    const bar = root.createDiv({ cls: "vault-ai-transparency-bar" });
    const host = this.plugin.settings.apiBaseUrl.replace(/^https?:\/\//, "").split("/")[0] || "API";
    const items = [
      `Provider: ${host}`,
      `Profile: ${profile.name}`,
      this.attachedPaths.length ? `+${this.attachedPaths.length} file` : "",
      this.selectedText ? `+selection` : "",
      this.webSearchActive ? "WEB ON" : ""
    ].filter(Boolean);
    bar.setText(items.join(" · "));
  }

  private async copyMessage(content: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(content);
      new Notice(t("chat.copied", this.plugin.settings.language));
    } catch (error) {
      new Notice(`Could not copy text: ${errorMessage(error)}`);
    }
  }

  private renderSelectedText(history: HTMLElement, lang: "en" | "fa"): void {
    if (!this.selectedText) return;
    const selection = history.createDiv({ cls: "vault-ai-system-block" });
    const heading = selection.createDiv({ cls: "vault-ai-system-header" });
    const icon = heading.createSpan();
    setIcon(icon, "file-text");
    heading.createSpan({ text: t("selection.added", lang) });
    selection.createEl("p", { text: this.selectedText.slice(0, 100) + (this.selectedText.length > 100 ? "…" : "") });
    selection.createEl("button", { text: t("selection.remove", lang) }).addEventListener("click", () => {
      this.selectedText = "";
      this.render();
    });
  }

  private renderAttachments(history: HTMLElement, lang: "en" | "fa"): void {
    if (this.attachedPaths.length === 0) return;
    const attachments = history.createDiv({ cls: "vault-ai-system-block" });
    const heading = attachments.createDiv({ cls: "vault-ai-system-header" });
    const icon = heading.createSpan();
    setIcon(icon, "paperclip");
    heading.createSpan({ text: `${this.attachedPaths.length} ${t("attachments.filesAttached", lang)}` });
    this.attachedPaths.forEach((path) => attachments.createEl("p", { text: path }));
    attachments.createEl("button", { text: t("attachments.clear", lang) }).addEventListener("click", () => {
      this.attachedPaths = [];
      this.render();
    });
  }

  private renderComposer(root: HTMLElement, lang: "en" | "fa"): void {
    const inputContainer = root.createDiv({ cls: "vault-ai-input-container" });
    const input = inputContainer.createEl("textarea", { placeholder: t("chat.placeholder", lang) });
    input.rows = 1;
    input.addEventListener("input", () => this.resizeInput(input));

    const toolbar = inputContainer.createDiv({ cls: "vault-ai-input-toolbar" });
    const leftTools = toolbar.createDiv({ cls: "vault-ai-tool-group" });

    // Attach file
    const attachButton = leftTools.createEl("button", { cls: "vault-ai-attach-button", title: t("attachments.attachTooltip", lang) });
    setIcon(attachButton, "paperclip");
    attachButton.addEventListener("click", () => {
      new MarkdownFilePicker(this.plugin.app, t("filePicker.placeholder", lang), (file) => {
        if (this.attachedPaths.includes(file.path)) return;
        this.attachedPaths.push(file.path);
        this.render();
      }).open();
    });

    // Profile / Command selector
    const profileBtn = leftTools.createEl("button", { cls: "vault-ai-attach-button", title: lang === "fa" ? "پروفایل و دستورات" : "Profiles & Commands" });
    setIcon(profileBtn, "sparkles");
    profileBtn.addEventListener("click", (event) => this.showProfileAndCommandMenu(event, input));

    // Web research opt-in toggle
    const webBtn = leftTools.createEl("button", {
      cls: `vault-ai-attach-button${this.webSearchActive ? " is-active" : ""}`,
      title: lang === "fa" ? "جست‌وجوی وب (opt-in)" : "Web search (opt-in)"
    });
    setIcon(webBtn, "globe");
    webBtn.addEventListener("click", () => {
      this.webSearchActive = !this.webSearchActive;
      if (this.webSearchActive) {
        new Notice(lang === "fa" ? "جست‌وجوی وب فعال شد (ممکن است هزینهٔ بیشتر داشته باشد)." : "Web search enabled (may incur extra cost).");
      }
      this.render();
    });

    // Preset selector (Fast / Balanced / Deep)
    const presetSelector = leftTools.createDiv({ cls: "vault-ai-model-selector", title: lang === "fa" ? "تغییر preset یا مدل" : "Preset / Model" });
    presetSelector.createSpan({ text: `${this.plugin.settings.modelPreset} · ${this.plugin.settings.chatModel || "Model"}` });
    presetSelector.addEventListener("click", (event) => this.showModelMenu(event));

    const rightTools = toolbar.createDiv({ cls: "vault-ai-tool-group vault-ai-tool-group--right" });
    const send = rightTools.createEl("button", { cls: "vault-ai-send-button", title: "Send" });
    setIcon(send, "arrow-up");

    const cancelBtn = rightTools.createEl("button", { cls: "vault-ai-cancel-button", title: lang === "fa" ? "لغو" : "Cancel" });
    setIcon(cancelBtn, "square");
    cancelBtn.addEventListener("click", () => {
      if (this.currentAbortController) this.currentAbortController.abort();
    });

    const loadingIndicator = rightTools.createDiv({ cls: "vault-ai-loading" });
    loadingIndicator.createDiv({ cls: "vault-ai-dot-flashing" });

    send.toggleClass("vault-ai-hidden", this.isThinking);
    cancelBtn.toggleClass("vault-ai-hidden", !this.isThinking);
    loadingIndicator.toggleClass("is-visible", this.isThinking);
    input.disabled = this.isThinking;

    const submit = (): void => { void this.submitQuestion(input.value); };
    send.addEventListener("click", submit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
  }

  private showProfileAndCommandMenu(event: MouseEvent, input: HTMLTextAreaElement): void {
    const lang = this.plugin.settings.language;
    const menu = new Menu();

    menu.addItem((item) => item.setTitle(lang === "fa" ? "— پروفایل‌ها —" : "— Profiles —").setDisabled(true));
    for (const profile of this.plugin.settings.profiles) {
      menu.addItem((item) => item
        .setTitle(profile.name)
        .setChecked(profile.id === this.plugin.settings.activeProfileId)
        .onClick(() => {
          this.plugin.settings.activeProfileId = profile.id;
          void this.plugin.saveSettings().then(() => this.render());
        }));
    }

    if (this.plugin.settings.contextPacks.length > 0) {
      menu.addSeparator();
      menu.addItem((item) => item.setTitle(lang === "fa" ? "— Context Packs —" : "— Context Packs —").setDisabled(true));
      for (const pack of this.plugin.settings.contextPacks) {
        menu.addItem((item) => item
          .setTitle(pack.name)
          .setChecked(pack.id === this.activePackId)
          .onClick(() => {
            this.activePackId = this.activePackId === pack.id ? null : pack.id;
            for (const p of pack.paths) {
              if (!this.attachedPaths.includes(p)) this.attachedPaths.push(p);
            }
            this.render();
          }));
      }
    }

    menu.addSeparator();
    menu.addItem((item) => item.setTitle(lang === "fa" ? "— دستورات سریع —" : "— Quick Commands —").setDisabled(true));
    for (const cmd of this.plugin.settings.commands) {
      menu.addItem((item) => item.setTitle(cmd.name).onClick(() => {
        const activeFile = this.app.workspace.getActiveFile();
        void getLinkedNotesContent(this.app, activeFile).then((linked) => {
          input.value = interpolatePromptTemplate(cmd.prompt, {
            selection: this.selectedText,
            title: activeFile?.basename ?? "",
            linkedNotes: linked
          });
          this.resizeInput(input);
          input.focus();
        });
      }));
    }

    menu.showAtMouseEvent(event);
  }

  private resizeInput(input: HTMLTextAreaElement): void {
    input.setCssStyles({ height: "auto" });
    input.setCssStyles({ height: `${Math.min(input.scrollHeight, 150)}px`, overflowY: input.scrollHeight > 150 ? "auto" : "hidden" });
  }

  private showModelMenu(event: MouseEvent): void {
    const lang = this.plugin.settings.language;
    const menu = new Menu();

    const presets: Array<{ id: ModelPreset; label: string }> = [
      { id: "fast", label: lang === "fa" ? "Preset: سریع (Fast)" : "Preset: Fast" },
      { id: "balanced", label: lang === "fa" ? "Preset: متعادل (Balanced)" : "Preset: Balanced" },
      { id: "deep", label: lang === "fa" ? "Preset: پژوهش عمیق (Deep)" : "Preset: Deep Research" }
    ];
    for (const preset of presets) {
      menu.addItem((item) => item
        .setTitle(preset.label)
        .setChecked(this.plugin.settings.modelPreset === preset.id)
        .onClick(() => {
          this.plugin.settings.modelPreset = preset.id;
          void this.plugin.saveSettings().then(() => this.render());
        }));
    }

    menu.addSeparator();
    menu.addItem((item) => item.setTitle(lang === "fa" ? "بارگذاری لیست مدل‌ها از API..." : "Load models from API...").onClick(() => {
      void this.plugin.client.listModels().then((models) => {
        const modelMenu = new Menu();
        models.forEach((model) => {
          const caps = model.capabilities?.length ? ` [${model.capabilities.join(",")}]` : "";
          modelMenu.addItem((item) => item
            .setTitle(`${model.id}${caps}`)
            .setChecked(model.id === this.plugin.settings.chatModel)
            .onClick(() => {
              this.plugin.settings.chatModel = model.id;
              void this.plugin.saveSettings().then(() => this.render());
            }));
        });
        modelMenu.showAtMouseEvent(event);
      }).catch(() => new Notice(t("model.error", lang)));
    }));

    menu.showAtMouseEvent(event);
  }

  private async buildPromptContext(question: string): Promise<{
    system: string;
    user: string;
    citations: Citation[];
    modelOverride?: string;
    temperature?: number;
  }> {
    const activeFile = this.app.workspace.getActiveFile();
    const overrides = getFrontmatterOverrides(this.app, activeFile);
    const profile = resolveActiveProfile(this.plugin.settings, overrides.profileId);

    const attached = await Promise.all(this.attachedPaths.map(async (path) => {
      const file = this.plugin.app.vault.getAbstractFileByPath(path);
      return file instanceof TFile ? `ATTACHED FILE: ${file.path}\n${(await this.plugin.app.vault.read(file)).slice(0, 12000)}` : "";
    }));

    const retrieved = await this.plugin.store.search(
      question,
      this.plugin.settings.resultCount,
      overrides.contextFolders
    );

    const citations: Citation[] = retrieved.map((item) => ({
      filePath: item.filePath,
      heading: item.heading,
      score: item.score,
      snippet: item.text.slice(0, 160)
    }));

    const maxChars = this.plugin.settings.maxContextChars || 16000;
    const memory = retrieved
      .map((item) => `MEMORY [[${item.filePath}${item.heading ? `#${item.heading}` : ""}]]\n${item.text}`)
      .join("\n\n")
      .slice(0, maxChars);

    const history = this.plugin.store
      .getChatMessages()
      .slice(-12)
      .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
      .join("\n");

    const actionInstructions = `\n\nWhen proposing to create, modify, or delete a file, NEVER assume it is applied automatically. Output a fenced JSON block with language 'file-action':\n\`\`\`file-action\n{"operation":"create","path":"folder/note.md","reason":"why","content":"..."}\n\`\`\``;

    const system = `${this.plugin.settings.systemPrompt}\n\nACTIVE PROFILE (${profile.name}):\n${profile.systemPrompt}${actionInstructions}`;
    const user = `CONVERSATION:\n${history}\n\nQUESTION:\n${question}\n\nSELECTED TEXT:\n${this.selectedText.slice(0, 12000) || "None"}\n\n${attached.filter(Boolean).join("\n\n")}\n\nRETRIEVED LOCAL MEMORY:\n${memory || "None"}`;

    return {
      system,
      user,
      citations,
      modelOverride: overrides.model || profile.model,
      temperature: profile.temperature ?? 0.2
    };
  }

  private async submitQuestion(questionValue: string): Promise<void> {
    const question = questionValue.trim();
    if (!question || this.isThinking) return;
    const lang = this.plugin.settings.language;

    const display = this.attachedPaths.length > 0
      ? `${question}\n\nفایل‌های پیوست: ${this.attachedPaths.map((path) => `[[${path}]]`).join(", ")}`
      : question;
    this.plugin.store.addChatMessage({ role: "user", content: display, createdAt: Date.now() });
    this.isThinking = true;
    this.shouldAutoScroll = true;
    this.currentAbortController = new AbortController();

    this.plugin.store.addChatMessage({ role: "assistant", content: "...", createdAt: Date.now() });
    const messageIndex = this.plugin.store.getChatMessages().length - 1;
    this.render();

    const bubbles = this.historyEl?.querySelectorAll(".vault-ai-memory-message--assistant .markdown-rendered");
    const bubble = bubbles ? (bubbles[bubbles.length - 1] as HTMLElement) : null;

    let partialContent = "";
    try {
      const ctx = await this.buildPromptContext(question);
      let finalAnswer = "";
      let webSources: WebSource[] | undefined;
      let usage = undefined;
      let modelUsed = ctx.modelOverride ?? this.plugin.settings.chatModel;

      if (this.plugin.settings.enableStreaming) {
        let lastRenderTime = 0;
        const res = await this.plugin.client.chatStreamDetailed(
          ctx.system,
          ctx.user,
          (chunk) => {
            partialContent += chunk;
            const now = Date.now();
            if (now - lastRenderTime > 80 && bubble) {
              lastRenderTime = now;
              bubble.empty();
              void MarkdownRenderer.render(this.plugin.app, partialContent, bubble, "", this).catch(() => {});
            }
          },
          {
            modelOverride: ctx.modelOverride,
            temperature: ctx.temperature,
            useWeb: this.webSearchActive,
            signal: this.currentAbortController.signal
          }
        );
        finalAnswer = res.content;
        usage = res.usage;
        webSources = res.webSources;
        modelUsed = res.model ?? modelUsed;
      } else {
        const res = await this.plugin.client.chatDetailed(ctx.system, ctx.user, {
          modelOverride: ctx.modelOverride,
          temperature: ctx.temperature,
          useWeb: this.webSearchActive,
          signal: this.currentAbortController.signal
        });
        finalAnswer = res.content;
        usage = res.usage;
        webSources = res.webSources;
        modelUsed = res.model ?? modelUsed;
      }

      if (usage?.totalTokens) {
        this.plugin.store.addUsageLog({
          timestamp: Date.now(),
          model: modelUsed,
          provider: this.plugin.settings.apiBaseUrl,
          promptTokens: usage.promptTokens ?? 0,
          completionTokens: usage.completionTokens ?? 0,
          totalTokens: usage.totalTokens ?? 0,
          latencyMs: usage.latencyMs ?? 0,
          estimatedCostUsd: usage.estimatedCostUsd ?? 0
        });
      }

      // Safe human-in-the-loop file proposals (NEVER auto-overwrite!)
      const reviewedAnswer = await this.reviewFileProposals(finalAnswer, question);

      const finalMessages = this.plugin.store.getChatMessages();
      if (finalMessages[messageIndex]) {
        finalMessages[messageIndex].content = reviewedAnswer;
        finalMessages[messageIndex].citations = ctx.citations;
        finalMessages[messageIndex].webSources = webSources;
        finalMessages[messageIndex].usage = usage;
        finalMessages[messageIndex].model = modelUsed;
        this.plugin.store.queuePersist();
      }

      this.attachedPaths = [];
      this.selectedText = "";
    } catch (error) {
      const msgs = this.plugin.store.getChatMessages();
      if (error instanceof Error && error.message.includes("AbortError")) {
        if (msgs[messageIndex]) {
          msgs[messageIndex].content = `${partialContent}\n\n*[${lang === "fa" ? "توقف دریافت پاسخ" : "Response cancelled"}]*`;
          msgs[messageIndex].cancelled = true;
          this.plugin.store.queuePersist();
        }
      } else {
        new Notice(`${lang === "fa" ? "گفتگو ناموفق بود" : "Chat failed"}: ${errorMessage(error)}`);
        if (msgs[messageIndex]) {
          msgs[messageIndex].content = `**Error:** ${errorMessage(error)}`;
          msgs[messageIndex].error = errorMessage(error);
          this.plugin.store.queuePersist();
        }
      }
    } finally {
      this.isThinking = false;
      this.currentAbortController = null;
      this.shouldAutoScroll = true;
      this.render();
    }
  }

  private async reviewFileProposals(content: string, originalQuestion: string): Promise<string> {
    const proposals = parseFileProposals(content);
    if (proposals.length === 0) return content;

    let updated = content;
    for (const item of proposals) {
      const outcome = await new Promise<"applied" | "rejected" | "regenerate">((resolve) => {
        new FileActionApprovalModal(this.plugin.app, this.plugin, item.proposal, (result) => resolve(result)).open();
      });

      if (outcome === "applied") {
        updated = updated.replace(item.fullMatch, `> [!success] تغییر فایل تأیید و اعمال شد: [[${item.proposal.path}]]`);
      } else if (outcome === "regenerate") {
        updated = updated.replace(item.fullMatch, `> [!info] کاربر درخواست بازتولید برای \`${item.proposal.path}\` داد.`);
        window.setTimeout(() => { void this.submitQuestion(originalQuestion); }, 100);
      } else {
        updated = updated.replace(item.fullMatch, `> [!warning] پیشنهاد تغییر فایل \`${item.proposal.path}\` رد شد.`);
      }
    }

    return updated;
  }
}

export async function showAnalysis(plugin: VaultAiMemoryPlugin): Promise<void> {
  const file = plugin.app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("یک فایل Markdown فعال کنید.");
    return;
  }
  const view = await plugin.activateMemoryView();
  view.setSelectedTextContext(await plugin.app.vault.read(file));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
