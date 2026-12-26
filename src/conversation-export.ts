import { Notice, TFile, normalizePath } from "obsidian";
import type VaultAiMemoryPlugin from "./main";

export async function exportActiveSessionToMarkdown(plugin: VaultAiMemoryPlugin): Promise<TFile | null> {
  const session = plugin.store.getActiveSession();
  if (!session || session.messages.length === 0) {
    new Notice(plugin.settings.language === "fa" ? "گفتگوی فعالی برای خروجی وجود ندارد." : "No active conversation to export.");
    return null;
  }

  const folder = normalizePath(plugin.settings.conversationsFolder.trim() || "AI Conversations");
  if (!plugin.app.vault.getAbstractFileByPath(folder)) {
    await plugin.app.vault.createFolder(folder);
  }

  const safeTitle = session.title
    .replace(/[\\/:*?"<>|#^[\]]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60) || "AI Chat";

  const dateStr = new Date().toISOString().slice(0, 10);
  let targetPath = normalizePath(`${folder}/${dateStr} - ${safeTitle}.md`);
  if (plugin.app.vault.getAbstractFileByPath(targetPath)) {
    targetPath = normalizePath(`${folder}/${dateStr} - ${safeTitle}-${Date.now().toString().slice(-4)}.md`);
  }

  let totalTokens = 0;
  let totalCost = 0;
  const models = new Set<string>();
  const citations = new Set<string>();

  for (const msg of session.messages) {
    if (msg.model) models.add(msg.model);
    if (msg.usage?.totalTokens) totalTokens += msg.usage.totalTokens;
    if (msg.usage?.estimatedCostUsd) totalCost += msg.usage.estimatedCostUsd;
    if (msg.citations) {
      for (const c of msg.citations) {
        citations.add(c.heading ? `[[${c.filePath}#${c.heading}]]` : `[[${c.filePath}]]`);
      }
    }
  }

  const fmLines = [
    "---",
    `title: "${safeTitle.replace(/"/g, '\\"')}"`,
    `date: ${new Date().toISOString()}`,
    `provider: "${plugin.settings.apiBaseUrl}"`,
    `models: [${[...models].map((m) => `"${m}"`).join(", ")}]`,
    `total_tokens: ${totalTokens}`,
    ...(totalCost > 0 ? [`estimated_cost_usd: ${totalCost.toFixed(6)}`] : []),
    `tags: [ai-conversation]`,
    "---",
    ""
  ];

  const bodyLines: string[] = [];
  if (citations.size > 0) {
    bodyLines.push("## منابع vault", "", ...[...citations].map((c) => `- ${c}`), "");
  }

  bodyLines.push("## گفتگو", "");
  for (const msg of session.messages) {
    const label = msg.role === "user" ? "کاربر" : `دستیار${msg.model ? ` (${msg.model})` : ""}`;
    bodyLines.push(`### ${label}`, "", msg.content, "");
    if (msg.webSources && msg.webSources.length > 0) {
      bodyLines.push("**منابع وب:**");
      for (const src of msg.webSources) {
        bodyLines.push(`- [${src.title}](${src.url})`);
      }
      bodyLines.push("");
    }
  }

  const file = await plugin.app.vault.create(targetPath, fmLines.join("\n") + bodyLines.join("\n"));
  new Notice(plugin.settings.language === "fa" ? `گفتگو ذخیره شد: ${file.path}` : `Conversation exported: ${file.path}`);
  await plugin.app.workspace.openLinkText(file.path, "", true);
  return file;
}
