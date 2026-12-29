/**
 * Načítání statických datových souborů a komunikace s Google Apps Script registrem Web Push odběratelů.
 */

const DATA_ROOT = './data';
const FETCH_TIMEOUT_MS = 8500;

export const DEFAULT_PUSH_REGISTRY_URL =
  'https://script.google.com/macros/s/AKfycbzpLSjM0RqHGapYryW_45KINB_flVJe1vnbBNl-4_8QB0i3nBtM4wahB0q0707NbRZEnQ/exec';

async function fetchJson(url) {
  const separator = url.includes('?') ? '&' : '?';
  const cacheBust = `${url}${separator}t=${Date.now()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const resp = await fetch(cacheBust, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Nepodařilo se načíst ${url} (HTTP ${resp.status})`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function loadLatestEdition() {
  return fetchJson(`${DATA_ROOT}/latest.json`);
}

export async function loadArchiveIndex() {
  try {
    const data = await fetchJson(`${DATA_ROOT}/archive/index.json`);
    const list = Array.isArray(data.editions) ? data.editions : [];
    return list.slice(0, 5);
  } catch {
    return [];
  }
}

export async function loadArchiveEdition(dateStr) {
  return fetchJson(`${DATA_ROOT}/archive/${encodeURIComponent(dateStr)}.json`);
}

export async function loadBreakingState() {
  try {
    const data = await fetchJson(`${DATA_ROOT}/breaking_state.json`);
    return data && typeof data === 'object' ? data : { latest_alert: null };
  } catch {
    return { latest_alert: null };
  }
}

export async function loadPushConfig() {
  try {
    const cfg = await fetchJson(`${DATA_ROOT}/push-config.json`);
    return {
      vapid_public_key: typeof cfg?.vapid_public_key === 'string' ? cfg.vapid_public_key.trim() : '',
      registry_url:
        typeof cfg?.registry_url === 'string' && cfg.registry_url.trim()
          ? cfg.registry_url.trim()
          : DEFAULT_PUSH_REGISTRY_URL,
    };
  } catch {
    return {
      vapid_public_key: '',
      registry_url: DEFAULT_PUSH_REGISTRY_URL,
    };
  }
}

async function postPushRegistry(registryUrl, payload, { timeoutMs = 28000 } = {}) {
  const url = (registryUrl || DEFAULT_PUSH_REGISTRY_URL).trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Content-Type: text/plain;charset=utf-8 zabrání CORS preflight (OPTIONS) u Google Apps Scriptu
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const bodyPreview = (await resp.text().catch(() => '')).slice(0, 300);
      const err = new Error(`Registr vrátil HTTP ${resp.status}`);
      err.stage = 'Kontrola služby';
      err.httpStatus = resp.status;
      err.responseBody = bodyPreview;
      throw err;
    }

    const text = await resp.text();
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.ok === false) {
          const err = new Error(parsed.error || 'Služba odmítla požadavek.');
          err.stage = parsed.stage || 'Kontrola služby';
          err.httpStatus = parsed.http_status ?? resp.status;
          err.responseBody = parsed.response_body || '';
          throw err;
        }
        return parsed;
      } catch (err) {
        if (err instanceof SyntaxError) {
          const parseErr = new Error('Služba nevrátila platnou odpověď JSON.');
          parseErr.stage = 'Neplatná odpověď služby';
          parseErr.httpStatus = resp.status;
          parseErr.responseBody = text.slice(0, 300);
          throw parseErr;
        }
        throw err;
      }
    }
    return { ok: true };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutErr = new Error('Požadavek vypršel (pomalá odpověď nebo přerušené připojení).');
      timeoutErr.name = 'AbortError';
      timeoutErr.isTransient = true;
      timeoutErr.stage = 'Spojení se službou';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function registerPushSubscription(registryUrl, subscription) {
  return postPushRegistry(registryUrl, {
    action: 'subscribe',
    subscription,
  });
}

export async function unregisterPushSubscription(registryUrl, subscription) {
  return postPushRegistry(registryUrl, {
    action: 'unsubscribe',
    subscription,
    endpoint: subscription?.endpoint || '',
  });
}

export async function triggerMorningBriefing(registryUrl) {
  return postPushRegistry(registryUrl, {
    action: 'trigger_briefing',
  });
}

export async function fetchWorkflowStatus(registryUrl) {
  return postPushRegistry(registryUrl, {
    action: 'workflow_status',
  });
}

export function resolveAssetUrl(relativePath) {
  if (!relativePath) return '';
  if (/^https?:\/\//i.test(relativePath)) return relativePath;
  const cleaned = relativePath.replace(/^\.?\//, '');
  return `./${cleaned}`;
}
