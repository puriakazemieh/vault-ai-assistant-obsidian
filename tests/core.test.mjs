import test from "node:test";
import assert from "node:assert/strict";
import esbuild from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const tempDir = mkdtempSync(join(tmpdir(), "vault-ai-tests-"));

async function bundle(entry) {
  const outfile = join(tempDir, `${Math.random().toString(36).slice(2)}.mjs`);
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    external: ["obsidian"]
  });
  return import(pathToFileURL(outfile).href);
}

test.after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

test("stream-parser: completion, delta, SSE lines, [DONE], error, usage, Persian norm", async () => {
  const mod = await bundle("src/stream-parser.ts");

  // Non-streaming JSON completion
  assert.equal(
    mod.parseCompletionContent({ choices: [{ message: { content: "سلام" } }] }),
    "سلام"
  );
  assert.equal(mod.parseCompletionContent({ choices: [] }), null);

  // Streaming SSE delta (OpenAI / NaraRouter standard)
  const delta = mod.parseStreamDelta({ choices: [{ delta: { content: "جهان" }, finish_reason: null }] });
  assert.equal(delta.content, "جهان");
  assert.equal(delta.done, false);

  const finalChunk = mod.parseStreamDelta({
    choices: [{ delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
  });
  assert.equal(finalChunk.done, true);
  assert.deepEqual(finalChunk.usage, { promptTokens: 10, completionTokens: 20, totalTokens: 30 });

  // Error payload in stream
  const errChunk = mod.parseStreamDelta({ error: { message: "rate limit" } });
  assert.equal(errChunk.error, "rate limit");
  assert.equal(errChunk.done, true);

  // SSE line buffering
  const p1 = mod.parseSseLines("", "data: {\"a\":1}\n\ndata: [DONE]\n\ndata: {\"b");
  assert.deepEqual(p1.events, ["{\"a\":1}", "[DONE]"]);
  assert.equal(p1.remaining, "data: {\"b");
  const p2 = mod.parseSseLines(p1.remaining, "\":2}\n");
  assert.deepEqual(p2.events, ["{\"b\":2}"]);

  // Persian normalization
  assert.equal(mod.normalizePersianText("ي ك\u200Cها"), "ی ک ها");

  // Cost estimation
  const cost = mod.estimateCostUsd({ promptTokens: 1_000_000, completionTokens: 500_000 }, 1, 2);
  assert.equal(cost, 2);
});

test("stream-parser: extracts web sources from annotations and citations", async () => {
  const mod = await bundle("src/stream-parser.ts");
  const sources = mod.extractWebSources({
    choices: [{
      message: {
        content: "hi",
        annotations: [{ url_citation: { title: "Docs", url: "https://example.com" } }]
      }
    }],
    citations: ["https://other.example"]
  });
  assert.equal(sources.length, 2);
  assert.equal(sources[0].title, "Docs");
  assert.equal(sources[1].url, "https://other.example");
});
