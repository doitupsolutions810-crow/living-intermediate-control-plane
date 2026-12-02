import test from "node:test";
import assert from "node:assert/strict";
import { createGrokBotResearchProvider } from "../src/research/grok-bot-provider.mjs";

const task = () => ({
  task_id: "research-task-123",
  objective: "Collect public evidence about this test objective",
  budget: { max_steps: 6, max_duration_seconds: 12 }
});

function jsonResponse(status, value) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async text() { return JSON.stringify(value); }
  };
}

const acknowledgement = () => ({
  schema: "avrone-i2.grok-dispatch-job/v1",
  task_id: "research-task-123",
  status: "queued",
  created_at: "2026-12-02T07:00:00.000Z"
});

const completion = (taskId = "research-task-123") => ({
  schema: "avrone-i2.grok-dispatch-job/v1",
  task_id: "research-task-123",
  status: "completed",
  result: {
    schema: "avrone-i2.grok-dispatch-response/v1",
    task_id: taskId,
    status: "completed",
    agent_id: "grok-researcher",
    started_at: "2026-12-02T07:00:00.000Z",
    completed_at: "2026-12-02T07:00:02.000Z",
    results: [
      { url: "https://example.org/primary", title: "Primary source", content: "Page excerpt", published_date: "2026-11-30" },
      { url: "https://outside.test/nope", title: "Outside", content: "must be filtered" },
      { url: "http://example.org/insecure", title: "Insecure", content: "must be filtered" }
    ]
  }
});

function createProvider(fetchImpl, extra = {}) {
  return createGrokBotResearchProvider({
    baseUrl: "https://grok.example.org",
    token: "dispatch-secret",
    apiToken: "api-secret",
    pollIntervalMs: 100,
    fetchImpl,
    ...extra
  });
}

test("Grok-Bot provider fails closed when endpoint credentials are missing", async () => {
  const provider = createGrokBotResearchProvider({ baseUrl: "", token: "" });
  assert.equal(provider.ready, false);
  await assert.rejects(() => provider.search({ query: "test", task: task(), allowedDomains: ["example.org"] }), /must be configured/);
});

test("Grok-Bot provider submits a bounded job and polls for task-bound evidence", async () => {
  const calls = [];
  const provider = createProvider(async (url, options) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (options.method === "POST") return jsonResponse(202, acknowledgement());
    return jsonResponse(200, completion());
  });
  const controller = new AbortController();
  const results = await provider.search({
    query: "public evidence",
    maxResults: 4,
    allowedDomains: ["example.org"],
    task: task(),
    signal: controller.signal
  });
  assert.equal(calls[0].url, "https://grok.example.org/api/avrone/research/jobs");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.headers["x-avrone-i2-dispatch-token"], "dispatch-secret");
  assert.equal(calls[0].options.headers.authorization, "Bearer api-secret");
  assert.equal(calls[0].body.max_duration_seconds, 12);
  assert.equal(calls[0].body.max_results, 4);
  assert.equal(calls[1].url, "https://grok.example.org/api/avrone/research/jobs/research-task-123");
  assert.equal(calls[1].options.method, "GET");
  assert.equal(results.length, 1);
  assert.equal(results[0].content, "Page excerpt");
});

test("Grok-Bot provider waits through queued state and rejects mismatched result task IDs", async () => {
  let statusPolls = 0;
  const provider = createProvider(async (_url, options) => {
    if (options.method === "POST") return jsonResponse(202, acknowledgement());
    statusPolls += 1;
    return jsonResponse(200, statusPolls === 1
      ? { schema: "avrone-i2.grok-dispatch-job/v1", task_id: "research-task-123", status: "running" }
      : completion("other-task"));
  });
  await assert.rejects(() => provider.search({
    query: "public evidence", allowedDomains: ["example.org"], task: task()
  }), /did not match the AVRONE-I2 dispatch contract/);
  assert.equal(statusPolls, 2);
});

test("Grok-Bot provider accepts an idempotent terminal acknowledgement and returns the stored failure", async () => {
  let calls = 0;
  const provider = createProvider(async (_url, options) => {
    calls += 1;
    if (options.method === "POST")
      return jsonResponse(202, { ...acknowledgement(), status: "failed" });
    return jsonResponse(200, {
      schema: "avrone-i2.grok-dispatch-job/v1",
      task_id: "research-task-123",
      status: "failed",
      error: { code: "DISPATCH_FAILED", message: "stored terminal failure" }
    });
  });
  await assert.rejects(() => provider.search({
    query: "public evidence", allowedDomains: ["example.org"], task: task()
  }), /stored terminal failure/);
  assert.equal(calls, 2);
});

test("Grok-Bot provider rejects non-HTTPS endpoints and invalid acknowledgements", async () => {
  const insecure = createGrokBotResearchProvider({ baseUrl: "http://grok.example.org", token: "secret" });
  assert.equal(insecure.ready, false);
  const bad = createProvider(async () => jsonResponse(202, { task_id: "wrong", status: "queued" }));
  await assert.rejects(() => bad.search({
    query: "public evidence", allowedDomains: ["example.org"], task: task()
  }), /invalid queued-job acknowledgement/);
});

test("Grok-Bot provider caps streamed status responses before JSON parsing", async () => {
  let requests = 0;
  const provider = createProvider(async (_url, options) => {
    requests += 1;
    if (options.method === "POST") return jsonResponse(202, acknowledgement());
    return {
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(150_000)));
          controller.close();
        }
      })
    };
  });
  await assert.rejects(() => provider.search({
    query: "public evidence", allowedDomains: ["example.org"], task: task()
  }), /exceeded the configured output limit/);
  assert.equal(requests, 2);
});

test("Grok-Bot provider requests remote cancellation when its caller aborts", async () => {
  const controller = new AbortController();
  const methods = [];
  const provider = createProvider(async (_url, options) => {
    methods.push(options.method);
    if (options.method === "POST") return jsonResponse(202, acknowledgement());
    if (options.method === "GET") return jsonResponse(200, {
      schema: "avrone-i2.grok-dispatch-job/v1",
      task_id: "research-task-123",
      status: "running"
    });
    return jsonResponse(202, { ok: true, status: "cancel_requested" });
  });
  const pending = provider.search({
    query: "public evidence", allowedDomains: ["example.org"], task: task(), signal: controller.signal
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort(new Error("caller stopped"));
  await assert.rejects(() => pending, /caller stopped/);
  assert.deepEqual(methods, ["POST", "GET", "DELETE"]);
});
