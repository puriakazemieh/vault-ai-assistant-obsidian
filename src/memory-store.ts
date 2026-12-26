import { TFile, normalizePath } from "obsidian";
import type VaultAiMemoryPlugin from "./main";
import { normalizePersianText } from "./stream-parser";
import type {
  ChatMessage,
  ChatSession,
  FileActionLog,
  MemoryChunk,
  MemoryDatabase,
  SearchResult,
  UsageLogEntry
} from "./types";

const EMPTY_DB: MemoryDatabase = {
  version: 5,
  chunks: {},
  sessions: {},
  activeSessionId: null,
  hiddenRelatedPaths: {},
  actionHistory: [],
  usageLog: []
};

export interface RelatedNoteResult {
  filePath: string;
  heading: string;
  score: number;
  snippet: string;
}

export class MemoryStore {
  private database: MemoryDatabase = structuredClone(EMPTY_DB);
  private saveTimer: number | null = null;

  constructor(private readonly plugin: VaultAiMemoryPlugin) {}

  async load(): Promise<void> {
    const data: unknown = await this.plugin.loadData();
    const database = isRecord(data) ? data.database : undefined;
    if (!database) {
      this.database = structuredClone(EMPTY_DB);
      return;
    }

    if (isMemoryDatabaseV5(database)) {
      this.database = database;
      return;
    }

    // Migrate from v4 or legacy formats cleanly
    this.database = structuredClone(EMPTY_DB);
    this.database.chunks = legacyChunks(database);
    const sessions = isRecord(database) && isSessionRecord(database.sessions) ? database.sessions : null;
    if (sessions) {
      this.database.sessions = sessions;
      this.database.activeSessionId = isRecord(database) && typeof database.activeSessionId === "string"
        ? database.activeSessionId
        : null;
    } else {
      const legacyMessages = legacyChatMessages(database);
      if (legacyMessages.length > 0) {
        const sessionId = Date.now().toString();
        const title = legacyMessages[0].content.split("\n")[0].slice(0, 40) + "...";
        this.database.sessions[sessionId] = {
          id: sessionId,
          title,
          updatedAt: legacyMessages[legacyMessages.length - 1].createdAt || Date.now(),
          messages: legacyMessages
        };
        this.database.activeSessionId = sessionId;
      }
    }

    this.queuePersist();
  }

  async persistNow(): Promise<void> {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await this.plugin.savePluginData();
  }

  queuePersist(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => { void this.persistNow(); }, 800);
  }

  exportDatabase(): MemoryDatabase {
    return this.database;
  }

  reset(): void {
    this.database = {
      ...structuredClone(EMPTY_DB),
      sessions: this.database.sessions,
      activeSessionId: this.database.activeSessionId,
      hiddenRelatedPaths: this.database.hiddenRelatedPaths,
      actionHistory: this.database.actionHistory,
      usageLog: this.database.usageLog
    };
  }

  isIncluded(file: TFile): boolean {
    if (file.extension !== "md") return false;
    const excluded = this.plugin.settings.excludedFolders
      .split(",")
      .map((value) => normalizePath(value.trim()))
      .filter(Boolean);
    return !excluded.some((folder) => file.path === folder || file.path.startsWith(`${folder}/`));
  }

  async indexFile(file: TFile): Promise<number> {
    if (!this.isIncluded(file)) return 0;
    const content = await this.plugin.app.vault.read(file);
    const pieces = splitMarkdown(content, this.plugin.settings.chunkSize, this.plugin.settings.chunkOverlap);
    const existing = Object.values(this.database.chunks).filter((chunk) => chunk.filePath === file.path);
    const reusable = new Map(existing.map((chunk) => [chunk.hash, chunk]));
    const fresh = pieces.filter((piece) => !reusable.has(piece.hash));

    for (const chunk of existing) delete this.database.chunks[chunk.id];

    const currentModel = this.plugin.settings.embeddingModel.trim();
    const newChunks: MemoryChunk[] = [];
    pieces.forEach((piece, index) => {
      const prior = reusable.get(piece.hash);
      const keepEmbedding = prior?.embedding && prior.embeddingModel === currentModel;
      const chunk: MemoryChunk = {
        id: `${file.path}#${index}:${piece.hash}`,
        filePath: file.path,
        heading: piece.heading,
        text: piece.text,
        hash: piece.hash,
        updatedAt: Date.now(),
        terms: prior?.terms ?? tokenize(`${file.basename} ${piece.heading} ${piece.text}`),
        embedding: keepEmbedding ? prior.embedding : undefined,
        embeddingModel: keepEmbedding ? prior.embeddingModel : undefined
      };
      this.database.chunks[chunk.id] = chunk;
      if (!chunk.embedding) newChunks.push(chunk);
    });

    // Incremental cloud embedding ONLY for changed/new chunks when enabled
    if (this.plugin.settings.enableEmbeddings && newChunks.length > 0 && currentModel) {
      await this.embedChunks(newChunks, currentModel);
    }

    this.queuePersist();
    return fresh.length;
  }

  private async embedChunks(chunks: MemoryChunk[], model: string): Promise<void> {
    const batchSize = 20;
    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      const inputs = batch.map((c) => `${c.filePath}\n${c.heading}\n${c.text}`.slice(0, 4000));
      try {
        const vectors = await this.plugin.client.embed(inputs, model);
        vectors.forEach((vec, idx) => {
          if (batch[idx] && vec.length > 0) {
            batch[idx].embedding = vec;
            batch[idx].embeddingModel = model;
          }
        });
      } catch (err) {
        console.warn("AI Vault Memory embedding batch failed", err);
        break;
      }
    }
  }

  async rebuildEmbeddings(onProgress?: (done: number, total: number) => void): Promise<number> {
    const model = this.plugin.settings.embeddingModel.trim();
    if (!this.plugin.settings.enableEmbeddings || !model) return 0;
    const targets = Object.values(this.database.chunks).filter(
      (chunk) => !chunk.embedding || chunk.embeddingModel !== model
    );
    const batchSize = 20;
    let done = 0;
    for (let i = 0; i < targets.length; i += batchSize) {
      const batch = targets.slice(i, i + batchSize);
      await this.embedChunks(batch, model);
      done += batch.length;
      onProgress?.(Math.min(done, targets.length), targets.length);
    }
    await this.persistNow();
    return done;
  }

  removeFile(path: string): void {
    for (const [id, chunk] of Object.entries(this.database.chunks)) {
      if (chunk.filePath === path) delete this.database.chunks[id];
    }
    this.queuePersist();
  }

  getIndexedFiles(): Array<{ path: string; chunks: number }> {
    const files = new Map<string, number>();
    for (const chunk of Object.values(this.database.chunks)) {
      files.set(chunk.filePath, (files.get(chunk.filePath) ?? 0) + 1);
    }
    return [...files.entries()].map(([path, chunks]) => ({ path, chunks })).sort((a, b) => a.path.localeCompare(b.path));
  }

  // --- Chat Sessions ---
  getChatMessages(): ChatMessage[] {
    if (!this.database.activeSessionId) return [];
    return [...(this.database.sessions[this.database.activeSessionId]?.messages || [])];
  }

  addChatMessage(message: ChatMessage): void {
    let session = this.database.activeSessionId ? this.database.sessions[this.database.activeSessionId] : null;
    if (!session) {
      const sessionId = Date.now().toString();
      session = {
        id: sessionId,
        title: message.content.split("\n")[0].slice(0, 40) + (message.content.length > 40 ? "..." : ""),
        updatedAt: Date.now(),
        messages: []
      };
      this.database.sessions[sessionId] = session;
      this.database.activeSessionId = sessionId;
    }

    session.messages.push(message);
    session.updatedAt = Date.now();
    if (session.messages.length > 100) session.messages = session.messages.slice(-100);
    this.queuePersist();
  }

  clearChat(): void {
    this.database.activeSessionId = null;
    this.queuePersist();
  }

  deleteMessage(index: number): void {
    const session = this.database.activeSessionId ? this.database.sessions[this.database.activeSessionId] : null;
    if (session && index >= 0 && index < session.messages.length) {
      session.messages.splice(index, 1);
      session.updatedAt = Date.now();
      this.queuePersist();
    }
  }

  getActiveSession(): ChatSession | null {
    return this.database.activeSessionId ? this.database.sessions[this.database.activeSessionId] ?? null : null;
  }

  getSessions(): ChatSession[] {
    return Object.values(this.database.sessions).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  switchSession(id: string): void {
    if (this.database.sessions[id]) {
      this.database.activeSessionId = id;
      this.queuePersist();
    }
  }

  deleteSession(id: string): void {
    delete this.database.sessions[id];
    if (this.database.activeSessionId === id) {
      this.database.activeSessionId = null;
    }
    this.queuePersist();
  }

  // --- Action History & Usage Logs ---
  addActionLog(entry: FileActionLog): void {
    if (!this.database.actionHistory) this.database.actionHistory = [];
    this.database.actionHistory.unshift(entry);
    if (this.database.actionHistory.length > 200) {
      this.database.actionHistory = this.database.actionHistory.slice(0, 200);
    }
    this.queuePersist();
  }

  getActionLogs(): FileActionLog[] {
    return [...(this.database.actionHistory ?? [])];
  }

  addUsageLog(entry: UsageLogEntry): void {
    if (!this.database.usageLog) this.database.usageLog = [];
    this.database.usageLog.unshift(entry);
    if (this.database.usageLog.length > 500) {
      this.database.usageLog = this.database.usageLog.slice(0, 500);
    }
    this.queuePersist();
  }

  getUsageSummary(): { requests: number; totalTokens: number; totalCostUsd: number } {
    const logs = this.database.usageLog ?? [];
    let totalTokens = 0;
    let totalCostUsd = 0;
    for (const item of logs) {
      totalTokens += item.totalTokens || 0;
      totalCostUsd += item.estimatedCostUsd || 0;
    }
    return { requests: logs.length, totalTokens, totalCostUsd };
  }

  // --- Related Notes Hidden State ---
  hideRelated(sourcePath: string, targetPath: string): void {
    if (!this.database.hiddenRelatedPaths) this.database.hiddenRelatedPaths = {};
    const list = this.database.hiddenRelatedPaths[sourcePath] ?? [];
    if (!list.includes(targetPath)) {
      list.push(targetPath);
      this.database.hiddenRelatedPaths[sourcePath] = list;
      this.queuePersist();
    }
  }

  unhideRelated(sourcePath: string, targetPath: string): void {
    const list = this.database.hiddenRelatedPaths?.[sourcePath];
    if (!list) return;
    this.database.hiddenRelatedPaths[sourcePath] = list.filter((p) => p !== targetPath);
    this.queuePersist();
  }

  getHiddenRelated(sourcePath: string): string[] {
    return [...(this.database.hiddenRelatedPaths?.[sourcePath] ?? [])];
  }

  clearMemory(): void {
    this.database.chunks = {};
    this.queuePersist();
  }

  async rebuild(onProgress?: (done: number, total: number) => void): Promise<{ files: number; chunks: number }> {
    this.reset();
    const files = this.plugin.app.vault.getMarkdownFiles().filter((file) => this.isIncluded(file));
    for (let index = 0; index < files.length; index++) {
      await this.indexFile(files[index]);
      onProgress?.(index + 1, files.length);
    }
    await this.persistNow();
    return { files: files.length, chunks: Object.keys(this.database.chunks).length };
  }

  /**
   * Hybrid retrieval: BM25 + optional cosine similarity combined with RRF + optional /v1/rerank.
   */
  async search(
    query: string,
    limit = this.plugin.settings.resultCount,
    folderFilter?: string[]
  ): Promise<SearchResult[]> {
    const allChunks = Object.values(this.database.chunks).filter((chunk) => {
      if (!folderFilter || folderFilter.length === 0) return true;
      return folderFilter.some((folder) => {
        const clean = normalizePath(folder.trim());
        return clean && (chunk.filePath === clean || chunk.filePath.startsWith(`${clean}/`));
      });
    });
    if (allChunks.length === 0) return [];

    const queryTerms = tokenize(query);
    if (queryTerms.length === 0) return [];

    // 1. BM25 keyword ranking
    const bm25Results = rankBm25(allChunks, queryTerms);

    // 2. Optional semantic vector ranking (if cloud embeddings enabled and present)
    let semanticResults: Array<{ chunk: MemoryChunk; score: number }> = [];
    const currentModel = this.plugin.settings.embeddingModel.trim();
    const hasEmbeddings = this.plugin.settings.enableEmbeddings
      && Boolean(currentModel)
      && allChunks.some((c) => c.embedding && c.embedding.length > 0 && c.embeddingModel === currentModel);

    if (hasEmbeddings) {
      try {
        const [queryVec] = await this.plugin.client.embed([query], currentModel);
        if (queryVec && queryVec.length > 0) {
          semanticResults = allChunks
            .filter((c) => c.embedding && c.embedding.length === queryVec.length && c.embeddingModel === currentModel)
            .map((chunk) => ({ chunk, score: cosineSimilarity(queryVec, chunk.embedding!) }))
            .filter((r) => r.score > 0.1)
            .sort((a, b) => b.score - a.score)
            .slice(0, 40);
        }
      } catch (err) {
        console.warn("AI Vault Memory query embedding failed, falling back to BM25", err);
      }
    }

    // 3. Reciprocal Rank Fusion (RRF)
    const candidateLimit = Math.max(limit, this.plugin.settings.rerankCandidateCount || 20);
    const fused = reciprocalRankFusion(bm25Results.slice(0, 40), semanticResults, candidateLimit);

    // 4. Optional /v1/rerank
    if (this.plugin.settings.enableRerank && this.plugin.settings.rerankModel.trim() && fused.length > 1) {
      try {
        const rerankTopK = Math.min(limit, this.plugin.settings.rerankTopK || 5);
        const docs = fused.map((r) => `${r.filePath} — ${r.heading}\n${r.text}`.slice(0, 2000));
        const reranked = await this.plugin.client.rerank(query, docs, this.plugin.settings.rerankModel, rerankTopK);
        if (reranked.length > 0) {
          const ordered: SearchResult[] = [];
          for (const item of reranked) {
            const candidate = fused[item.index];
            if (candidate) {
              ordered.push({ ...candidate, rerankScore: item.relevanceScore, score: item.relevanceScore });
            }
          }
          if (ordered.length > 0) return ordered.slice(0, limit);
        }
      } catch (err) {
        console.warn("AI Vault Memory rerank failed, using RRF order", err);
      }
    }

    return fused.slice(0, limit);
  }

  /**
   * Finds notes semantically or lexically related to the active file.
   */
  async getRelatedNotes(filePath: string, limit = 8, includeHidden = false): Promise<RelatedNoteResult[]> {
    const sourceChunks = Object.values(this.database.chunks).filter((c) => c.filePath === filePath);
    if (sourceChunks.length === 0) return [];

    const hidden = new Set(includeHidden ? [] : (this.database.hiddenRelatedPaths?.[filePath] ?? []));
    const otherChunks = Object.values(this.database.chunks).filter(
      (c) => c.filePath !== filePath && !hidden.has(c.filePath)
    );
    if (otherChunks.length === 0) return [];

    // Aggregate top query terms from source note
    const termFreq = new Map<string, number>();
    for (const chunk of sourceChunks) {
      for (const term of chunk.terms) {
        termFreq.set(term, (termFreq.get(term) ?? 0) + 1);
      }
    }
    const topTerms = [...termFreq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([term]) => term);

    const bm25 = rankBm25(otherChunks, topTerms).slice(0, 40);

    // Optional embedding similarity using first embedded chunk of the source file
    const sourceVec = sourceChunks.find((c) => c.embedding && c.embedding.length > 0)?.embedding;
    const semantic: Array<{ chunk: MemoryChunk; score: number }> = [];
    if (sourceVec) {
      for (const chunk of otherChunks) {
        if (chunk.embedding && chunk.embedding.length === sourceVec.length) {
          const s = cosineSimilarity(sourceVec, chunk.embedding);
          if (s > 0.25) semantic.push({ chunk, score: s });
        }
      }
      semantic.sort((a, b) => b.score - a.score);
    }

    const fused = reciprocalRankFusion(bm25, semantic.slice(0, 40), 30);

    // Deduplicate by filePath keeping highest-scoring heading
    const byFile = new Map<string, RelatedNoteResult>();
    for (const item of fused) {
      if (byFile.has(item.filePath)) continue;
      byFile.set(item.filePath, {
        filePath: item.filePath,
        heading: item.heading,
        score: item.score,
        snippet: item.text.slice(0, 140)
      });
      if (byFile.size >= limit) break;
    }

    return [...byFile.values()];
  }

  stats(): { files: number; chunks: number; embedded: number } {
    const files = new Set<string>();
    let embedded = 0;
    const chunks = Object.values(this.database.chunks);
    for (const chunk of chunks) {
      files.add(chunk.filePath);
      if (chunk.embedding && chunk.embedding.length > 0) embedded++;
    }
    return { files: files.size, chunks: chunks.length, embedded };
  }
}

export function splitMarkdown(text: string, chunkSize: number, overlap: number): Array<{ heading: string; text: string; hash: string }> {
  const cleaned = text.replace(/^---[\s\S]*?---\s*/m, "").trim();
  if (!cleaned) return [];
  const lines = cleaned.split(/\r?\n/);
  const sections: Array<{ heading: string; text: string }> = [];
  let heading = "";
  let buffer: string[] = [];
  const flush = () => {
    const value = buffer.join("\n").trim();
    if (value) sections.push({ heading, text: value });
    buffer = [];
  };
  for (const line of lines) {
    const match = /^(#{1,6})\s+(.+)$/.exec(line);
    if (match) {
      flush();
      heading = match[2];
    } else {
      buffer.push(line);
    }
  }
  flush();
  const chunks: Array<{ heading: string; text: string; hash: string }> = [];
  for (const section of sections) {
    for (let start = 0; start < section.text.length; start += Math.max(1, chunkSize - overlap)) {
      const value = section.text.slice(start, start + chunkSize).trim();
      if (!value) continue;
      chunks.push({ heading: section.heading, text: value, hash: stableHash(`${section.heading}\n${value}`) });
      if (start + chunkSize >= section.text.length) break;
    }
  }
  return chunks;
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function tokenize(value: string): string[] {
  return normalizePersianText(value)
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((word) => word.length >= 2);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function rankBm25(
  chunks: MemoryChunk[],
  queryTerms: string[],
  k1 = 1.5,
  b = 0.75
): Array<{ chunk: MemoryChunk; score: number }> {
  const N = chunks.length;
  if (N === 0 || queryTerms.length === 0) return [];

  const uniqueQuery = [...new Set(queryTerms)];
  const avgDocLen = chunks.reduce((sum, c) => sum + Math.max(1, c.terms.length), 0) / N;

  // Document frequencies
  const df = new Map<string, number>();
  for (const term of uniqueQuery) df.set(term, 0);

  const termCountsPerChunk = chunks.map((chunk) => {
    const counts = new Map<string, number>();
    for (const term of chunk.terms) {
      if (df.has(term)) counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    for (const term of counts.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
    return counts;
  });

  const scored: Array<{ chunk: MemoryChunk; score: number }> = [];
  for (let i = 0; i < N; i++) {
    const chunk = chunks[i];
    const counts = termCountsPerChunk[i];
    if (counts.size === 0) continue;

    const dl = Math.max(1, chunk.terms.length);
    let score = 0;
    const headingNorm = normalizePersianText(`${chunk.filePath} ${chunk.heading}`);

    for (const term of uniqueQuery) {
      const tf = counts.get(term) ?? 0;
      if (tf === 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const num = tf * (k1 + 1);
      const denom = tf + k1 * (1 - b + b * (dl / avgDocLen));
      score += idf * (num / denom);
      if (headingNorm.includes(term)) score += 0.35 * idf;
    }

    if (score > 0) scored.push({ chunk, score });
  }

  return scored.sort((a, b) => b.score - a.score);
}

export function reciprocalRankFusion(
  bm25: Array<{ chunk: MemoryChunk; score: number }>,
  semantic: Array<{ chunk: MemoryChunk; score: number }>,
  limit: number,
  k = 60
): SearchResult[] {
  const map = new Map<string, SearchResult>();

  bm25.forEach((item, rank) => {
    const rrf = 1 / (k + rank + 1);
    map.set(item.chunk.id, {
      ...item.chunk,
      bm25Score: item.score,
      score: rrf
    });
  });

  semantic.forEach((item, rank) => {
    const rrf = 1 / (k + rank + 1);
    const existing = map.get(item.chunk.id);
    if (existing) {
      existing.semanticScore = item.score;
      existing.score += rrf;
    } else {
      map.set(item.chunk.id, {
        ...item.chunk,
        semanticScore: item.score,
        score: rrf
      });
    }
  });

  return [...map.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMemoryChunk(value: unknown): value is MemoryChunk {
  if (!isRecord(value)) return false;
  return typeof value.id === "string"
    && typeof value.filePath === "string"
    && typeof value.heading === "string"
    && typeof value.text === "string"
    && typeof value.hash === "string"
    && typeof value.updatedAt === "number"
    && Array.isArray(value.terms)
    && value.terms.every((term) => typeof term === "string");
}

function isChatMessage(value: unknown): value is ChatMessage {
  return isRecord(value)
    && (value.role === "user" || value.role === "assistant")
    && typeof value.content === "string"
    && typeof value.createdAt === "number";
}

function isChatSession(value: unknown): value is ChatSession {
  return isRecord(value)
    && typeof value.id === "string"
    && typeof value.title === "string"
    && typeof value.updatedAt === "number"
    && Array.isArray(value.messages)
    && value.messages.every(isChatMessage);
}

function isMemoryDatabaseV5(value: unknown): value is MemoryDatabase {
  if (!isRecord(value) || value.version !== 5) return false;
  if (typeof value.activeSessionId !== "string" && value.activeSessionId !== null) return false;
  return isChunkRecord(value.chunks) && isSessionRecord(value.sessions);
}

function isChunkRecord(value: unknown): value is Record<string, MemoryChunk> {
  return isRecord(value) && Object.values(value).every(isMemoryChunk);
}

function isSessionRecord(value: unknown): value is Record<string, ChatSession> {
  return isRecord(value) && Object.values(value).every(isChatSession);
}

function legacyChunks(value: unknown): Record<string, MemoryChunk> {
  return isRecord(value) && isChunkRecord(value.chunks) ? value.chunks : {};
}

function legacyChatMessages(value: unknown): ChatMessage[] {
  return isRecord(value) && Array.isArray(value.chatMessages)
    ? value.chatMessages.filter(isChatMessage)
    : [];
}
