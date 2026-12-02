const JOB_SCHEMA = "avrone-i2.grok-dispatch-job/v1";
const RESPONSE_SCHEMA = "avrone-i2.grok-dispatch-response/v1";
const MAX_RESPONSE_CHARS = 140_000;
const MAX_RESULTS = 10;
const MAX_EXCERPT_CHARS = 10_000;

async function readCappedResponse(response, maximumBytes) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maximumBytes) {
    try { await response.body?.cancel?.(); } catch {}
    throw new Error("Grok-Bot response exceeded the configured output limit");
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Grok-Bot response exceeded the configured output limit");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(bytes);
  }
  const raw = await response.text();
  if (new TextEncoder().encode(raw).byteLength > maximumBytes)
    throw new Error("Grok-Bot response exceeded the configured output limit");
  return raw;
}

async function readJson(response, maximumBytes = MAX_RESPONSE_CHARS) {
  const raw = await readCappedResponse(response, maximumBytes);
  try { return JSON.parse(raw); } catch { throw new Error("Grok-Bot returned invalid JSON"); }
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error("dispatch polling canceled"));
    const timer = setTimeout(done, ms);
    function done() { signal?.removeEventListener("abort", abort); resolve(); }
    function abort() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal.reason || new Error("dispatch polling canceled"));
    }
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

function endpoint(baseUrl, allowHttp) {
  if (!baseUrl) return null;
  let base;
  try { base = new URL(baseUrl); } catch { return null; }
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(base.hostname.replace(/^\\[|\\]$/g, ""));
  if (base.username || base.password || base.search || base.hash) return null;
  if (base.protocol !== "https:" && !(allowHttp && localHost && base.protocol === "http:")) return null;
  return { base, collection: new URL("/api/avrone/research/jobs", base).toString() };
}

function allowedUrl(raw, domains) {
  let url;
  try { url = new URL(String(raw)); } catch { return false; }
  const host = url.hostname.toLowerCase().replace(/\\.$/, "");
  return url.protocol === "https:" && !url.username && !url.password && (!url.port || url.port === "443") &&
    domains.some(domain => host === domain || host.endsWith("." + domain));
}

function validateResult(payload, taskId) {
  const responseKeys = new Set(["schema", "task_id", "status", "agent_id", "started_at", "completed_at", "results"]);
  if (!payload || Object.keys(payload).some(key => !responseKeys.has(key)) ||
      payload.schema !== RESPONSE_SCHEMA || payload.task_id !== taskId ||
      payload.status !== "completed" || payload.agent_id !== "grok-researcher" ||
      !Number.isFinite(Date.parse(payload.started_at)) || !Number.isFinite(Date.parse(payload.completed_at)) ||
      !Array.isArray(payload.results) || payload.results.length > MAX_RESULTS) {
    throw new Error("Grok-Bot response did not match the AVRONE-I2 dispatch contract");
  }
  return payload;
}

export function createGrokBotResearchProvider({
  baseUrl = process.env.AVRONE_GROK_BOT_URL,
  token = process.env.AVRONE_GROK_BOT_TOKEN,
  apiToken = process.env.AVRONE_GROK_BOT_API_TOKEN,
  allowHttp = process.env.AVRONE_GROK_BOT_ALLOW_HTTP === "true",
  pollIntervalMs = Number(process.env.AVRONE_GROK_BOT_POLL_INTERVAL_MS || 500),
  fetchImpl = fetch,
  now = () => Date.now()
} = {}) {
  const target = endpoint(baseUrl, allowHttp);
  const ready = Boolean(target && token);
  const interval = Math.max(100, Math.min(5000, Number(pollIntervalMs) || 500));
  return {
    name: "grok-bot",
    ready,
    supportedClassifications: ["public"],
    async search({ query, maxResults = 5, allowedDomains = [], signal, task } = {}) {
      if (!ready) throw new Error("AVRONE_GROK_BOT_URL and AVRONE_GROK_BOT_TOKEN must be configured; HTTPS is required outside explicit localhost development");
      if (!task || typeof task.task_id !== "string" || typeof task.objective !== "string")
        throw new Error("Grok-Bot dispatch requires the validated AVRONE-I2 task context");
      const domains = [...new Set(allowedDomains.map(value => String(value).toLowerCase().replace(/\\.$/, "")))];
      if (!domains.length || domains.length > 100) throw new Error("Grok-Bot dispatch requires a bounded source-domain allowlist");
      const headers = {
        "content-type": "application/json",
        "x-avrone-i2-dispatch-token": token,
        authorization: "Bearer " + (apiToken || token)
      };
      const body = {
        schema: "avrone-i2.grok-dispatch-request/v1",
        task_id: task.task_id,
        objective: task.objective || query,
        allowed_domains: domains,
        max_results: Math.max(1, Math.min(MAX_RESULTS, Number(maxResults) || 5)),
        max_steps: Math.max(1, Math.min(500, Number(task.budget?.max_steps) || 8)),
        max_duration_seconds: Math.max(1, Math.min(30, Number(task.budget?.max_duration_seconds) || 30))
      };
      const jobUrl = new URL("/api/avrone/research/jobs/" + encodeURIComponent(task.task_id), target.base).toString();
      let submitted = false;
      try {
        const acceptedResponse = await fetchImpl(target.collection, {
          method: "POST", redirect: "error", headers, body: JSON.stringify(body), signal
        });
        if (acceptedResponse.status !== 202) {
          const acceptedError = await readJson(acceptedResponse, 16_000);
          throw Object.assign(new Error(acceptedError?.error || "Grok-Bot queue rejected the task with HTTP " + acceptedResponse.status), {
            code: acceptedError?.code || (acceptedResponse.status === 401 ? "GROK_BOT_UNAUTHORIZED" : "GROK_BOT_QUEUE_REJECTED"),
            statusCode: acceptedResponse.status
          });
        }
        const accepted = await readJson(acceptedResponse, 16_000);
        if (!accepted || accepted.schema !== JOB_SCHEMA || accepted.task_id !== task.task_id ||
            !["queued", "running", "completed", "failed", "canceled"].includes(accepted.status))
          throw new Error("Grok-Bot returned an invalid queued-job acknowledgement");
        submitted = true;
        const deadline = now() + body.max_duration_seconds * 1000 + 10_000;
        for (;;) {
          if (signal?.aborted) throw signal.reason || new Error("Grok-Bot dispatch canceled");
          if (now() > deadline)
            throw Object.assign(new Error("Grok-Bot queued job exceeded the caller polling deadline"), { code: "GROK_BOT_POLL_TIMEOUT" });
          const statusResponse = await fetchImpl(jobUrl, { method: "GET", redirect: "error", headers, signal });
          if (!statusResponse.ok) {
            const statusError = await readJson(statusResponse, 16_000);
            throw Object.assign(new Error(statusError?.error || "Grok-Bot job status returned HTTP " + statusResponse.status), {
              code: statusError?.code || "GROK_BOT_STATUS_FAILED", statusCode: statusResponse.status
            });
          }
          const job = await readJson(statusResponse);
          if (!job || job.schema !== JOB_SCHEMA || job.task_id !== task.task_id ||
              !["queued", "running", "completed", "failed", "canceled"].includes(job.status))
            throw new Error("Grok-Bot returned an invalid job status envelope");
          if (job.status === "completed") {
            const result = validateResult(job.result, task.task_id);
            return result.results.slice(0, MAX_RESULTS).filter(item =>
              item && allowedUrl(item.url, domains) && typeof (item.content || item.excerpt) === "string"
            ).map(item => ({
              url: item.url,
              title: String(item.title || "").slice(0, 512),
              content: String(item.content || item.excerpt).trim().slice(0, MAX_EXCERPT_CHARS),
              ...(typeof item.published_date === "string" ? { published_date: item.published_date } : {})
            })).filter(item => item.content);
          }
          if (job.status === "failed")
            throw Object.assign(new Error(job.error?.message || "Grok-Bot research job failed"), {
              code: job.error?.code || "GROK_BOT_JOB_FAILED", statusCode: 502
            });
          if (job.status === "canceled")
            throw Object.assign(new Error("Grok-Bot research job was canceled"), { code: "GROK_BOT_CANCELED", statusCode: 499 });
          await delay(interval, signal);
        }
      } catch (error) {
        if (submitted && (signal?.aborted || error?.code === "GROK_BOT_POLL_TIMEOUT")) {
          try {
            await fetchImpl(jobUrl, {
              method: "DELETE", redirect: "error", headers, signal: AbortSignal.timeout(2000)
            });
          } catch {}
        }
        throw error;
      }
    }
  };
}
