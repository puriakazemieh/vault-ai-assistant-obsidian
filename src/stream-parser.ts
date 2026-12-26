import type { UsageInfo, WebSource } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normalizes Persian/Arabic variants and zero-width characters for reliable matching.
 */
export function normalizePersianText(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ۀة]/g, "ه")
    .replace(/[أإآ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/[\u064B-\u065F\u0670]/g, "") // Arabic diacritics
    .replace(/\u200C/g, " "); // ZWNJ -> space for token matching
}

export function extractUsage(value: unknown): UsageInfo | undefined {
  if (!isRecord(value) || !isRecord(value.usage)) return undefined;
  const usage = value.usage;
  const promptTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : undefined;
  const completionTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined;
  const totalTokens = typeof usage.total_tokens === "number"
    ? usage.total_tokens
    : (promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined);
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return { promptTokens, completionTokens, totalTokens };
}

export function extractWebSources(value: unknown): WebSource[] {
  const sources: WebSource[] = [];
  if (!isRecord(value)) return sources;

  // OpenRouter / NaraRouter style: choices[0].message.annotations
  if (Array.isArray(value.choices)) {
    const first: unknown = value.choices[0];
    if (isRecord(first) && isRecord(first.message) && Array.isArray(first.message.annotations)) {
      for (const ann of first.message.annotations) {
        if (!isRecord(ann)) continue;
        const citation = isRecord(ann.url_citation) ? ann.url_citation : ann;
        const url = typeof citation.url === "string" ? citation.url : undefined;
        if (!url) continue;
        sources.push({
          title: typeof citation.title === "string" && citation.title.trim() ? citation.title : url,
          url,
          snippet: typeof citation.content === "string" ? citation.content : undefined
        });
      }
    }
  }

  // Top-level citations array (Perplexity / NaraRouter variants)
  if (Array.isArray(value.citations)) {
    for (const item of value.citations) {
      if (typeof item === "string" && item.startsWith("http")) {
        if (!sources.some((s) => s.url === item)) {
          sources.push({ title: item, url: item });
        }
      } else if (isRecord(item) && typeof item.url === "string") {
        if (!sources.some((s) => s.url === item.url)) {
          sources.push({
            title: typeof item.title === "string" && item.title.trim() ? item.title : item.url,
            url: item.url,
            snippet: typeof item.snippet === "string" ? item.snippet : undefined
          });
        }
      }
    }
  }

  return sources;
}

/**
 * Extracts content from a non-streaming Chat Completions JSON response.
 */
export function parseCompletionContent(value: unknown): string | null {
  if (!isRecord(value) || !Array.isArray(value.choices)) return null;
  const firstChoice: unknown = value.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) return null;
  if (typeof firstChoice.message.content === "string") return firstChoice.message.content;
  if (Array.isArray(firstChoice.message.content)) {
    const parts = firstChoice.message.content
      .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean);
    return parts.length > 0 ? parts.join("") : null;
  }
  return null;
}

export interface ParsedStreamDelta {
  content: string;
  usage?: UsageInfo;
  webSources?: WebSource[];
  error?: string;
  done: boolean;
}

/**
 * Parses a single decoded SSE JSON payload from an OpenAI / NaraRouter stream.
 * Properly supports `choices[0].delta.content`, fallback `choices[0].message.content`,
 * inline error payloads, and trailing usage chunks.
 */
export function parseStreamDelta(value: unknown): ParsedStreamDelta {
  if (!isRecord(value)) {
    return { content: "", done: false };
  }

  if ("error" in value && value.error) {
    const err = value.error;
    const msg = isRecord(err) && typeof err.message === "string"
      ? err.message
      : (typeof err === "string" ? err : JSON.stringify(err));
    return { content: "", error: msg, done: true };
  }

  const usage = extractUsage(value);
  const webSources = extractWebSources(value);

  if (!Array.isArray(value.choices) || value.choices.length === 0) {
    return { content: "", usage, webSources: webSources.length ? webSources : undefined, done: false };
  }

  const firstChoice: unknown = value.choices[0];
  if (!isRecord(firstChoice)) {
    return { content: "", usage, webSources: webSources.length ? webSources : undefined, done: false };
  }

  let content = "";
  if (isRecord(firstChoice.delta)) {
    if (typeof firstChoice.delta.content === "string") {
      content = firstChoice.delta.content;
    } else if (Array.isArray(firstChoice.delta.content)) {
      content = firstChoice.delta.content
        .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
        .join("");
    }
  } else if (isRecord(firstChoice.message) && typeof firstChoice.message.content === "string") {
    content = firstChoice.message.content;
  }

  const finishReason = firstChoice.finish_reason;
  const done = finishReason === "stop" || finishReason === "length" || finishReason === "content_filter";

  return {
    content,
    usage,
    webSources: webSources.length ? webSources : undefined,
    done
  };
}

/**
 * Splits incoming SSE text buffer into complete `data:` payloads and the trailing remainder.
 */
export function parseSseLines(buffer: string, chunk: string): { events: string[]; remaining: string } {
  const combined = buffer + chunk;
  const lines = combined.split(/\r?\n/);
  const remaining = lines.pop() ?? "";
  const events: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(":")) continue;
    if (trimmed.startsWith("data:")) {
      const payload = trimmed.slice(5).trim();
      if (payload) events.push(payload);
    }
  }

  return { events, remaining };
}

export function estimateCostUsd(
  usage: UsageInfo | undefined,
  inputCostPer1M: number,
  outputCostPer1M: number
): number | undefined {
  if (!usage) return undefined;
  if (inputCostPer1M <= 0 && outputCostPer1M <= 0) return undefined;
  const prompt = usage.promptTokens ?? 0;
  const completion = usage.completionTokens ?? 0;
  return (prompt / 1_000_000) * inputCostPer1M + (completion / 1_000_000) * outputCostPer1M;
}
