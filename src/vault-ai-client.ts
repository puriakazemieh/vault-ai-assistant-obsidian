import { requestUrl, Platform } from "obsidian";
import type { ChatResponse, UsageInfo, VaultAiMemorySettings, VaultAiModel, WebSource } from "./types";
import { t } from "./i18n";
import {
  estimateCostUsd,
  extractUsage,
  extractWebSources,
  parseCompletionContent,
  parseSseLines,
  parseStreamDelta
} from "./stream-parser";

export interface ChatRequestOptions {
  modelOverride?: string;
  temperature?: number;
  useWeb?: boolean;
  signal?: AbortSignal;
}

export interface RerankItem {
  index: number;
  relevanceScore: number;
}

export class VaultAiClient {
  constructor(
    private readonly getSettings: () => VaultAiMemorySettings,
    private readonly getApiKey: () => string
  ) {}

  private endpoint(path: string): string {
    const settings = this.getSettings();
    const base = settings.apiBaseUrl.trim().replace(/\/$/, "");
    if (!base) throw new Error(t("api.error.baseUrl", settings.language));
    return `${base}${path}`;
  }

  private resolveModel(override?: string): string {
    const settings = this.getSettings();
    if (override?.trim()) return override.trim();
    if (settings.modelPreset === "fast" && settings.fastModel.trim()) return settings.fastModel.trim();
    if (settings.modelPreset === "deep" && settings.deepModel.trim()) return settings.deepModel.trim();
    if (settings.modelPreset === "balanced" && settings.balancedModel.trim()) return settings.balancedModel.trim();
    return settings.chatModel;
  }

  private buildCandidateModels(override?: string): string[] {
    const settings = this.getSettings();
    const primary = this.resolveModel(override);
    const fallbacks = settings.fallbackModels
      .split(",")
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && s !== primary);
    return [primary, ...fallbacks];
  }

  private isNaraRouter(): boolean {
    return this.getSettings().apiBaseUrl.toLowerCase().includes("bynara.id");
  }

  private applyWebOptions(body: Record<string, unknown>, model: string, useWeb: boolean): { body: Record<string, unknown>; model: string } {
    const settings = this.getSettings();
    if (!useWeb) return { body, model };

    const allowed = settings.webAllowedDomains.split(",").map((s) => s.trim()).filter(Boolean);
    const blocked = settings.webBlockedDomains.split(",").map((s) => s.trim()).filter(Boolean);
    const maxResults = Math.max(1, Math.min(20, settings.webMaxResults || 5));

    const effectiveModel = this.isNaraRouter() && !model.endsWith(":online") ? `${model}:online` : model;
    const pluginConfig: Record<string, unknown> = { id: "web", max_results: maxResults };
    if (allowed.length > 0) pluginConfig.allowed_domains = allowed;
    if (blocked.length > 0) pluginConfig.excluded_domains = blocked;

    return {
      model: effectiveModel,
      body: {
        ...body,
        model: effectiveModel,
        plugins: [pluginConfig]
      }
    };
  }

  private buildBaseBody(system: string, user: string, model: string, temperature: number, stream: boolean, useWeb: boolean): Record<string, unknown> {
    const settings = this.getSettings();
    let body: Record<string, unknown> = {
      model,
      temperature,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ]
    };
    if (stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }
    if (settings.reasoningEffort) {
      body.reasoning_effort = settings.reasoningEffort;
    }
    body = this.applyWebOptions(body, model, useWeb).body;
    return body;
  }

  private requireKey(): string {
    const settings = this.getSettings();
    const key = this.getApiKey().trim();
    if (!key) throw new Error(t("api.error.apiKey", settings.language));
    return key;
  }

  private async get(path: string): Promise<unknown> {
    const apiKey = this.requireKey();
    const response = await requestUrl({
      url: this.endpoint(path),
      method: "GET",
      headers: { "Authorization": `Bearer ${apiKey}` },
      throw: false
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`API request (${response.status}): ${response.text || "request failed"}`);
    }
    return response.json as unknown;
  }

  private async postJson(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const apiKey = this.requireKey();
    const response = await abortable(
      requestUrl({
        url: this.endpoint(path),
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "User-Agent": "Obsidian-Vault-AI",
          "Authorization": `Bearer ${apiKey}`
        },
        body: JSON.stringify(body),
        throw: false
      }),
      signal
    );

    if (response.status < 200 || response.status >= 300) {
      const detail = responseErrorDetail(response.json as unknown, response.text);
      const err = new HttpStatusError(response.status, `API request (${response.status}): ${detail || "request failed"}`);
      throw err;
    }
    return response.json as unknown;
  }

  async listModels(): Promise<VaultAiModel[]> {
    const data = await this.get("/models");
    if (!isRecord(data) || !Array.isArray(data.data)) return [];
    const models: VaultAiModel[] = [];
    for (const item of data.data) {
      if (!isRecord(item) || typeof item.id !== "string") continue;
      const capabilities: string[] = [];
      const idLower = item.id.toLowerCase();
      if (idLower.includes("r1") || idLower.includes("o1") || idLower.includes("o3") || idLower.includes("reason") || idLower.includes("think")) {
        capabilities.push("reasoning");
      }
      if (idLower.includes("vision") || idLower.includes("4o") || idLower.includes("gemini") || idLower.includes("claude-3") || idLower.includes("claude-4")) {
        capabilities.push("vision");
      }
      if (idLower.includes(":online") || idLower.includes("sonar") || idLower.includes("perplexity")) {
        capabilities.push("online");
      }
      capabilities.push("streaming");
      models.push({
        id: item.id,
        name: typeof item.name === "string" ? item.name : undefined,
        capabilities
      });
    }
    return models;
  }

  async chat(system: string, user: string, signal?: AbortSignal): Promise<string> {
    const res = await this.chatDetailed(system, user, { signal });
    return res.content;
  }

  async chatDetailed(system: string, user: string, options: ChatRequestOptions = {}): Promise<ChatResponse> {
    const settings = this.getSettings();
    const candidates = this.buildCandidateModels(options.modelOverride);
    const temperature = options.temperature ?? 0.2;
    const useWeb = Boolean(options.useWeb);
    const startedAt = Date.now();
    let lastError: unknown;

    for (const model of candidates) {
      const body = this.buildBaseBody(system, user, model, temperature, false, useWeb);
      try {
        const json = await withRetry(
          () => this.postJson("/chat/completions", body, options.signal),
          options.signal
        );
        const content = parseCompletionContent(json);
        if (content === null) {
          throw new Error(t("api.error.invalidResponse", settings.language));
        }
        const usage = extractUsage(json);
        const latencyMs = Date.now() - startedAt;
        const estimatedCostUsd = estimateCostUsd(usage, settings.inputCostPer1M, settings.outputCostPer1M);
        return {
          content,
          usage: usage ? { ...usage, latencyMs, estimatedCostUsd } : { latencyMs },
          webSources: extractWebSources(json),
          model: typeof body.model === "string" ? body.model : model,
          latencyMs
        };
      } catch (error) {
        if (isAbortError(error)) throw error;
        lastError = error;
        if (error instanceof HttpStatusError && (error.status === 429 || error.status === 503)) {
          continue;
        }
        throw new Error(`Request failed: ${message(error)}`);
      }
    }

    throw new Error(`Request failed: ${message(lastError)}`);
  }

  async chatStream(
    system: string,
    user: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    options: Omit<ChatRequestOptions, "signal"> = {}
  ): Promise<string> {
    const res = await this.chatStreamDetailed(system, user, onChunk, { ...options, signal });
    return res.content;
  }

  async chatStreamDetailed(
    system: string,
    user: string,
    onChunk: (chunk: string) => void,
    options: ChatRequestOptions = {}
  ): Promise<ChatResponse> {
    const settings = this.getSettings();
    const apiKey = this.requireKey();
    const candidates = this.buildCandidateModels(options.modelOverride);
    const temperature = options.temperature ?? 0.2;
    const useWeb = Boolean(options.useWeb);
    const startedAt = Date.now();
    let lastError: unknown;

    // Fallback to non-streaming on mobile
    if (!Platform.isDesktop) {
      const res = await this.chatDetailed(system, user, options);
      onChunk(res.content);
      return res;
    }

    for (const model of candidates) {
      const body = this.buildBaseBody(system, user, model, temperature, true, useWeb);
      try {
        const result = await withRetry(
          () => streamChatCompletion({
            url: this.endpoint("/chat/completions"),
            apiKey,
            body,
            onChunk,
            signal: options.signal
          }),
          options.signal
        );
        const latencyMs = Date.now() - startedAt;
        const estimatedCostUsd = estimateCostUsd(result.usage, settings.inputCostPer1M, settings.outputCostPer1M);
        return {
          content: result.content,
          usage: result.usage ? { ...result.usage, latencyMs, estimatedCostUsd } : { latencyMs },
          webSources: result.webSources,
          model: typeof body.model === "string" ? body.model : model,
          latencyMs
        };
      } catch (error) {
        if (isAbortError(error)) throw error;
        lastError = error;
        if (error instanceof HttpStatusError && (error.status === 429 || error.status === 503)) {
          continue;
        }
        throw error;
      }
    }

    throw new Error(`Request failed: ${message(lastError)}`);
  }

  async embed(texts: string[], modelOverride?: string, signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const settings = this.getSettings();
    const model = modelOverride?.trim() || settings.embeddingModel.trim() || "text-embedding-3-small";
    const json = await withRetry(
      () => this.postJson("/embeddings", { model, input: texts }, signal),
      signal
    );
    if (!isRecord(json) || !Array.isArray(json.data)) {
      throw new Error("Invalid embeddings response.");
    }
    const vectors: Array<{ index: number; embedding: number[] }> = [];
    for (let i = 0; i < json.data.length; i++) {
      const item: unknown = json.data[i];
      if (!isRecord(item) || !Array.isArray(item.embedding)) continue;
      const vec = item.embedding.filter((n): n is number => typeof n === "number");
      vectors.push({ index: typeof item.index === "number" ? item.index : i, embedding: vec });
    }
    vectors.sort((a, b) => a.index - b.index);
    return vectors.map((v) => v.embedding);
  }

  async rerank(query: string, documents: string[], modelOverride?: string, topN?: number, signal?: AbortSignal): Promise<RerankItem[]> {
    if (documents.length === 0) return [];
    const settings = this.getSettings();
    const model = modelOverride?.trim() || settings.rerankModel.trim();
    const body: Record<string, unknown> = {
      model,
      query,
      documents,
      top_n: topN ?? Math.min(documents.length, settings.rerankTopK || 5)
    };
    const json = await withRetry(() => this.postJson("/rerank", body, signal), signal);
    if (!isRecord(json)) return [];
    const list = Array.isArray(json.results) ? json.results : (Array.isArray(json.data) ? json.data : []);
    const out: RerankItem[] = [];
    for (const item of list) {
      if (!isRecord(item) || typeof item.index !== "number") continue;
      const score = typeof item.relevance_score === "number"
        ? item.relevance_score
        : (typeof item.score === "number" ? item.score : 0);
      out.push({ index: item.index, relevanceScore: score });
    }
    return out.sort((a, b) => b.relevanceScore - a.relevanceScore);
  }

  async generateImage(prompt: string, modelOverride?: string): Promise<{ b64?: string; url?: string }> {
    const settings = this.getSettings();
    const model = modelOverride?.trim() || settings.imageModel.trim() || "gpt-image-1";
    const json = await this.postJson("/images/generations", {
      model,
      prompt,
      size: "1024x1024",
      n: 1
    });
    if (!isRecord(json) || !Array.isArray(json.data) || json.data.length === 0) {
      throw new Error("Invalid image generation response.");
    }
    const first: unknown = json.data[0];
    if (!isRecord(first)) throw new Error("Invalid image data.");
    return {
      b64: typeof first.b64_json === "string" ? first.b64_json : undefined,
      url: typeof first.url === "string" ? first.url : undefined
    };
  }

  async extractFromImage(base64DataUrl: string, instruction: string): Promise<string> {
    const settings = this.getSettings();
    const model = settings.visionModel.trim() || this.resolveModel();
    const json = await this.postJson("/chat/completions", {
      model,
      temperature: 0.1,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: instruction },
            { type: "image_url", image_url: { url: base64DataUrl } }
          ]
        }
      ]
    });
    const content = parseCompletionContent(json);
    if (content === null) throw new Error("Invalid vision response.");
    return content;
  }
}

class HttpStatusError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function withRetry<T>(fn: () => Promise<T>, signal?: AbortSignal, maxRetries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      if (isAbortError(error)) throw error;
      const retryable = error instanceof HttpStatusError && (error.status === 429 || error.status === 503);
      if (!retryable || attempt >= maxRetries) {
        throw error;
      }
      const delayMs = 600 * Math.pow(2, attempt);
      attempt++;
      await sleepAbortable(delayMs, signal);
    }
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      window.clearTimeout(timer);
      reject(new Error("AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface StreamOptions {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
  onChunk: (chunk: string) => void;
  signal?: AbortSignal;
}

interface StreamResult {
  content: string;
  usage?: UsageInfo;
  webSources?: WebSource[];
}

async function streamChatCompletion(options: StreamOptions): Promise<StreamResult> {
  if (!Platform.isDesktop) {
    throw new Error("Streaming is only supported on desktop.");
  }

  /* eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef -- Obsidian's desktop runtime exposes require() for Node.js built-ins; streaming is desktop-only and guarded by Platform.isDesktop above */
  const http = require("http") as typeof import("http");
  /* eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef -- Obsidian's desktop runtime exposes require() for Node.js built-ins; streaming is desktop-only and guarded by Platform.isDesktop above */
  const https = require("https") as typeof import("https");

  const requestOptions: import("http").RequestOptions = {
    method: "POST",
    timeout: 60000,
    headers: {
      "Content-Type": "application/json",
      "Accept": "text/event-stream",
      "User-Agent": "Obsidian-Vault-AI",
      "Authorization": `Bearer ${options.apiKey}`
    }
  };

  return new Promise<StreamResult>((resolve, reject) => {
    let req: import("http").ClientRequest;
    let idleTimeout = 0;

    const clearIdle = (): void => {
      window.clearTimeout(idleTimeout);
    };

    const resetIdleTimeout = (): void => {
      clearIdle();
      idleTimeout = window.setTimeout(() => {
        req.destroy(new Error("Stream idle timeout: no data received for 30s"));
      }, 30000);
    };

    const handleResponse = (res: import("http").IncomingMessage): void => {
      const statusCode = res.statusCode;
      if (statusCode !== undefined && (statusCode < 200 || statusCode >= 300)) {
        let errorBody = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          resetIdleTimeout();
          errorBody += String(chunk);
        });
        res.on("end", () => {
          clearIdle();
          reject(new HttpStatusError(statusCode, `API request (${statusCode}): ${errorBody || "request failed"}`));
        });
        return;
      }

      let fullContent = "";
      let buffer = "";
      let usage: UsageInfo | undefined;
      const webSources: WebSource[] = [];
      let streamError: string | undefined;

      res.setEncoding("utf8");

      const processChunkText = (rawChunk: string): void => {
        const parsed = parseSseLines(buffer, rawChunk);
        buffer = parsed.remaining;

        for (const payload of parsed.events) {
          if (payload === "[DONE]") continue;
          try {
            const json = JSON.parse(payload) as unknown;
            const delta = parseStreamDelta(json);
            if (delta.error) {
              streamError = delta.error;
              continue;
            }
            if (delta.usage) usage = delta.usage;
            if (delta.webSources) {
              for (const src of delta.webSources) {
                if (!webSources.some((s) => s.url === src.url)) webSources.push(src);
              }
            }
            if (delta.content) {
              fullContent += delta.content;
              options.onChunk(delta.content);
            }
          } catch {
            // Ignore malformed SSE fragments
          }
        }
      };

      res.on("data", (chunk) => {
        resetIdleTimeout();
        processChunkText(String(chunk));
      });

      res.on("end", () => {
        clearIdle();
        if (buffer.trim()) {
          processChunkText("\n");
        }
        if (streamError && !fullContent) {
          reject(new Error(`Stream error: ${streamError}`));
          return;
        }
        resolve({
          content: fullContent,
          usage,
          webSources: webSources.length ? webSources : undefined
        });
      });

      res.on("error", (err: Error) => {
        clearIdle();
        reject(new Error(`Response error: ${err.message}`));
      });

      res.on("aborted", () => {
        clearIdle();
        reject(new Error("Response aborted by server"));
      });
    };

    if (options.url.startsWith("https://")) {
      req = https.request(options.url, requestOptions, handleResponse);
    } else {
      req = http.request(options.url, requestOptions, handleResponse);
    }

    req.on("error", (err: Error) => {
      clearIdle();
      reject(new Error(`Request failed: ${err.message}`));
    });

    req.on("timeout", () => {
      req.destroy(new Error("Request timed out"));
    });

    if (options.signal) {
      options.signal.addEventListener("abort", () => {
        clearIdle();
        req.destroy(new Error("AbortError"));
      }, { once: true });
    }

    resetIdleTimeout();
    req.write(JSON.stringify(options.body));
    req.end();
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function responseErrorDetail(json: unknown, fallback: string): string {
  return isRecord(json) && "error" in json ? JSON.stringify(json) : fallback;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("AbortError");
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("AbortError"));
      return;
    }
    const onAbort = (): void => reject(new Error("AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}
