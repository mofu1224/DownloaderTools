import './style.css';
import {api, ApiError, onSessionLost, setCsrf} from './api';
import {setCardHooks} from './cards';
import {detail, setupDetail} from './detail';
import {$, fail, notice, run} from './dom';
import {preferences, setupDownload, summarizeOptions} from './download';
import {history, setupHistory} from './history';
import {onDiagnostics, refresh, renderSnapshot, setupQueue, updateProgress} from './queue';
import {loadCredentials, loadSettings, setPreferredRoot, setupSettings} from './settings';

// テーマ：保存済みの選択、なければOSの設定に従う。
const themeKey = 'downloader-tools.theme';
function applyTheme(dark: boolean) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('theme').setAttribute('aria-pressed', String(dark));
  $('theme').title = dark ? 'ライトモードに切り替え' : 'ダークモードに切り替え';
}
let initialDark = matchMedia('(prefers-color-scheme: dark)').matches;
try { const saved = localStorage.getItem(themeKey); if (saved !== null) initialDark = saved === 'dark'; } catch { /* 既定に従う */ }
applyTheme(initialDark);
$('theme').onclick = () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  applyTheme(dark);
  try { localStorage.setItem(themeKey, dark ? 'dark' : 'light'); } catch { notice('テーマを保存できませんでした。ブラウザーの保存設定を確認してください。', true); }
};

// 接続状態と、サーバー側で実行を保留している理由の常設表示。
type Connection = 'connecting' | 'online' | 'offline' | 'expired';
const connectionText: Record<Connection, string> = {connecting: '接続しています…', online: '接続済み', offline: '再接続しています…', expired: '再接続が必要です'};
let sessionExpired = false;
function setConnection(state: Connection) {
  const el = $('connection');
  el.textContent = connectionText[state];
  el.dataset.state = state;
}
const serverErrors: Record<string, string> = {
  DB_ERROR: 'データベースに書き込めないため、新しい取得を保留しています。ディスクの空きと権限を確認し、アプリを再起動してください。',
  WORK_CLEANUP_PENDING: '作業フォルダの片付けが保留中です。取得は続行しています。',
};
let bannerSource: 'server' | 'session' | null = null;
function banner(message: string | null, source: 'server' | 'session') {
  if (!message && bannerSource !== source) return;
  const el = $('banner');
  el.hidden = !message;
  el.textContent = message || '';
  bannerSource = message ? source : null;
}
onDiagnostics(error => {
  if (sessionExpired) return;
  banner(error ? serverErrors[error] || `内部処理でエラーが発生しました（${error}）。自動で再試行しています。` : null, 'server');
});
let ready = false;
function expire() {
  if (sessionExpired) return;
  sessionExpired = true;
  setConnection('expired');
  banner('サーバーとの接続情報が無効になりました（アプリの再起動など）。起動スクリプトが開くリンクから開き直してください。', 'session');
}
// 起動直後の確認では、起動リンクでの接続を試す前に案内を出さない。
onSessionLost(() => { if (ready) expire(); });

// タブ
type Tab = 'download' | 'history' | 'settings';
const titles: Record<Tab, string> = {download: 'ダウンロード', history: '履歴', settings: '設定'};
let currentTab: Tab = 'download';
async function tab(name: Tab) {
  currentTab = name;
  for (const key of Object.keys(titles)) $('panel-' + key).hidden = key !== name;
  for (const nav of document.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
    if (nav.dataset.tab === name) nav.setAttribute('aria-current', 'page');
    else nav.removeAttribute('aria-current');
  }
  $('page-title').textContent = titles[name];
  if (name === 'history') await history();
  if (name === 'settings') await Promise.all([loadSettings(), loadCredentials()]);
}
for (const nav of document.querySelectorAll<HTMLButtonElement>('[data-tab]')) nav.onclick = () => run(nav, () => tab(nav.dataset.tab as Tab));

// 更新通知：画面が裏にある間は表示へ戻るまで遅らせる。
let deferred = false;
function requestRefresh() {
  if (document.hidden) { deferred = true; return; }
  void refresh().catch(fail);
  if (currentTab === 'history') void history(false, true).catch(fail);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && deferred) { deferred = false; requestRefresh(); }
});

// サーバー通知。切断中は間隔を延ばしながら取得し、閉じたストリームは作り直す。
let stream: EventSource | null = null;
let fallback: number | undefined;
let fallbackDelay = 2000;
let reopen: number | undefined;
function stopFallback() { clearTimeout(fallback); fallback = undefined; fallbackDelay = 2000; }
function startFallback() {
  if (fallback || sessionExpired) return;
  const poll = async () => {
    try { await refresh(); } catch { /* 接続の回復を待つ */ }
    if (sessionExpired) { fallback = undefined; return; }
    fallbackDelay = Math.min(30000, fallbackDelay * 2);
    fallback = window.setTimeout(poll, document.hidden ? 30000 : fallbackDelay);
  };
  fallback = window.setTimeout(poll, fallbackDelay);
}
function connect() {
  stream?.close();
  stream = new EventSource('/api/v1/events');
  stream.addEventListener('snapshot', event => {
    renderSnapshot(JSON.parse((event as MessageEvent).data));
    setConnection('online');
    stopFallback();
  });
  stream.addEventListener('refresh', requestRefresh);
  stream.addEventListener('progress', event => updateProgress(JSON.parse((event as MessageEvent).data)));
  stream.onerror = () => {
    if (sessionExpired) { stream?.close(); return; }
    setConnection('offline');
    startFallback();
    // 応答エラーで閉じたストリームはブラウザーが再接続しないため、少し待って作り直す。
    if (stream?.readyState === EventSource.CLOSED && !reopen) {
      reopen = window.setTimeout(() => { reopen = undefined; if (!sessionExpired) connect(); }, Math.min(fallbackDelay, 10000));
    }
  };
}

async function initialize() {
  const bootstrap = location.hash.startsWith('#token=') ? decodeURIComponent(location.hash.slice(7)) : null;
  window.history.replaceState(null, '', location.pathname + location.search);
  let session: {csrf: string};
  try {
    session = await api('session');
  } catch (error) {
    if (!bootstrap) throw error;
    session = await api('session', {token: bootstrap});
  }
  ready = true;
  setCsrf(session.csrf);
  await Promise.all([refresh(), loadCredentials(), loadSettings()]);
  summarizeOptions();
  connect();
}

setCardHooks({refresh, detail});
setPreferredRoot(() => preferences().output_root);
setupDownload();
setupQueue();
setupHistory();
setupSettings();
setupDetail();
setConnection('connecting');
void initialize().catch(error => {
  if (error instanceof ApiError && error.code === 'SESSION_REQUIRED') expire();
  else setConnection('offline');
  fail(error);
});
