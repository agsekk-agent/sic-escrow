// Tiny JSON-RPC client: batched eth_call, retries with backoff, endpoint
// fallback. No wallet, no keys, no backend, no libraries.

export const DEFAULT_RPCS = [
  "https://mainnet.base.org",
  "https://base.llamarpc.com",
];

export const BASE_CHAIN_ID = 8453;

export const SELECTORS = {
  nextTaskId: "0xfdc3d8d7",
  getTask: "0x1d65e77e",
  version: "0xffa1ad74",
  feeBps: "0x24a9d853",
  owner: "0x8da5cb5b",
};

export class RpcError extends Error {
  constructor(message, { status = 0, endpoint = "", retryable = false } = {}) {
    super(message);
    this.name = "RpcError";
    this.status = status;
    this.endpoint = endpoint;
    this.retryable = retryable;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class RpcClient {
  /**
   * @param {string[]} urls endpoints, tried in order
   * @param {{retries?: number, onEndpointChange?: (url: string) => void}} opts
   */
  constructor(urls = DEFAULT_RPCS, opts = {}) {
    const cleaned = [];
    for (const u of urls) {
      const v = String(u || "").trim();
      if (!v) continue;
      let parsed;
      try {
        parsed = new URL(v);
      } catch {
        continue;
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      if (!cleaned.includes(v)) cleaned.push(v);
    }
    this.urls = cleaned.length ? cleaned : DEFAULT_RPCS;
    this.csv = crypto.randomUUID?.() ?? String(Math.random());
    this.retries = opts.retries ?? 2;
    this.onEndpointChange = opts.onEndpointChange ?? (() => {});
    this.stats = { requests: 0, calls: 0 };
  }

  endpoint(i = 0) {
    return this.urls[i % this.urls.length];
  }

  async #post(url, payload, signal) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      throw new RpcError(`network error: ${err.message}`, { endpoint: url, retryable: true });
    }
    this.stats.requests++;
    if (res.status === 429) {
      throw new RpcError("rate limited (HTTP 429)", { status: 429, endpoint: url, retryable: true });
    }
    if (!res.ok) {
      throw new RpcError(`HTTP ${res.status}`, {
        status: res.status,
        endpoint: url,
        retryable: res.status >= 500 || res.status === 408,
      });
    }
    try {
      return await res.json();
    } catch {
      throw new RpcError("endpoint returned invalid JSON", { endpoint: url, retryable: true });
    }
  }

  /**
   * Send one batch of eth_call requests. Returns results in the same order.
   * Throws RpcError if any call failed.
   */
  async #batchOnce(url, calls, signal) {
    const payload = calls.map((c, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: c.method ?? "eth_call",
      params: c.params ?? [{ to: c.to, data: c.data }, c.block ?? "latest"],
    }));
    const body = await this.#post(url, payload, signal);
    const items = Array.isArray(body) ? body : [body];
    const byId = new Map();
    for (const item of items) {
      if (item && item.id != null) byId.set(item.id, item);
      else if (item && item.error) byId.set(1, item);
    }
    if (byId.size === 0 && body?.error) {
      throw new RpcError(body.error.message || "RPC error", { endpoint: url, retryable: true });
    }
    const out = [];
    for (let i = 0; i < calls.length; i++) {
      const item = byId.get(i + 1);
      if (!item) {
        throw new RpcError("endpoint returned a partial batch", { endpoint: url, retryable: true });
      }
      if (item.error) {
        const code = item.error.code ?? 0;
        const retryable = code === -32005 || code === -32603 || code === 429;
        throw new RpcError(item.error.message || `RPC error ${code}`, {
          endpoint: url,
          status: code,
          retryable,
        });
      }
      if (item.result == null) {
        throw new RpcError("missing result", { endpoint: url, retryable: true });
      }
      out.push(item.result);
    }
    this.stats.calls += calls.length;
    return out;
  }

  /** One raw JSON-RPC call (used for eth_blockNumber and similar). */
  async raw(method, params = [], { signal } = {}) {
    const [result] = await this.batch([{ method, params }], { signal });
    return result;
  }

  /** Batch with endpoint fallback + exponential backoff. */
  async batch(calls, { signal } = {}) {
    const attempts = this.urls.length * (this.retries + 1);
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const url = this.endpoint(attempt);
      if (attempt > 0) {
        this.onEndpointChange(url);
        await sleep(Math.min(250 * 2 ** (attempt - 1), 2000) + Math.floor(Math.random() * 120));
      }
      try {
        return await this.#batchOnce(url, calls, signal);
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        lastError = err;
        if (!(err instanceof RpcError) || !err.retryable) throw err;
      }
    }
    throw lastError ?? new RpcError("all endpoints failed", { retryable: false });
  }

  /**
   * Run many calls politely: in small batches, with a short pause between
   * batches. `onBatch(done, total)` is called after every batch.
   */
  async mapCalls(calls, { batchSize = 6, gapMs = 120, signal, onBatch } = {}) {
    const results = [];
    for (let i = 0; i < calls.length; i += batchSize) {
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      const chunk = calls.slice(i, i + batchSize);
      const res = await this.batch(chunk, { signal });
      results.push(...res);
      onBatch?.(Math.min(i + batchSize, calls.length), calls.length);
      if (i + batchSize < calls.length) await sleep(gapMs);
    }
    return results;
  }
}
