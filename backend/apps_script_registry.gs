/**
 * Google Apps Script registr Web Push odběratelů + bezpečný spouštěč ranního briefingu pro Přehled HN.
 *
 * NASTAVENÍ V GOOGLE APPS SCRIPTU (Nastavení projektu -> Vlastnosti skriptu / Script Properties):
 *   1. PUSH_REGISTRY_TOKEN   = váš tajný čtecí token (stejný jako v GitHub Secrets)
 *   2. GITHUB_DISPATCH_TOKEN = GitHub Fine-Grained Personal Access Token s oprávněním:
 *                              Repository: vojtav6-prog/prehled-hn -> Actions: Read and write
 *   3. GITHUB_REPO           = (volitelné) výchozí: "vojtav6-prog/prehled-hn"
 *   4. GITHUB_WORKFLOW       = (volitelné) výchozí: "daily-briefing.yml"
 *
 * NASAZENÍ:
 *   Nasadit -> Nové nasazení (nebo Spravovat nasazení -> Upravit -> Nová verze)
 *   Typ: Webová aplikace | Spustit jako: Já | Přístup: Kdokoli
 */

const SHEET_NAME = 'Subscriptions';
const TRIGGER_COOLDOWN_MS = 15 * 60 * 1000; // 15 minut ochrana proti opakovanému spuštění

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(['endpoint', 'subscription_json', 'updated_at']);
  }
  return sheet;
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

/**
 * GET ?token=<PUSH_REGISTRY_TOKEN>
 * Vrátí seznam všech aktivních Web Push odběrů pro GitHub Actions backend.
 */
function doGet(e) {
  const props = PropertiesService.getScriptProperties();
  const expectedToken = (props.getProperty('PUSH_REGISTRY_TOKEN') || '').trim();
  const providedToken = ((e && e.parameter && e.parameter.token) || '').trim();

  if (!expectedToken || providedToken !== expectedToken) {
    return jsonResponse_({ ok: false, error: 'Unauthorized' });
  }

  const sheet = getSheet_();
  const rows = sheet.getDataRange().getValues();
  const subscriptions = [];

  for (let i = 1; i < rows.length; i++) {
    const rawJson = rows[i][1];
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(String(rawJson));
      if (parsed && parsed.endpoint && parsed.keys) {
        subscriptions.push(parsed);
      }
    } catch (err) {
      // Poškozený řádek přeskočíme
    }
  }

  return jsonResponse_({
    ok: true,
    count: subscriptions.length,
    subscriptions: subscriptions,
  });
}

/**
 * POST (Content-Type: text/plain;charset=utf-8 – bez CORS preflight)
 * Podporované akce:
 *   - { "action": "subscribe", "subscription": {...} }
 *   - { "action": "unsubscribe", "endpoint": "...", "subscription": {...} }
 *   - { "action": "trigger_briefing" }  (spustí GitHub Actions workflow_dispatch s 15min zámkem)
 */
function doPost(e) {
  let payload = {};
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    payload = JSON.parse(raw);
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Invalid JSON payload' });
  }

  const action = String(payload.action || '').trim();

  if (action === 'subscribe') {
    return handleSubscribe_(payload.subscription);
  }

  if (action === 'unsubscribe') {
    const endpoint =
      (payload.endpoint && String(payload.endpoint)) ||
      (payload.subscription && payload.subscription.endpoint && String(payload.subscription.endpoint)) ||
      '';
    return handleUnsubscribe_(endpoint);
  }

  if (action === 'trigger_briefing') {
    return handleTriggerBriefing_();
  }

  return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
}

function handleSubscribe_(subscription) {
  if (!subscription || !subscription.endpoint || !subscription.keys) {
    return jsonResponse_({ ok: false, error: 'Invalid PushSubscription' });
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getSheet_();
    const endpoint = String(subscription.endpoint).trim();
    const serialized = JSON.stringify(subscription);
    const nowIso = new Date().toISOString();

    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === endpoint) {
        sheet.getRange(i + 1, 2, 1, 2).setValues([[serialized, nowIso]]);
        return jsonResponse_({ ok: true, action: 'subscribe', updated: true });
      }
    }

    sheet.appendRow([endpoint, serialized, nowIso]);
    return jsonResponse_({ ok: true, action: 'subscribe', created: true });
  } finally {
    lock.releaseLock();
  }
}

function handleUnsubscribe_(endpoint) {
  const cleanEndpoint = String(endpoint || '').trim();
  if (!cleanEndpoint) {
    return jsonResponse_({ ok: false, error: 'Missing endpoint' });
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getSheet_();
    const rows = sheet.getDataRange().getValues();
    let removed = 0;

    for (let i = rows.length - 1; i >= 1; i--) {
      if (String(rows[i][0]).trim() === cleanEndpoint) {
        sheet.deleteRow(i + 1);
        removed += 1;
      }
    }

    return jsonResponse_({ ok: true, action: 'unsubscribe', removed: removed });
  } finally {
    lock.releaseLock();
  }
}

function handleTriggerBriefing_() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const props = PropertiesService.getScriptProperties();
    const nowMs = Date.now();
    const lastMs = Number(props.getProperty('LAST_TRIGGER_MS') || '0');
    const elapsedMs = nowMs - lastMs;

    if (lastMs > 0 && elapsedMs < TRIGGER_COOLDOWN_MS) {
      const retryAfterSec = Math.ceil((TRIGGER_COOLDOWN_MS - elapsedMs) / 1000);
      return jsonResponse_({
        ok: true,
        triggered: false,
        cooldown: true,
        retry_after_sec: retryAfterSec,
      });
    }

    const ghToken = (props.getProperty('GITHUB_DISPATCH_TOKEN') || '').trim();
    if (!ghToken) {
      return jsonResponse_({
        ok: false,
        error: 'GITHUB_DISPATCH_TOKEN není nastaven ve Script Properties.',
      });
    }

    const repo = (props.getProperty('GITHUB_REPO') || 'vojtav6-prog/prehled-hn').trim();
    const workflow = (props.getProperty('GITHUB_WORKFLOW') || 'daily-briefing.yml').trim();
    const dispatchUrl =
      'https://api.github.com/repos/' + repo + '/actions/workflows/' + workflow + '/dispatches';

    const resp = UrlFetchApp.fetch(dispatchUrl, {
      method: 'post',
      contentType: 'application/json',
      headers: {
        Authorization: 'Bearer ' + ghToken,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'PrehledHN-AppsScript',
      },
      payload: JSON.stringify({ ref: 'main' }),
      muteHttpExceptions: true,
    });

    const code = resp.getResponseCode();
    if (code >= 200 && code < 300) {
      props.setProperty('LAST_TRIGGER_MS', String(nowMs));
      return jsonResponse_({
        ok: true,
        triggered: true,
        cooldown: false,
      });
    }

    return jsonResponse_({
      ok: false,
      error: 'GitHub API HTTP ' + code + ': ' + resp.getContentText().slice(0, 200),
    });
  } finally {
    lock.releaseLock();
  }
}
