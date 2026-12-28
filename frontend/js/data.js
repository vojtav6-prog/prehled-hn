/**
 * Načítání statických datových souborů s timeoutem (prevence zablokování na mobilní síti).
 */

const DATA_ROOT = './data';
const FETCH_TIMEOUT_MS = 8500;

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

export async function loadPushConfig() {
  try {
    const cfg = await fetchJson(`${DATA_ROOT}/push-config.json`);
    return {
      vapid_public_key: typeof cfg?.vapid_public_key === 'string' ? cfg.vapid_public_key.trim() : '',
    };
  } catch {
    return { vapid_public_key: '' };
  }
}

export function resolveAssetUrl(relativePath) {
  if (!relativePath) return '';
  if (/^https?:\/\//i.test(relativePath)) return relativePath;
  const cleaned = relativePath.replace(/^\.?\//, '');
  return `./${cleaned}`;
}
