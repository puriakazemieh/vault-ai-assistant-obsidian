import type { Language } from "./i18n";

export type ModelPreset = "fast" | "balanced" | "deep";
export type ReasoningEffort = "" | "low" | "medium" | "high";

export interface PromptProfile {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  temperature?: number;
  model?: string;
  useWeb?: boolean;
  isBuiltin?: boolean;
}

export interface PromptCommand {
  id: string;
  name: string;
  prompt: string;
  profileId?: string;
  isBuiltin?: boolean;
}

export interface ContextPack {
  id: string;
  name: string;
  description: string;
  paths: string[];
  query?: string;
  instructions?: string;
}

export interface VaultAiMemorySettings {
  language: Language;
  apiBaseUrl: string;
  apiKey: string;
  useSecretStorage: boolean;
  chatModel: string;
  modelPreset: ModelPreset;
  fastModel: string;
  balancedModel: string;
  deepModel: string;
  fallbackModels: string;
  reasoningEffort: ReasoningEffort;
  chunkSize: number;
  chunkOverlap: number;
  resultCount: number;
  autoIndex: boolean;
  excludedFolders: string;
  systemPrompt: string;
  enableStreaming: boolean;
  showContextTransparency: boolean;

  // P1: Hybrid RAG & Embeddings
  enableEmbeddings: boolean;
  embeddingModel: string;
  enableRerank: boolean;
  rerankModel: string;
  rerankCandidateCount: number;
  rerankTopK: number;
  maxContextChars: number;

  // P1: Profiles, Commands & Export
  activeProfileId: string;
  profiles: PromptProfile[];
  commands: PromptCommand[];
  conversationsFolder: string;

  // P2: Web Research
  enableWebSearch: boolean;
  webMaxResults: number;
  webAllowedDomains: string;
  webBlockedDomains: string;

  // P2: Cost Tracking & Context Packs
  inputCostPer1M: number;
  outputCostPer1M: number;
  contextPacks: ContextPack[];

  // P3: Media & Assets
  assetsFolder: string;
  imageModel: string;
  visionModel: string;
}

export const BUILTIN_PROFILES: PromptProfile[] = [
  {
    id: "researcher",
    name: "پژوهشگر",
    description: "پاسخ دقیق، مستند و مبتنی بر منابع با استناد به نوت‌ها",
    systemPrompt: "شما یک دستیار پژوهشگر دقیق هستید. فقط بر اساس شواهد و منابع ارائه‌شده پاسخ دهید، ادعاهای مبتنی بر vault را با [[مسیر#تیتر]] ارجاع دهید، تفاوت میان داده و فرض را مشخص کنید و اگر منبع کافی نبود صریحاً اعلام کنید.",
    temperature: 0.2,
    isBuiltin: true
  },
  {
    id: "editor",
    name: "ویراستار",
    description: "اصلاح نگارش، روانی و وضوح متن فارسی بدون تغییر معنا",
    systemPrompt: "شما یک ویراستار حرفه‌ای زبان فارسی هستید. متن را از نظر املا، نیم‌فاصله، نگارش، روانی و انسجام اصلاح کنید، اما لحن اصلی و معنای نویسنده را حفظ نمایید.",
    temperature: 0.3,
    isBuiltin: true
  },
  {
    id: "meeting-summarizer",
    name: "خلاصه‌ساز جلسه",
    description: "استخراج تصمیم‌ها، اقدامات، مسئولین و ددلاین‌ها",
    systemPrompt: "شما خلاصه‌ساز تخصصی جلسات هستید. خروجی را ساختاریافته ارائه دهید: ۱) خلاصهٔ کوتاه، ۲) تصمیم‌های گرفته‌شده، ۳) فهرست اقدامات (Taskها) با مسئول و مهلت، ۴) پرسش‌های باز.",
    temperature: 0.2,
    isBuiltin: true
  },
  {
    id: "planner",
    name: "برنامه‌ریز",
    description: "تبدیل ایده یا هدف به برنامهٔ اجرایی مرحله‌به‌مرحله",
    systemPrompt: "شما یک برنامه‌ریز راهبردی و اجرایی هستید. اهداف کاربر را به فازهای شفاف، تسک‌های قابل اندازه‌گیری، اولویت‌ها و معیار پذیرش تبدیل کنید.",
    temperature: 0.3,
    isBuiltin: true
  },
  {
    id: "critic",
    name: "منتقد",
    description: "بررسی انتقادی، کشف شکاف‌های منطقی و پیشنهاد بهبود",
    systemPrompt: "شما یک منتقد سازنده و دقیق هستید. نقاط ضعف منطقی، فرضیات پنهان، ابهام‌ها و ریسک‌های متن یا ایده را شفاف بیان کنید و برای هر مورد پیشنهاد بهبود عملی بدهید.",
    temperature: 0.4,
    isBuiltin: true
  }
];

export const BUILTIN_COMMANDS: PromptCommand[] = [
  { id: "summarize", name: "خلاصه", prompt: "این متن را به‌صورت کوتاه، دقیق و نکته‌ای خلاصه کن:\n\n{{selection}}", isBuiltin: true },
  { id: "rewrite", name: "بازنویسی", prompt: "این متن را روان، شفاف و حرفه‌ای بازنویسی کن بدون آنکه معنا تغییر کند:\n\n{{selection}}", isBuiltin: true },
  { id: "expand", name: "گسترش", prompt: "این متن را با جزئیات مفید و مثال‌های روشن‌تر گسترش بده:\n\n{{selection}}", isBuiltin: true },
  { id: "simplify", name: "ساده‌سازی", prompt: "این متن را ساده‌تر و قابل‌فهم‌تر برای مخاطب عمومی بازنویسی کن:\n\n{{selection}}", isBuiltin: true },
  { id: "proofread", name: "اصلاح نگارش", prompt: "غلط‌های املایی، نیم‌فاصله‌ها و ایرادات نگارشی این متن را اصلاح کن:\n\n{{selection}}", isBuiltin: true },
  { id: "translate", name: "ترجمه", prompt: "اگر متن فارسی است به انگلیسی، و اگر انگلیسی است به فارسی روان ترجمه کن:\n\n{{selection}}", isBuiltin: true },
  { id: "to-tasks", name: "تبدیل به task", prompt: "این متن را به چک‌لیست تسک‌های اجرایی Markdown (`- [ ] ...`) تبدیل کن:\n\n{{selection}}", isBuiltin: true }
];

export const DEFAULT_SETTINGS: VaultAiMemorySettings = {
  language: "fa",
  apiBaseUrl: "https://api.openai.com/v1",
  apiKey: "",
  useSecretStorage: true,
  chatModel: "gpt-4o-mini",
  modelPreset: "balanced",
  fastModel: "",
  balancedModel: "",
  deepModel: "",
  fallbackModels: "",
  reasoningEffort: "",
  chunkSize: 1000,
  chunkOverlap: 180,
  resultCount: 8,
  autoIndex: true,
  excludedFolders: "Templates,Archive",
  systemPrompt: "You are AI Vault Memory, a precise Obsidian knowledge assistant. Reply in the user's language. Use only provided context when making claims about the vault. Cite vault material as [[path#heading]]. State clearly when context is insufficient.",
  enableStreaming: true,
  showContextTransparency: true,

  enableEmbeddings: false,
  embeddingModel: "text-embedding-3-small",
  enableRerank: false,
  rerankModel: "rerank-english-v3.0",
  rerankCandidateCount: 20,
  rerankTopK: 5,
  maxContextChars: 16000,

  activeProfileId: "researcher",
  profiles: BUILTIN_PROFILES,
  commands: BUILTIN_COMMANDS,
  conversationsFolder: "AI Conversations",

  enableWebSearch: false,
  webMaxResults: 5,
  webAllowedDomains: "",
  webBlockedDomains: "",

  inputCostPer1M: 0,
  outputCostPer1M: 0,
  contextPacks: [],

  assetsFolder: "AI Assets",
  imageModel: "gpt-image-1",
  visionModel: ""
};

export interface MemoryChunk {
  id: string;
  filePath: string;
  heading: string;
  text: string;
  hash: string;
  updatedAt: number;
  terms: string[];
  embedding?: number[];
  embeddingModel?: string;
}

export interface SearchResult extends MemoryChunk {
  score: number;
  bm25Score?: number;
  semanticScore?: number;
  rerankScore?: number;
}

export interface Citation {
  filePath: string;
  heading: string;
  score: number;
  snippet: string;
}

export interface WebSource {
  title: string;
  url: string;
  snippet?: string;
}

export interface UsageInfo {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  latencyMs?: number;
  estimatedCostUsd?: number;
}

export interface FileActionProposal {
  operation: "create" | "modify" | "delete";
  path: string;
  content: string;
  reason?: string;
}

export interface FileActionLog {
  id: string;
  timestamp: number;
  operation: "create" | "modify" | "delete";
  path: string;
  status: "applied" | "rejected" | "failed";
  reason?: string;
  error?: string;
}

export interface UsageLogEntry {
  timestamp: number;
  model: string;
  provider: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  estimatedCostUsd: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  model?: string;
  citations?: Citation[];
  webSources?: WebSource[];
  usage?: UsageInfo;
  cancelled?: boolean;
  error?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface MemoryDatabase {
  version: 5;
  chunks: Record<string, MemoryChunk>;
  sessions: Record<string, ChatSession>;
  activeSessionId: string | null;
  hiddenRelatedPaths: Record<string, string[]>;
  actionHistory: FileActionLog[];
  usageLog: UsageLogEntry[];
}

export interface VaultAiModel {
  id: string;
  name?: string;
  capabilities?: string[];
}

export interface ChatResponse {
  content: string;
  usage?: UsageInfo;
  webSources?: WebSource[];
  model?: string;
  latencyMs: number;
}
