import { App, Notice, PluginSettingTab, type SettingDefinitionItem } from "obsidian";
import { ConfirmModal } from "./confirm-modal";
import { t } from "./i18n";
import type VaultAiMemoryPlugin from "./main";
import { clearApiKey, isSecureStorageAvailable, readApiKey, writeApiKey } from "./secret-storage";
import { DEFAULT_SETTINGS, type VaultAiMemorySettings, type VaultAiModel } from "./types";

type SettingKey = keyof VaultAiMemorySettings;

export class VaultAiMemorySettingsTab extends PluginSettingTab {
  private models: VaultAiModel[] = [];
  private connectionMessage = "";
  private isTestingConnection = false;
  private isRebuilding = false;
  private isEmbedding = false;

  constructor(app: App, private readonly plugin: VaultAiMemoryPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const lang = this.plugin.settings.language;
    const stats = this.plugin.store.stats();
    const usage = this.plugin.store.getUsageSummary();
    const hasSecretStorage = isSecureStorageAvailable(this.app);

    return [
      {
        type: "group",
        heading: lang === "en" ? "Connection & Privacy" : "اتصال و حریم خصوصی",
        items: [
          { name: t("settings.connection.help", lang), searchable: false },
          {
            name: t("settings.language.name", lang),
            desc: t("settings.language.desc", lang),
            control: { type: "dropdown", key: "language", options: { fa: "فارسی", en: "English" } }
          },
          {
            name: t("settings.baseUrl.name", lang),
            desc: t("settings.baseUrl.desc", lang),
            control: { type: "text", key: "apiBaseUrl", placeholder: "https://api.openai.com/v1" }
          },
          {
            name: t("settings.apiKey.name", lang),
            desc: hasSecretStorage
              ? (lang === "fa" ? "ذخیره‌سازی امن (Secret Storage/Keychain) در دسترس است." : "Secure Keychain/Secret Storage available.")
              : (lang === "fa" ? "⚠️ Secret Storage در این نسخه موجود نیست؛ کلید در data.json ذخیره می‌شود." : "⚠️ Secret Storage unavailable; stored in plugin data.json."),
            render: (setting) => {
              setting.addText((text) => {
                text.inputEl.type = "password";
                text.setPlaceholder("Sk-…")
                  .setValue(readApiKey(this.app, this.plugin.settings))
                  .onChange((value) => {
                    writeApiKey(this.app, this.plugin.settings, value);
                    void this.plugin.saveSettings();
                  });
              });
              setting.addButton((btn) => {
                btn.setButtonText(lang === "fa" ? "حذف کلید" : "Clear key").onClick(() => {
                  clearApiKey(this.app, this.plugin.settings);
                  void this.plugin.saveSettings().then(() => {
                    new Notice(lang === "fa" ? "کلید API حذف شد." : "API key cleared.");
                    this.update();
                  });
                });
              });
            }
          },
          {
            name: lang === "fa" ? "نمایش نوار شفافیت context" : "Show context transparency bar",
            desc: lang === "fa" ? "نمایش provider، پروفایل و فایل‌های ارسالی در پایین چت" : "Show provider, profile and attached context above composer.",
            control: { type: "toggle", key: "showContextTransparency" }
          },
          {
            name: t("settings.testConnection.name", lang),
            desc: this.connectionMessage || t("settings.connection.desc", lang),
            action: () => { void this.testConnection(); },
            disabled: () => this.isTestingConnection
          }
        ]
      },
      {
        type: "group",
        heading: lang === "en" ? "Models, Presets & Resiliency" : "مدل‌ها، Preset و Fallback",
        items: [
          {
            name: t("settings.chatModel.name", lang),
            desc: t("settings.chatModel.desc", lang),
            control: { type: "dropdown", key: "chatModel", options: this.modelOptions() }
          },
          {
            name: lang === "fa" ? "مدل سریع (Fast)" : "Fast model",
            control: { type: "text", key: "fastModel", placeholder: "e.g. gpt-4o-mini" }
          },
          {
            name: lang === "fa" ? "مدل متعادل (Balanced)" : "Balanced model",
            control: { type: "text", key: "balancedModel", placeholder: "e.g. gpt-4o" }
          },
          {
            name: lang === "fa" ? "مدل پژوهش عمیق (Deep)" : "Deep research model",
            control: { type: "text", key: "deepModel", placeholder: "e.g. o3-mini / deepseek-r1" }
          },
          {
            name: lang === "fa" ? "مدل‌های جایگزین (Fallback)" : "Fallback models",
            desc: lang === "fa" ? "با کاما جدا کنید؛ در خطاهای 429/503 استفاده می‌شوند" : "Comma-separated models used on 429/503 errors.",
            control: { type: "text", key: "fallbackModels", placeholder: "model-a, model-b" }
          },
          {
            name: "Reasoning effort",
            control: {
              type: "dropdown",
              key: "reasoningEffort",
              options: { "": "پیش‌فرض", low: "low", medium: "medium", high: "high" }
            }
          },
          {
            name: lang === "fa" ? "پاسخ زنده (استریم)" : "Stream Responses",
            control: { type: "toggle", key: "enableStreaming" }
          },
          {
            name: lang === "fa"
              ? `آمار مصرف: ${usage.requests} درخواست · ${usage.totalTokens} توکن · $${usage.totalCostUsd.toFixed(4)}`
              : `Usage: ${usage.requests} requests · ${usage.totalTokens} tokens · $${usage.totalCostUsd.toFixed(4)}`,
            searchable: false
          }
        ]
      },
      {
        type: "group",
        heading: lang === "en" ? "Hybrid RAG & Embeddings" : "RAG ترکیبی و Embedding",
        items: [
          {
            name: lang === "fa" ? "فعال‌سازی Cloud Embeddings" : "Enable cloud embeddings",
            desc: lang === "fa" ? "فقط chunkهای تغییرکرده (بر اساس hash) embed می‌شوند" : "Only changed chunks (by hash) are embedded.",
            control: { type: "toggle", key: "enableEmbeddings" }
          },
          {
            name: lang === "fa" ? "مدل Embedding" : "Embedding model",
            control: { type: "text", key: "embeddingModel", placeholder: "text-embedding-3-small" }
          },
          {
            name: lang === "fa" ? "فعال‌سازی Rerank (/v1/rerank)" : "Enable rerank (/v1/rerank)",
            control: { type: "toggle", key: "enableRerank" }
          },
          {
            name: lang === "fa" ? "مدل Rerank" : "Rerank model",
            control: { type: "text", key: "rerankModel", placeholder: "rerank-english-v3.0" }
          },
          {
            name: lang === "fa" ? "تعداد کاندیدای Rerank" : "Rerank candidates",
            control: { type: "number", key: "rerankCandidateCount", min: 5, max: 50, step: 1 }
          },
          {
            name: lang === "fa" ? "تعداد نتیجهٔ نهایی Rerank" : "Rerank top K",
            control: { type: "number", key: "rerankTopK", min: 1, max: 20, step: 1 }
          },
          {
            name: lang === "fa" ? "سقف کاراکتر Context" : "Max context chars",
            control: { type: "number", key: "maxContextChars", min: 2000, max: 60000, step: 1000 }
          },
          {
            name: lang === "fa" ? "به‌روزرسانی Embeddingهای ناقص" : "Embed missing chunks",
            action: () => { void this.runEmbeddings(); },
            disabled: () => this.isEmbedding
          }
        ]
      },
      {
        type: "group",
        heading: lang === "en" ? "Web Research (Opt-in)" : "جست‌وجوی وب (اختیاری)",
        items: [
          {
            name: lang === "fa" ? "فعال بودن پیش‌فرض جست‌وجوی وب" : "Enable web search by default",
            control: { type: "toggle", key: "enableWebSearch" }
          },
          {
            name: lang === "fa" ? "حداکثر نتایج وب" : "Web max results",
            control: { type: "number", key: "webMaxResults", min: 1, max: 20, step: 1 }
          },
          {
            name: lang === "fa" ? "دامنه‌های مجاز" : "Allowed domains",
            control: { type: "text", key: "webAllowedDomains", placeholder: "wikipedia.org, docs.obsidian.md" }
          },
          {
            name: lang === "fa" ? "دامنه‌های مسدودشده" : "Blocked domains",
            control: { type: "text", key: "webBlockedDomains" }
          }
        ]
      },
      {
        type: "group",
        heading: lang === "en" ? "Indexing & Folders" : "ایندکس‌گذاری و پوشه‌ها",
        items: [
          {
            name: t("settings.autoIndex.name", lang),
            desc: t("settings.autoIndex.desc", lang),
            control: { type: "toggle", key: "autoIndex" }
          },
          {
            name: t("settings.excluded.name", lang),
            desc: t("settings.excluded.desc", lang),
            control: { type: "text", key: "excludedFolders" }
          },
          {
            name: t("settings.chunkSize.name", lang),
            desc: t("settings.chunkSize.desc", lang),
            control: { type: "number", key: "chunkSize", min: 300, step: 1 }
          },
          {
            name: lang === "fa" ? "پوشهٔ ذخیرهٔ گفتگوها" : "Conversations folder",
            control: { type: "text", key: "conversationsFolder", placeholder: "AI Conversations" }
          },
          {
            name: lang === "fa" ? "پوشهٔ ذخیرهٔ تصاویر" : "Assets folder",
            control: { type: "text", key: "assetsFolder", placeholder: "AI Assets" }
          },
          {
            name: t("settings.systemPrompt.name", lang),
            desc: t("settings.systemPrompt.desc", lang),
            control: { type: "textarea", key: "systemPrompt", rows: 4 }
          }
        ]
      },
      {
        type: "group",
        heading: t("settings.memory.title", lang),
        items: [
          {
            name: lang === "en"
              ? `Status: ${stats.files} files, ${stats.chunks} chunks (${stats.embedded} embedded)`
              : `وضعیت فعلی: ${stats.files} فایل، ${stats.chunks} قطعه (${stats.embedded} دارای embedding)`,
            searchable: false
          },
          {
            name: t("settings.memory.rebuild.name", lang),
            desc: t("settings.memory.rebuild.desc", lang),
            action: () => { void this.rebuildIndex(); },
            disabled: () => this.isRebuilding
          },
          {
            name: t("settings.memory.clear.name", lang),
            desc: t("settings.memory.clear.desc", lang),
            action: () => this.confirmClearMemory()
          }
        ]
      }
    ];
  }

  getControlValue(key: string): unknown {
    return isSettingKey(key) ? this.plugin.settings[key] : undefined;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (!isSettingKey(key)) return;
    await this.updateSetting(key, value);
    if (key === "language") this.update();
  }

  private modelOptions(): Record<string, string> {
    if (this.models.length === 0) return { [this.plugin.settings.chatModel]: this.plugin.settings.chatModel };
    return Object.fromEntries(
      this.models.map((model): [string, string] => [
        model.id,
        model.name ? `${model.id} — ${model.name}` : model.id
      ])
    );
  }

  private async updateSetting<Key extends SettingKey>(key: Key, value: unknown): Promise<void> {
    this.plugin.settings[key] = value as VaultAiMemorySettings[Key];
    if (key === "systemPrompt" && !this.plugin.settings.systemPrompt.trim()) {
      this.plugin.settings.systemPrompt = DEFAULT_SETTINGS.systemPrompt;
    }
    await this.plugin.saveSettings();
  }

  private async testConnection(): Promise<void> {
    const lang = this.plugin.settings.language;
    this.isTestingConnection = true;
    this.update();
    try {
      this.models = await this.plugin.client.listModels();
      this.connectionMessage = `${t("settings.testConnection.success", lang)} ${this.models.length} models available.`;
      if (this.models.length > 0 && !this.models.some((model) => model.id === this.plugin.settings.chatModel)) {
        this.plugin.settings.chatModel = this.models[0].id;
        await this.plugin.saveSettings();
      }
    } catch (error) {
      this.models = [];
      this.connectionMessage = `${t("settings.testConnection.error", lang)} ${errorMessage(error)}`;
    } finally {
      this.isTestingConnection = false;
      this.update();
    }
  }

  private async rebuildIndex(): Promise<void> {
    this.isRebuilding = true;
    this.update();
    try {
      await this.plugin.rebuildIndex();
    } finally {
      this.isRebuilding = false;
      this.update();
    }
  }

  private async runEmbeddings(): Promise<void> {
    if (!this.plugin.settings.enableEmbeddings) {
      new Notice("ابتدا گزینهٔ cloud embeddings را فعال کنید.");
      return;
    }
    this.isEmbedding = true;
    this.update();
    try {
      const count = await this.plugin.store.rebuildEmbeddings((done, total) => {
        if (done === total || done % 20 === 0) new Notice(`Embedding: ${done}/${total}`);
      });
      new Notice(`تعداد ${count} قطعه embed شد.`);
    } catch (err) {
      new Notice(`خطا در embedding: ${errorMessage(err)}`);
    } finally {
      this.isEmbedding = false;
      this.update();
    }
  }

  private confirmClearMemory(): void {
    const lang = this.plugin.settings.language;
    new ConfirmModal(this.app, t("settings.memory.clear.confirm", lang), () => {
      this.plugin.store.clearMemory();
      this.update();
    }, t("settings.memory.clear.btn", lang)).open();
  }
}

function isSettingKey(key: string): key is SettingKey {
  return key in DEFAULT_SETTINGS;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
