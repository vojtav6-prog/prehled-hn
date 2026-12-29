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
        stage: 'Apps Script',
        http_status: 500,
        error: 'Ve Script Properties chybí GITHUB_DISPATCH_TOKEN.',
        response_body: 'Přidejte GITHUB_DISPATCH_TOKEN (Actions: Read and write) v Nastavení projektu -> Vlastnosti skriptu.',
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
        stage: 'Apps Script (UrlFetchApp)',
        http_status: 0,
        error: 'Volání UrlFetchApp selhalo – pravděpodobně chybí schválené oprávnění: ' + String(fetchErr),
        response_body: 'Otevřete Apps Script editor, spusťte funkci testOpravneniAToken() a schvalte oprávnění.',
      });
    }

    const code = resp.getResponseCode();
    const bodyText = (resp.getContentText() || '').slice(0, 400);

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
      stage: 'GitHub API (workflow_dispatch)',
      http_status: code,
      error: 'GitHub API odmítlo spuštění workflow (HTTP ' + code + ').',
      response_body: bodyText,
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Načte stav posledního běhu daily-briefing.yml a jeho jobů/kroků z GitHub API
 * a vrátí přesné procento (0–100 %), český popis fáze a případný spadlý job/krok.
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
      stage: 'Apps Script (UrlFetchApp)',
      http_status: 0,
      error: 'Nepodařilo se dotázat GitHub API: ' + String(err),
      response_body: 'Spusťte funkci testOpravneniAToken() v editoru Apps Scriptu pro schválení oprávnění.',
    });
  }

  const runsCode = runsResp.getResponseCode();
  const runsBody = runsResp.getContentText() || '';
  if (runsCode < 200 || runsCode >= 300) {
    return jsonResponse_({
      ok: false,
      stage: 'GitHub API (runs)',
      http_status: runsCode,
      error: 'Nepodařilo se načíst seznam běhů z GitHub API (HTTP ' + runsCode + ').',
      response_body: runsBody.slice(0, 400),
    });
  }

  const runsData = JSON.parse(runsBody);
  const run = runsData.workflow_runs && runsData.workflow_runs[0];
  if (!run) {
    return jsonResponse_({
      ok: true,
      found: false,
      percent: 5,
      phase: 'Čekám na první běh na GitHubu…',
    });
  }

  // Načteme detail jobů a kroků posledního běhu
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
    run_number: run.run_number,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    created_at: run.created_at,
    updated_at: run.updated_at,
    run_url: run.html_url,
    percent: computed.percent,
    phase: computed.phase,
    current_job: computed.current_job,
    current_step: computed.current_step,
    failed_job: computed.failed_job,
    failed_step: computed.failed_step,
  });
}

function computeWorkflowProgress_(run, jobs) {
  let failedJob = '';
  let failedStep = '';
  let currentJob = '';
  let currentStep = '';

  const jobMap = {};
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    jobMap[j.name] = j;

    if (j.status === 'in_progress') {
      currentJob = j.name;
      const steps = j.steps || [];
      for (let s = 0; s < steps.length; s++) {
        if (steps[s].status === 'in_progress') {
          currentStep = steps[s].name;
          break;
        }
      }
    }

    if (j.conclusion === 'failure' || j.conclusion === 'cancelled' || j.conclusion === 'timed_out') {
      if (!failedJob) {
        failedJob = j.name;
        const steps = j.steps || [];
        for (let s = 0; s < steps.length; s++) {
          if (steps[s].conclusion === 'failure' || steps[s].conclusion === 'cancelled') {
            failedStep = steps[s].name;
            break;
          }
        }
      }
    }
  }

  if (run.status === 'completed') {
    if (run.conclusion === 'success') {
      return {
        percent: 100,
        phase: 'Hotovo! Nový dnešní přehled je nasazený.',
        current_job: 'deploy-pages',
        current_step: '',
        failed_job: '',
        failed_step: '',
      };
    }
    return {
      percent: 100,
      phase: 'Generování skončilo chybou (' + (run.conclusion || 'failure') + ').',
      current_job: failedJob,
      current_step: failedStep,
      failed_job: failedJob || 'Neznámý job',
      failed_step: failedStep || 'Podrobnosti v logu GitHub Actions',
    };
  }

  if (run.status === 'queued' || run.status === 'waiting' || jobs.length === 0) {
    return {
      percent: 10,
      phase: 'Čekám na spuštění na GitHubu…',
      current_job: 'queued',
      current_step: '',
      failed_job: '',
      failed_step: '',
    };
  }

  // Výpočet plynulého procenta napříč 3 joby: generate-briefing (15–70 %), build-pages (72–88 %), deploy-pages (90–97 %)
  const gen = jobMap['generate-briefing'];
  const bld = jobMap['build-pages'];
  const dep = jobMap['deploy-pages'];

  if (dep && dep.status === 'in_progress') {
    return {
      percent: 93,
      phase: 'Nasazuji nový přehled na web…',
      current_job: currentJob || 'deploy-pages',
      current_step: currentStep,
      failed_job: failedJob,
      failed_step: failedStep,
    };
  }

  if (bld && bld.status === 'completed' && bld.conclusion === 'success') {
    return {
      percent: 88,
      phase: 'Připravuji nasazení na GitHub Pages…',
      current_job: currentJob || 'deploy-pages',
      current_step: currentStep,
      failed_job: failedJob,
      failed_step: failedStep,
    };
  }

  if (bld && bld.status === 'in_progress') {
    return {
      percent: 78,
      phase: 'Sestavuji webovou aplikaci a data…',
      current_job: currentJob || 'build-pages',
      current_step: currentStep,
      failed_job: failedJob,
      failed_step: failedStep,
    };
  }

  if (gen && gen.status === 'completed' && gen.conclusion === 'success') {
    return {
      percent: 72,
      phase: 'Briefing a audio hotové, spouštím nasazení na web…',
      current_job: currentJob || 'build-pages',
      current_step: currentStep,
      failed_job: failedJob,
      failed_step: failedStep,
    };
  }

  if (gen && gen.status === 'in_progress') {
    const steps = gen.steps || [];
    const totalSteps = Math.max(1, steps.length);
    let doneSteps = 0;
    for (let s = 0; s < steps.length; s++) {
      if (steps[s].status === 'completed') doneSteps++;
    }
    const pct = Math.min(68, Math.max(18, Math.round(18 + (doneSteps / totalSteps) * 50)));
    let phase = 'Generuji briefing, grafy a audio Antonín…';
    const lowStep = (currentStep || '').toLowerCase();
    if (lowStep.indexOf('instalace') !== -1 || lowStep.indexOf('python') !== -1 || lowStep.indexOf('checkout') !== -1) {
      phase = 'Připravuji prostředí na GitHubu…';
    } else if (lowStep.indexOf('commit') !== -1) {
      phase = 'Ukládám nové vydání do repozitáře…';
    }
    return {
      percent: pct,
      phase: phase,
      current_job: currentJob || 'generate-briefing',
      current_step: currentStep,
      failed_job: failedJob,
      failed_step: failedStep,
    };
  }

  return {
    percent: 15,
    phase: 'Spouštím ranní generátor na GitHubu…',
    current_job: currentJob,
    current_step: currentStep,
    failed_job: failedJob,
    failed_step: failedStep,
  };
}
