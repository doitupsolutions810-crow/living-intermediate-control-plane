import test from "node:test";
import assert from "node:assert/strict";
import { createGrokBotResearchProvider } from "../src/research/grok-bot-provider.mjs";

const task = () => ({
  task_id: "research-task-123",
  objective: "Collect public evidence about this test objective",
  budget: { max_steps: 6, max_duration_seconds: 12 }
});

test("Grok-Bot provider fails closed when endpoint credentials are missing", async () => {
  const provider = createGrokBotResearchProvider({ baseUrl: "", token: "" });
  assert.equal(provider.ready, false);
  await assert.rejects(() => provider.search({ query: "test", task: task(), allowedDomains: ["example.org"] }), /must be configured/);
});

test("Grok-Bot provider sends a bounded contract and validates task-bound evidence", async () => {
  let request;
  const provider = createGrokBotResearchProvider({
    baseUrl: "https://grok.example.org",
    token: "dispatch-secret",
    apiToken: "api-secret",
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            schema: "avrone-i2.grok-dispatch-response/v1",
            task_id: "research-task-123",
            status: "completed",
            agent_id: "grok-researcher",
            started_at: "2026-12-02T00:00:00.000Z",
            completed_at: "2026-12-02T00:00:01.000Z",
            results: [
              { url: "https://example.org/primary", title: "Primary source", content: "Page excerpt", published_date: "2026-11-30" },
              { url: "https://outside.test/nope", title: "Outside", content: "must be filtered" },
              { url: "http://example.org/insecure", title: "Insecure", content: "must be filtered" }
            ]
          });
        }
      };
    }
  });
  const controller = new AbortController();
  const results = await provider.search({
    query: "public evidence",
    maxResults: 4,
    allowedDomains: ["example.org"],
    task: task(),
    signal: controller.signal
  });
  assert.equal(request.url, "https://grok.example.org/api/avrone/research/dispatch");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.options.headers["x-avrone-i2-dispatch-token"], "dispatch-secret");
  assert.equal(request.options.headers.authorization, "Bearer api-secret");
  assert.equal(request.body.max_duration_seconds, 12);
  assert.equal(request.body.max_results, 4);
  assert.equal(results.length, 1);
  assert.equal(results[0].content, "Page excerpt");
});

test("Grok-Bot provider rejects mismatched task IDs and redirects", async () => {
  const provider = createGrokBotResearchProvider({
    baseUrl: "https://grok.example.org",
    token: "secret",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          schema: "avrone-i2.grok-dispatch-response/v1",
          task_id: "different-task",
          status: "completed",
          agent_id: "grok-researcher",
          started_at: "2026-12-02T00:00:00.000Z",
          completed_at: "2026-12-02T00:00:01.000Z",
          results: []
        });
      }
    })
  });
  await assert.rejects(() => provider.search({
    query: "public evidence", allowedDomains: ["example.org"], task: task()
  }), /did not match/);
  const insecure = createGrokBotResearchProvider({
    baseUrl: "http://grok.example.org",
    token: "secret"
  });
  assert.equal(insecure.ready, false);
});

test("Grok-Bot provider caps streamed response bodies before JSON parsing", async () => {
  const provider = createGrokBotResearchProvider({
    baseUrl: "https://grok.example.org",
    token: "secret",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(150_000)));
          controller.close();
        }
      })
    })
  });
  await assert.rejects(() => provider.search({
    query: "public evidence", allowedDomains: ["example.org"], task: task()
  }), /exceeded the configured output limit/);
});
