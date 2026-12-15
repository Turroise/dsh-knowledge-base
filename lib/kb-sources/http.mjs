/**
 * · 共享 HTTP 小工具（只有 node 内置能力，fetch 可注入以便离线测试）。
 *
 * Every connector goes through `requestJson`, so status → error-code mapping,
 * timeouts, response size caps and error-message sanitisation are implemented
 * exactly once. `sanitize` is passed in by the caller (it knows the secrets).
 */

export const DEFAULT_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

function failure(status, code, message, extra) {
  const error = { code, message };
  if (extra !== null && typeof extra === "object") Object.assign(error, extra);
  return { status, body: { ok: false, error } };
}

/** Map an HTTP status to the host's error contract. */
export function statusFailure(status, message, extra) {
  if (status === 401) return failure(401, "unauthorized", message, extra);
  if (status === 403) return failure(403, "forbidden", message, extra);
  if (status === 404) return failure(404, "upstream_not_found", message, extra);
  if (status === 429) return failure(429, "rate_limited", message, extra);
  if (status >= 400 && status < 500) return failure(400, "upstream_rejected", message, extra);
  return failure(502, "upstream_error", message, extra);
}

async function readCapped(response, maxBytes) {
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) return { tooLarge: true, buffer: buffer.subarray(0, maxBytes) };
  return { tooLarge: false, buffer };
}

/**
 * One HTTP call. Returns {ok:true,status,headers,json,buffer} or {ok:false,status,body}.
 * `json:false` keeps the raw buffer (PDF/file downloads).
 */
export async function requestJson(opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : globalThis.fetch;
  const url = options.url;
  const headers = { accept: "application/json", ...(options.headers || {}) };
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : DEFAULT_MAX_BYTES;
  const sanitize = typeof options.sanitize === "function" ? options.sanitize : (text) => text;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: options.method || "GET",
      headers,
      body: options.body === undefined ? undefined : options.body,
      redirect: options.redirect || "follow",
      signal: controller.signal
    });
  } catch (error) {
    clearTimeout(timer);
    const message = error && error.name === "AbortError"
      ? "request timed out after " + timeoutMs + " ms"
      : sanitize(error && error.message ? error.message : String(error));
    return failure(502, "upstream_unreachable", message, { url: sanitize(url) });
  }
  clearTimeout(timer);
  const status = Number.isInteger(response.status) ? response.status : 0;
  const headersOut = {};
  if (response.headers !== null && typeof response.headers === "object" && typeof response.headers.get === "function") {
    for (const key of ["link", "retry-after", "mendeley-count", "content-type", "zotero-server-id"]) {
      const value = response.headers.get(key);
      if (typeof value === "string" && value.length > 0) headersOut[key] = value;
    }
  }
  if (options.json === false) {
    let capped;
    try {
      capped = await readCapped(response, maxBytes);
    } catch (error) {
      return failure(502, "upstream_read_failed", sanitize(error && error.message ? error.message : String(error)));
    }
    if (capped.tooLarge) return failure(413, "payload_too_large", "upstream response exceeds " + maxBytes + " bytes");
    if (status < 200 || status >= 300) {
      const text = capped.buffer.toString("utf8");
      return statusFailure(status, sanitize("upstream returned HTTP " + status + (text.length > 0 ? ": " + text.slice(0, 300) : "")), {
        upstream_status: status,
        retry_after_ms: headersOut["retry-after"] !== undefined && Number.isFinite(Number(headersOut["retry-after"]))
          ? Math.round(Number(headersOut["retry-after"]) * 1000)
          : null
      });
    }
    return { ok: true, status, headers: headersOut, buffer: capped.buffer, bytes: capped.buffer.length };
  }
  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    return failure(502, "upstream_read_failed", sanitize(error && error.message ? error.message : String(error)));
  }
  if (Buffer.byteLength(text) > maxBytes) return failure(413, "payload_too_large", "upstream response exceeds " + maxBytes + " bytes");
  if (status < 200 || status >= 300) {
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed && (parsed.message || parsed.error || parsed.error_description) ? String(parsed.message || parsed.error || parsed.error_description) : text;
    } catch {
      detail = text;
    }
    return statusFailure(status, sanitize("upstream returned HTTP " + status + (detail ? ": " + detail.slice(0, 300) : "")), {
      upstream_status: status,
      retry_after_ms: headersOut["retry-after"] !== undefined && Number.isFinite(Number(headersOut["retry-after"]))
        ? Math.round(Number(headersOut["retry-after"]) * 1000)
        : null
    });
  }
  let json = null;
  try {
    json = text.length === 0 ? null : JSON.parse(text);
  } catch {
    return failure(502, "upstream_bad_json", "upstream returned non-JSON output");
  }
  return { ok: true, status, headers: headersOut, json, text };
}

/** `Link: <...>; rel="next"` -> the next URL, or null. */
export function nextLink(headers) {
  const raw = headers !== null && typeof headers === "object" ? headers.link : null;
  if (typeof raw !== "string" || raw.length === 0) return null;
  for (const part of raw.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part.trim());
    if (match !== null) return match[1];
  }
  return null;
}
