/**
 * Načítání statických datových souborů (latest.json, archive/index.json, archive/YYYY-MM-DD.json).
 * Používá relativní cesty, takže funguje jak na kořenové doméně, tak na GitHub Pages podcestě.
 */

const DATA_ROOT = './data';

async function fetchJson(url) {
  const separator = url.includes('?') ? '&' : '?';
  const cacheBust = `${url}${separator}t=${Math.floor(Date.now() / 60000)}`;
  const resp = await fetch(cacheBust, { cache: 'no-cache' });
  if (!resp.ok) {
    throw new Error(`Nepodařilo se načíst ${url} (HTTP ${resp.status})`);
  }
  return resp.json();
}

export async function loadLatestEdition() {
  return fetchJson(`${DATA_ROOT}/latest.json`);
}

export async function loadArchiveIndex() {
  try {
    const data = await fetchJson(`${DATA_ROOT}/archive/index.json`);
    return Array.isArray(data.editions) ? data.editions : [];
  } catch {
    return [];
  }
}

export async function loadArchiveEdition(dateStr) {
  return fetchJson(`${DATA_ROOT}/archive/${encodeURIComponent(dateStr)}.json`);
}

export function resolveAssetUrl(relativePath) {
  if (!relativePath) return '';
  if (/^https?:\/\//i.test(relativePath)) return relativePath;
  const cleaned = relativePath.replace(/^\.?\//, '');
  return `./${cleaned}`;
}
