/**
 * Google Apps Script registr Web Push odběratelů + spouštěč & monitoring GitHub Actions pro Přehled HN.
 *
 * NASTAVENÍ V GOOGLE APPS SCRIPTU (Nastavení projektu -> Vlastnosti skriptu / Script Properties):
 *   1. PUSH_REGISTRY_TOKEN   = váš tajný čtecí token (stejný jako v GitHub Secrets)
 *   2. GITHUB_DISPATCH_TOKEN = GitHub Fine-Grained Personal Access Token s oprávněním:
 *                              Repository: vojtav6-prog/prehled-hn -> Actions: Read and write
 *   3. GITHUB_REPO           = (volitelné) výchozí: "vojtav6-prog/prehled-hn"
 *   4. GITHUB_WORKFLOW       = (volitelné) výchozí: "daily-briefing.yml"
 *
 * PRVNÍ KROK PO ULOŽENÍ:
 *   1. V horní liště editoru vyberte funkci `testOpravneniAToken` a klikněte na Spustit (schválí oprávnění UrlFetchApp
 *      a v protokolu vypíše stav všech tokenů a spojení na GitHub).
 *   2. Klikněte na Nasadit -> Spravovat nasazení -> Upravit -> Nová verze -> Nasadit.
 */

const SHEET_NAME = 'Subscriptions';
const TRIGGER_COOLDOWN_MS = 15 * 60 * 1000; // 15 minut ochrana proti opakovanému spuštění

/**
 * Jednorázová diagnostická funkce – spusťte přímo v editoru Apps Scriptu.
 * Vynutí schválení oprávnění pro UrlFetchApp a ověří tokeny i přístup k GitHub API.
 */
function testOpravneniAToken() {
  const props = PropertiesService.getScriptProperties();
  const pushToken = (props.getProperty('PUSH_REGISTRY_TOKEN') || '').trim();
  const ghToken = (props.getProperty('GITHUB_DISPATCH_TOKEN') || '').trim();
  const repo = (props.getProperty('GITHUB_REPO') || 'vojtav6-prog/prehled-hn').trim();
  const workflow = (props.getProperty('GITHUB_WORKFLOW') || 'daily-briefing.yml').trim();

  Logger.log('=== TEST PŘEHLED HN APPS SCRIPT ===');
  Logger.log('PUSH_REGISTRY_TOKEN: ' + (pushToken ? 'OK (nastaven, délka ' + pushToken.length + ')' : 'CHYBÍ!'));
  Logger.log('GITHUB_DISPATCH_TOKEN: ' + (ghToken ? 'OK (nastaven, délka ' + ghToken.length + ')' : 'CHYBÍ!'));
  Logger.log('Cílový repozitář: ' + repo + ' / ' + workflow);

  const sheet = getSheet_();
  Logger.log('Tabulka "' + SHEET_NAME + '": OK (řádků celkem: ' + sheet.getLastRow() + ')');

  const url = 'https://api.github.com/repos/' + repo + '/actions/workflows/' + workflow + '/runs?per_page=1';
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'PrehledHN-AppsScript',
  };
  if (ghToken) {
    headers.Authorization = 'Bearer ' + ghToken;
  }

  try {
    const resp = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    });
    const code = resp.getResponseCode();
    const body = resp.getContentText().slice(0, 300);
    Logger.log('GitHub API test HTTP ' + code);
    if (code >= 200 && code < 300) {
      const parsed = JSON.parse(resp.getContentText());
      const latest = parsed.workflow_runs && parsed.workflow_runs[0];
      Logger.log(
        'SPOJENÍ NA GITHUB V POŘÁDKU! Poslední běh: #' +
          (latest ? latest.run_number + ' (' + latest.status + ' / ' + latest.conclusion + ')' : 'žádný')
      );
    } else {
      Logger.log('CHYBA GITHUB API: ' + body);
    }
  } catch (err) {
    Logger.log('CHYBA UrlFetchApp: ' + String(err));
  }
}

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
 * GET:
 *   - ?action=workflow_status          -> vrátí stav a % posledního běhu daily-briefing.yml
 *   - ?token=<PUSH_REGISTRY_TOKEN>     -> vrátí seznam všech aktivních Web Push odběrů pro backend
 */
function doGet(e) {
  const params = (e && e.parameter) || {};
  if (String(params.action || '').trim() === 'workflow_status') {
    return handleWorkflowStatus_();
  }

  const props = PropertiesService.getScriptProperties();
  const expectedToken = (props.getProperty('PUSH_REGISTRY_TOKEN') || '').trim();
  const providedToken = String(params.token || '').trim();

  if (!expectedToken || providedToken !== expectedToken) {
    return jsonResponse_({
      ok: false,
      stage: 'Apps Script',
      http_status: 401,
      error: 'Unauthorized: neplatný nebo chybějící PUSH_REGISTRY_TOKEN.',
    });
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
 *   - { "action": "trigger_briefing" }
 *   - { "action": "workflow_status" }
 */
function doPost(e) {
  let payload = {};
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    payload = JSON.parse(raw);
  } catch (err) {
    return jsonResponse_({
      ok: false,
      stage: 'Apps Script',
      http_status: 400,
      error: 'Neplatný JSON požadavek: ' + String(err),
    });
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

  if (action === 'workflow_status') {
    return handleWorkflowStatus_();
  }

  return jsonResponse_({
    ok: false,
    stage: 'Apps Script',
    http_status: 400,
    error: 'Neznámá akce: ' + action,
  });
}

function handleSubscribe_(subscription) {
  if (!subscription || !subscription.endpoint || !subscription.keys) {
    return jsonResponse_({
      ok: false,
      stage: 'Apps Script',
      http_status: 400,
      error: 'Neplatný objekt PushSubscription.',
    });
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
  } catch (err) {
    return jsonResponse_({
      ok: false,
      stage: 'Apps Script',
      http_status: 500,
      error: 'Uložení odběru selhalo: ' + String(err),
    });
  } finally {
    lock.releaseLock();
  }
}

function handleUnsubscribe_(endpoint) {
  const cleanEndpoint = String(endpoint || '').trim();
  if (!cleanEndpoint) {
    return jsonResponse_({
      ok: false,
      stage: 'Apps Script',
      http_status: 400,
      error: 'Chybí endpoint pro odhlášení.',
    });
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
  } catch (err) {
    return jsonResponse_({
      ok: false,
      stage: 'Apps Script',
      http_status: 500,
      error: 'Odhlášení odběru selhalo: ' + String(err),
    });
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
        http_status: 200,
      });
    }

    const ghToken = (props.getProperty('GITHUB_DISPATCH_TOKEN') || '').trim();
    if (!ghToken) {
      return jsonResponse_({
        ok: false,
        stage: 'Konfigurace služby',
        http_status: 500,
        error: 'Chybí přístupový token pro spuštění generátoru.',
        response_body: 'Doplňte token v nastavení služby a zkuste to znovu.',
      });
    }

    const repo = (props.getProperty('GITHUB_REPO') || 'vojtav6-prog/prehled-hn').trim();
    const workflow = (props.getProperty('GITHUB_WORKFLOW') || 'daily-briefing.yml').trim();
    const dispatchUrl =
      'https://api.github.com/repos/' + repo + '/actions/workflows/' + workflow + '/dispatches';

    let resp;
    try {
      resp = UrlFetchApp.fetch(dispatchUrl, {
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
    } catch (fetchErr) {
      return jsonResponse_({
        ok: false,
        stage: 'Oprávnění služby',
        http_status: 0,
        error: 'Služba nemá povolená externí volání (chybí schválené oprávnění).',
        response_body: 'Schvalte oprávnění externích požadavků ve skriptu a nasaďte novou verzi.',
      });
    }

    const code = resp.getResponseCode();
    if (code >= 200 && code < 300) {
      props.setProperty('LAST_TRIGGER_MS', String(nowMs));
      return jsonResponse_({
        ok: true,
        triggered: true,
        cooldown: false,
        http_status: code,
        triggered_at: new Date(nowMs).toISOString(),
      });
    }

    return jsonResponse_({
      ok: false,
      stage: 'Spuštění generátoru',
      http_status: code,
      error: 'Vzdálená služba odmítla spuštění generování (HTTP ' + code + ').',
      response_body: 'Zkontrolujte platnost přístupového tokenu a oprávnění ke spuštění.',
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Načte stav posledního běhu generátoru a vrátí čistý český stav bez interních URL a názvů repozitářů/jobů.
 */
function handleWorkflowStatus_() {
  const props = PropertiesService.getScriptProperties();
  const ghToken = (props.getProperty('GITHUB_DISPATCH_TOKEN') || '').trim();
  const repo = (props.getProperty('GITHUB_REPO') || 'vojtav6-prog/prehled-hn').trim();
  const workflow = (props.getProperty('GITHUB_WORKFLOW') || 'daily-briefing.yml').trim();

  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'PrehledHN-AppsScript',
  };
  if (ghToken) {
    headers.Authorization = 'Bearer ' + ghToken;
  }

  const runsUrl =
    'https://api.github.com/repos/' + repo + '/actions/workflows/' + workflow + '/runs?per_page=1';

  let runsResp;
  try {
    runsResp = UrlFetchApp.fetch(runsUrl, {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      stage: 'Oprávnění služby',
      http_status: 0,
      error: 'Nepodařilo se ověřit stav generování (chybí oprávnění externích požadavků).',
      response_body: 'Schvalte oprávnění ve skriptu a nasaďte novou verzi.',
    });
  }

  const runsCode = runsResp.getResponseCode();
  const runsBody = runsResp.getContentText() || '';
  if (runsCode < 200 || runsCode >= 300) {
    return jsonResponse_({
      ok: false,
      stage: 'Kontrola průběhu',
      http_status: runsCode,
      error: 'Nepodařilo se načíst aktuální průběh generování (HTTP ' + runsCode + ').',
      response_body: 'Zkontrolujte připojení a platnost přístupového tokenu.',
    });
  }

  const runsData = JSON.parse(runsBody);
  const run = runsData.workflow_runs && runsData.workflow_runs[0];
  if (!run) {
    return jsonResponse_({
      ok: true,
      found: false,
      status: 'queued',
      conclusion: null,
      percent: 5,
      phase: 'Čekám na zahájení přípravy…',
      detail: 'Požadavek je zařazen ve frontě',
    });
  }

  let jobs = [];
  try {
    const jobsResp = UrlFetchApp.fetch(run.jobs_url, {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    });
    if (jobsResp.getResponseCode() >= 200 && jobsResp.getResponseCode() < 300) {
      jobs = JSON.parse(jobsResp.getContentText()).jobs || [];
    }
  } catch (err) {
    // Pokračujeme alespoň se základním stavem běhu
  }

  const computed = computeWorkflowProgress_(run, jobs);
  return jsonResponse_({
    ok: true,
    found: true,
    run_id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    created_at: run.created_at,
    percent: computed.percent,
    phase: computed.phase,
    detail: computed.detail,
  });
}

function mapStepToCzech_(jobName, stepName) {
  const lowStep = String(stepName || '').toLowerCase();
  const lowJob = String(jobName || '').toLowerCase();

  if (lowJob.indexOf('deploy') !== -1) {
    return { percent: 94, phase: 'Zveřejňuji nové vydání…', detail: 'Dokončuji publikaci aplikace' };
  }
  if (lowJob.indexOf('build') !== -1) {
    return { percent: 82, phase: 'Připravuji data a rozhraní…', detail: 'Balím nové vydání a grafy' };
  }

  if (lowStep.indexOf('stažení zpráv') !== -1 || lowStep.indexOf('tržních dat') !== -1) {
    return { percent: 26, phase: 'Stahuji zprávy a kurzy burz…', detail: 'Načítám aktuální přehled za posledních 24 hodin' };
  }
  if (lowStep.indexOf('briefing') !== -1 || lowStep.indexOf('investiční') !== -1) {
    return { percent: 44, phase: 'Tvořím ranní analýzu a investiční tip…', detail: 'Zpracovávám témata dne podle priorit' };
  }
  if (lowStep.indexOf('syntéza audia') !== -1 || lowStep.indexOf('ukázek hlasů') !== -1) {
    return { percent: 62, phase: 'Připravuji hlasový záznam Antonín…', detail: 'Generuji plynulou audio stopu pro poslech' };
  }
  if (lowStep.indexOf('notifikac') !== -1) {
    return { percent: 71, phase: 'Odesílám ranní upozornění…', detail: 'Informuji přihlášená zařízení' };
  }
  if (lowStep.indexOf('commit') !== -1) {
    return { percent: 74, phase: 'Ukládám nové vydání…', detail: 'Zapisuji data a archiv' };
  }
  if (lowStep.indexOf('instalace') !== -1 || lowStep.indexOf('python') !== -1 || lowStep.indexOf('checkout') !== -1) {
    return { percent: 16, phase: 'Připravuji prostředí generátoru…', detail: 'Inicializace potřebných nástrojů' };
  }
  return { percent: 35, phase: 'Generuji dnešní přehled…', detail: 'Zpracovávám podklady a audio' };
}

function computeWorkflowProgress_(run, jobs) {
  let failedPercent = 40;
  let failedDetail = 'Zpracování ranního přehledu';

  const jobMap = {};
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    jobMap[j.name] = j;

    if (j.conclusion === 'failure' || j.conclusion === 'cancelled' || j.conclusion === 'timed_out') {
      const steps = j.steps || [];
      let failedStepName = '';
      for (let s = 0; s < steps.length; s++) {
        if (steps[s].conclusion === 'failure' || steps[s].conclusion === 'cancelled') {
          failedStepName = steps[s].name;
          break;
        }
      }
      const mapped = mapStepToCzech_(j.name, failedStepName);
      failedPercent = mapped.percent;
      failedDetail = mapped.phase.replace(/…$/, '');
    }
  }

  if (run.status === 'completed') {
    if (run.conclusion === 'success') {
      return {
        percent: 100,
        phase: 'Hotovo! Nový dnešní přehled je připravený.',
        detail: 'Data i audio jsou aktuální',
      };
    }
    return {
      percent: failedPercent,
      phase: 'Generování se zastavilo ve fázi: ' + failedDetail,
      detail: 'Nepodařilo se dokončit přípravu dnešního vydání. Zkuste to prosím za chvíli znovu.',
    };
  }

  if (run.status === 'queued' || run.status === 'waiting' || jobs.length === 0) {
    return {
      percent: 10,
      phase: 'Čekám na zahájení přípravy…',
      detail: 'Požadavek je zařazen ke zpracování',
    };
  }

  const gen = jobMap['generate-briefing'];
  const bld = jobMap['build-pages'];
  const dep = jobMap['deploy-pages'];

  if (dep && dep.status === 'in_progress') {
    return { percent: 93, phase: 'Zveřejňuji nové vydání…', detail: 'Aktualizuji obsah pro aplikaci' };
  }

  if (bld && bld.status === 'completed' && bld.conclusion === 'success') {
    return { percent: 88, phase: 'Dokončuji publikaci…', detail: 'Chystám spuštění nového vydání' };
  }

  if (bld && bld.status === 'in_progress') {
    return { percent: 81, phase: 'Připravuji data a rozhraní…', detail: 'Sestavuji dnešní přehled a grafy' };
  }

  if (gen && gen.status === 'completed' && gen.conclusion === 'success') {
    return { percent: 76, phase: 'Briefing i audio hotové…', detail: 'Připravuji vydání k zobrazení' };
  }

  if (gen && gen.status === 'in_progress') {
    const steps = gen.steps || [];
    let runningStep = '';
    for (let s = 0; s < steps.length; s++) {
      if (steps[s].status === 'in_progress') {
        runningStep = steps[s].name;
        break;
      }
    }
    return mapStepToCzech_('generate-briefing', runningStep);
  }

  return {
    percent: 14,
    phase: 'Spouštím přípravu dnešního přehledu…',
    detail: 'Startuji generátor',
  };
}
