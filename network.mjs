// Bounded request lifecycle. Never replay a mutation or cache authenticated data.
export class RequestFailure extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "RequestFailure";
    this.code = code;
  }
}
export const recoverable = e => ["offline", "timeout", "network", "server"].includes(e?.code);

export async function requestJSON(url, init = {}, options = {}) {
  const { signal, timeout = 12000, retries = 0, fetcher = globalThis.fetch,
    online = () => globalThis.navigator?.onLine !== false, delay = 450 } = options;
  const readOnly = !init.method || init.method.toUpperCase() === "GET";
  const maxRetries = readOnly ? Math.min(1, Math.max(0, retries)) : 0;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new RequestFailure("cancelled");
    if (!online()) throw new RequestFailure("offline");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    try {
      const response = await fetcher(url, { ...init, signal: controller.signal, cache: "no-store" });
      let data;
      try { data = await response.json(); }
      catch (e) {
        if (controller.signal.aborted) throw e;
        if (response.ok) throw new RequestFailure("invalid_response");
        data = {};
      }
      if ([500, 502, 503, 504].includes(response.status) && attempt < maxRetries)
        throw new RequestFailure("server");
      return { ok: response.ok, status: response.status, data };
    } catch (e) {
      const err = signal?.aborted ? new RequestFailure("cancelled")
        : timedOut ? new RequestFailure("timeout")
        : !online() ? new RequestFailure("offline")
        : e instanceof RequestFailure ? e : new RequestFailure("network");
      if (attempt >= maxRetries || !recoverable(err) || err.code === "offline") throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}
