import { AppError } from './errors.js';

async function httpRequest(url, { method = 'GET', headers = {}, body, timeoutMs = 15000, fetchImpl = fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('A fetch implementation is required');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();

  let response;
  try {
    const init = {
      method,
      headers,
      signal: controller.signal,
      redirect: 'follow'
    };
    if (body !== undefined) init.body = body;
    response = await fetchImpl(url, init);
  } catch (error) {
    if (error?.name === 'AbortError' || /timed out|aborted/i.test(error?.message || '')) {
      throw new AppError(504, 'UPSTREAM_TIMEOUT', `Upstream request timed out after ${timeoutMs}ms`, { cause: error });
    }
    throw new AppError(502, 'UPSTREAM_UNREACHABLE', `Could not reach upstream service: ${error?.message || 'network error'}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }

  let text = '';
  try {
    text = typeof response.text === 'function' ? await response.text() : '';
  } catch {
    text = '';
  }

  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  const status = Number(response.status) || 0;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: response.headers,
    text,
    data
  };
}

/**
 * Performs a GET request using the global fetch API (injectable for tests),
 * enforces a timeout and returns a normalized response object.
 * Never throws for HTTP error statuses; only throws AppError for transport
 * failures or timeouts.
 */
export async function httpGet(url, options = {}) {
  return httpRequest(url, { ...options, method: 'GET' });
}

/**
 * Same as httpGet, but sends a POST request (body is forwarded as-is).
 */
export async function httpPost(url, options = {}) {
  return httpRequest(url, { ...options, method: 'POST' });
}
