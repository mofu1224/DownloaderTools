// 追加フォーム：URLの件数表示、保存オプションの記憶、キューへの登録。
import {api} from './api';
import {$, input, onSubmit, notice, select} from './dom';
import {refresh} from './queue';

const preferencesKey = 'downloader-tools.preferences';
type Preferences = {kind?: string; container?: string; height?: string; playlist?: boolean; media_policy?: string; output_root?: string};

export function preferences(): Preferences {
  try { return JSON.parse(localStorage.getItem(preferencesKey) || '{}') as Preferences; } catch { return {}; }
}

const urls = () => $<HTMLTextAreaElement>('urls');
const kind = () => document.querySelector<HTMLInputElement>('[name="kind"]:checked')!.value;

function savePreferences() {
  const value: Preferences = {
    kind: kind(), container: select('container').value, height: select('height').value,
    playlist: input('playlist').checked, media_policy: select('media-policy').value, output_root: select('output-root').value,
  };
  try { localStorage.setItem(preferencesKey, JSON.stringify(value)); } catch { /* 記憶できなくても操作は続ける */ }
}

function restorePreferences() {
  const saved = preferences();
  const pick = (el: HTMLSelectElement, value?: string) => { if (value && [...el.options].some(o => o.value === value)) el.value = value; };
  pick(select('container'), saved.container);
  pick(select('height'), saved.height);
  pick(select('media-policy'), saved.media_policy);
  if (saved.playlist != null) input('playlist').checked = saved.playlist;
  const radio = document.querySelector<HTMLInputElement>(`[name="kind"][value="${saved.kind === 'gallery' ? 'gallery' : 'video'}"]`)!;
  radio.checked = true;
  showKind(radio.value);
}

function parseUrls() {
  const all = urls().value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return {all, unique: [...new Set(all)]};
}

// 入力中のURL件数と重複・上限超過をその場で示す。
function updateUrlStatus() {
  const {all, unique} = parseUrls();
  const status = $('url-status');
  const duplicates = all.length - unique.length;
  status.textContent = !all.length ? 'Ctrl+Enter（⌘+Enter）でも追加できます。'
    : `${unique.length}件${duplicates ? `（重複${duplicates}件は除外）` : ''}${unique.length > 100 ? ' · 上限は100件です' : ''}`;
  status.classList.toggle('over', unique.length > 100);
}

const pixiv = /^\/(?:en\/)?(?:artworks\/\d+|users\/\d+\/artworks)\/?$/;
function datesSupported() {
  const {unique} = parseUrls();
  return unique.length > 0 && unique.every(value => {
    try {
      const url = new URL(value);
      return ['pixiv.net', 'www.pixiv.net'].includes(url.hostname) && pixiv.test(url.pathname);
    } catch { return false; }
  });
}
function updateDateControls() {
  $<HTMLFieldSetElement>('gallery-dates').disabled = !datesSupported() && !input('date-from').value && !input('date-to').value;
}

function summarize() {
  const parts = kind() === 'video'
    ? [select('container').selectedOptions[0]?.text.replace(/（.*）/, ''), select('height').selectedOptions[0]?.text]
    : [select('media-policy').selectedOptions[0]?.text.replace(/（.*）/, '')];
  const root = select('output-root').selectedOptions[0]?.text;
  if (root) parts.push(root.replace(/^標準 · /, ''));
  $('options-summary').textContent = parts.filter(Boolean).join(' · ');
}

function showKind(value: string) {
  $('video-options').hidden = value !== 'video';
  $('gallery-options').hidden = value !== 'gallery';
  summarize();
}

async function submit() {
  const selected = kind();
  const {all, unique} = parseUrls();
  if (!unique.length || unique.length > 100) throw new Error('URLは1〜100件で入力してください。');
  const dates: Record<string, string | null> = {};
  if (selected === 'gallery' && (input('date-from').value || input('date-to').value)) {
    if (!datesSupported()) throw new Error('期間指定はPixivの作品・作品一覧のみ対応しています。期間を解除するか、対応URLだけを入力してください。');
    dates.date_from = input('date-from').value || null;
    dates.date_to = input('date-to').value || null;
    if (dates.date_from && dates.date_to && dates.date_from > dates.date_to) throw new Error('終了日は開始日以降を指定してください。');
    dates.timezone = input('date-zone').value.trim();
  }
  const profile = await api<{id: string}>('profiles', {
    name: 'カスタム', kind: selected, container: selected === 'video' ? select('container').value : 'original',
    height: Number(select('height').value), playlist: input('playlist').checked, media_policy: select('media-policy').value, ...dates,
  });
  const result = await api<{sources: {shared: boolean}[]}>('batches', {
    kind: selected, urls: unique, profile_id: profile.id,
    credential_id: select('credential').value || null, output_root_id: select('output-root').value,
  }, 'POST', crypto.randomUUID());
  const shared = result.sources.filter(s => s.shared).length;
  const duplicates = all.length - unique.length;
  notice(`${unique.length}件をキューに追加しました。`
    + (duplicates ? ` 重複${duplicates}件は除外しました。` : '')
    + (shared ? ` ${shared}件は既存Sourceへの参照です。` : ''));
  urls().value = '';
  updateDateControls();
  updateUrlStatus();
  await refresh();
}

export function setupDownload() {
  urls().addEventListener('input', () => { updateDateControls(); updateUrlStatus(); });
  urls().addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      $<HTMLFormElement>('download-form').requestSubmit();
    }
  });
  for (const radio of document.querySelectorAll<HTMLInputElement>('[name="kind"]')) {
    radio.onchange = () => { showKind(radio.value); updateDateControls(); savePreferences(); };
  }
  for (const id of ['container', 'height', 'playlist', 'media-policy', 'output-root']) {
    $(id).addEventListener('change', () => { savePreferences(); summarize(); });
  }
  for (const id of ['date-from', 'date-to']) $(id).addEventListener('change', updateDateControls);
  onSubmit('download-form', submit);
  restorePreferences();
  updateUrlStatus();
}

export {summarize as summarizeOptions};
