// X-Port background worker. Relays to the native host, sets the badge, opens the panel.

const HOST = 'dev.xport.host';
const BADGE_COLOR = '#1d9bf0';

function openPanelOnAction() {
  try {
    const p = chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) {}
}

openPanelOnAction();
chrome.runtime.onInstalled.addListener(openPanelOnAction);
chrome.runtime.onStartup.addListener(openPanelOnAction);

function sendNative(msg) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendNativeMessage(HOST, msg, (reply) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message || String(err)));
          return;
        }
        if (!reply) {
          reject(new Error('No reply from ' + HOST));
          return;
        }
        resolve(reply);
      });
    } catch (e) {
      reject(e);
    }
  });
}

// The host reports its own version. After `xport update` in a terminal the files on disk are
// newer than the running extension, so it reloads itself, once per version.
async function reloadIfUpdated(reply) {
  const update = reply && reply.update;
  if (!update || !update.can_apply || update.current === chrome.runtime.getManifest().version) return;
  try {
    const got = await chrome.storage.local.get('reloadedFor');
    if (got.reloadedFor === update.current) return;
    await chrome.storage.local.set({ reloadedFor: update.current });
    chrome.runtime.reload();
  } catch (e) {}
}

function badgeText(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n > 999) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

async function setBadge(count) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
    await chrome.action.setBadgeText({ text: badgeText(count) });
  } catch (e) {}
}

async function storeSession(patch) {
  try {
    await chrome.storage.session.set(patch);
  } catch (e) {}
}

async function clearError() {
  try {
    const got = await chrome.storage.session.get('lastError');
    if (got && got.lastError) await chrome.storage.session.remove('lastError');
  } catch (e) {}
}

function recordError(message) {
  const text = String(message || 'Native host error');
  storeSession({ lastError: { message: text, at: Date.now() } });
}

function pageHealth(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  let best = null;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const drawn = Number(row.drawn) || 0;
    if (!best || drawn >= (Number(best.drawn) || 0)) best = row;
  }
  if (!best) return null;
  return {
    surface: typeof best.surface === 'string' ? best.surface : null,
    drawn: Number(best.drawn) || 0,
    saved: Number(best.saved) || 0,
    skipped: Number(best.skipped) || 0,
    failed: Number(best.failed) || 0,
    at: Date.now()
  };
}

async function onIngest(msg) {
  const health = pageHealth(msg.health);
  if (health) await storeSession({ pageHealth: health });
}

function handle(msg, sender, sendResponse) {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'theme') {
    const theme = {
      bg: typeof msg.bg === 'string' ? msg.bg : null,
      fg: typeof msg.fg === 'string' ? msg.fg : null,
      accent: typeof msg.accent === 'string' ? msg.accent : null
    };
    storeSession({ theme });
    sendResponse({ ok: true });
    return false;
  }

  // The host swaps the files on disk. The panel hears the result first, then the extension reloads.
  if (msg.type === 'update') {
    sendNative({ type: 'update' })
      .then((reply) => {
        sendResponse(reply);
        if (reply && reply.ok) setTimeout(() => chrome.runtime.reload(), 200);
      })
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
    return true;
  }

  if (msg.type !== 'ingest' && msg.type !== 'query') return false;

  sendNative(msg)
    .then(async (reply) => {
      if (msg.type === 'ingest') {
        await onIngest(msg);
        if (reply && reply.ok) {
          setBadge(reply.today);
          clearError();
        } else {
          recordError(reply && reply.error);
        }
      } else if (!reply || !reply.ok) {
        recordError(reply && reply.error);
      }
      sendResponse(reply);
      reloadIfUpdated(reply);
    })
    .catch((err) => {
      recordError(err && err.message ? err.message : err);
      sendResponse({ ok: false, error: String((err && err.message) || err) });
    });

  return true;
}

chrome.runtime.onMessage.addListener(handle);
