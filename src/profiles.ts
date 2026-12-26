import { App, TFile } from "obsidian";
import { BUILTIN_PROFILES, type PromptProfile, type VaultAiMemorySettings } from "./types";

export interface FrontmatterOverrides {
  profileId?: string;
  model?: string;
  contextFolders?: string[];
}

export interface TemplateContext {
  selection?: string;
  activeNote?: string;
  linkedNotes?: string;
  title?: string;
  date?: string;
}

export function interpolatePromptTemplate(template: string, context: TemplateContext): string {
  const dateStr = context.date ?? new Date().toISOString().slice(0, 10);
  return template
    .replace(/\{\{\s*selection\s*\}\}/g, context.selection ?? "")
    .replace(/\{\{\s*active_note\s*\}\}/g, context.activeNote ?? "")
    .replace(/\{\{\s*linked_notes\s*\}\}/g, context.linkedNotes ?? "")
    .replace(/\{\{\s*title\s*\}\}/g, context.title ?? "")
    .replace(/\{\{\s*date\s*\}\}/g, dateStr);
}

export function getFrontmatterOverrides(app: App, file: TFile | null): FrontmatterOverrides {
  if (!file) return {};
  const cache = app.metadataCache.getFileCache(file);
  const fm = cache?.frontmatter;
  if (!fm) return {};

  const profileId = typeof fm["ai-profile"] === "string" ? fm["ai-profile"].trim() : undefined;
  const model = typeof fm["ai-model"] === "string" ? fm["ai-model"].trim() : undefined;
  let contextFolders: string[] | undefined;

  const rawFolders: unknown = fm["ai-context-folders"];
  if (typeof rawFolders === "string" && rawFolders.trim()) {
    contextFolders = rawFolders.split(",").map((s) => s.trim()).filter(Boolean);
  } else if (Array.isArray(rawFolders)) {
    contextFolders = rawFolders.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  }

  return { profileId, model, contextFolders };
}

export async function getLinkedNotesContent(app: App, file: TFile | null, maxChars = 6000): Promise<string> {
  if (!file) return "";
  const cache = app.metadataCache.getFileCache(file);
  const links = cache?.links ?? [];
  const parts: string[] = [];
  let used = 0;

  for (const link of links) {
    if (used >= maxChars) break;
    const target = app.metadataCache.getFirstLinkpathDest(link.link, file.path);
    if (!(target instanceof TFile) || target.extension !== "md") continue;
    const content = (await app.vault.read(target)).slice(0, Math.min(2000, maxChars - used));
    parts.push(`[[${target.path}]]\n${content}`);
    used += content.length;
  }

  return parts.join("\n\n");
}

export function resolveActiveProfile(settings: VaultAiMemorySettings, overrideId?: string): PromptProfile {
  const all = settings.profiles.length > 0 ? settings.profiles : BUILTIN_PROFILES;
  if (overrideId) {
    const byIdOrName = all.find(
      (p) => p.id === overrideId || p.name === overrideId
    );
    if (byIdOrName) return byIdOrName;
  }
  return all.find((p) => p.id === settings.activeProfileId) ?? all[0] ?? BUILTIN_PROFILES[0];
}

export function exportProfilesToJson(profiles: PromptProfile[]): string {
  return JSON.stringify(profiles, null, 2);
}

export function parseProfilesFromJson(raw: string): PromptProfile[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) throw new Error("فرمت JSON باید آرایه‌ای از پروفایل‌ها باشد.");
  const out: PromptProfile[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || typeof rec.name !== "string" || typeof rec.systemPrompt !== "string") continue;
    out.push({
      id: rec.id.trim(),
      name: rec.name.trim(),
      description: typeof rec.description === "string" ? rec.description : "",
      systemPrompt: rec.systemPrompt,
      temperature: typeof rec.temperature === "number" ? rec.temperature : undefined,
      model: typeof rec.model === "string" ? rec.model : undefined,
      useWeb: typeof rec.useWeb === "boolean" ? rec.useWeb : undefined,
      isBuiltin: false
    });
  }
  return out;
}

export function exportProfilesToMarkdown(profiles: PromptProfile[]): string {
  return profiles
    .map((p) => {
      return `## ${p.name} (\`${p.id}\`)\n\n${p.description}\n\n> ${p.systemPrompt.replace(/\n/g, "\n> ")}\n`;
    })
    .join("\n---\n\n");
}
