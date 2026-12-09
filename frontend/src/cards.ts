// Sourceのカード表示。キューと履歴で共通に使い、変化したカードだけを差し替える。
import {api, reasons} from './api';
import {$, button, node, notice, select, takeFocusIntent} from './dom';
import {kinds, live, progressText, states, terminal} from './format';
import type {Source} from './types';

type Hooks = {refresh: () => Promise<void>; detail: (id: string) => Promise<void>};
let hooks: Hooks;
export function setCardHooks(value: Hooks) { hooks = value; }

// 進捗以外の表示内容が変わったときだけカードを作り直す。
const signature = (s: Source) => [s.revision, s.state, s.reason, s.completed_count, s.skipped_count, s.counts_complete].join('|');

export function paintProgress(card: HTMLElement, source: Source) {
  const bar = card.querySelector('progress');
  if (bar) {
    const {downloaded_bytes, total_bytes} = source.progress;
    if (total_bytes) bar.value = Math.min(1, (downloaded_bytes || 0) / total_bytes);
    else bar.removeAttribute('value');
  }
  const speed = card.querySelector('.source-speed');
  if (speed) speed.textContent = progressText(source);
}

export async function control(source: Source, action: string, ask = true) {
  let path = `sources/${source.id}/${action}`;
  if (action === 'resume' && source.reason === 'time_budget') {
    if (!ask) return false;
    const hours = prompt('新しい累積実行上限（時間）', '12');
    if (!hours) return false;
    const seconds = Math.floor(Number(hours) * 3600);
    if (!Number.isFinite(seconds)) throw new Error(reasons.TIME_BUDGET_INVALID);
    path += '?budget=' + seconds;
  }
  await api(path, {});
  await hooks.refresh();
  return true;
}

async function retry(source: Source) {
  await api('retries', {source_id: source.id, credential_id: select('credential').value || null}, 'POST', crypto.randomUUID());
  notice('新しいSourceとしてキューに追加しました。');
  await hooks.refresh();
}

function sourceCard(source: Source) {
  const card = node('article', undefined, 'source-card state-' + source.state);
  card.dataset.id = source.id;
  card.dataset.signature = signature(source);
  const main = node('div', undefined, 'source-main');
  const title = node('div', undefined, 'source-title');
  title.append(node('strong', source.display_url), node('span', states[source.state] || source.state, 'state state-' + source.state));
  const meta = [kinds[source.kind] || source.kind, source.provider.replace('generic:', ''), `保存 ${source.completed_count}件`];
  if (source.skipped_count) meta.push(`スキップ ${source.skipped_count}件`);
  main.append(title, node('p', meta.join(' · '), 'source-meta'));
  if (source.reason) main.append(node('p', reasons[source.reason] || source.reason, 'source-reason'));
  if (live.has(source.state)) {
    const bar = node('progress');
    bar.max = 1;
    bar.setAttribute('aria-label', 'この項目の転送進捗');
    main.append(bar, node('p', undefined, 'source-speed'));
  }
  const actions = node('div', undefined, 'source-actions');
  if (!terminal.has(source.state)) {
    if (source.state === 'queued' || source.state === 'running') actions.append(button('一時停止', () => control(source, 'pause')));
    if (['paused', 'blocked', 'stopping'].includes(source.state)) actions.append(button('再開', () => control(source, 'resume')));
    actions.append(button('キャンセル', () => control(source, 'cancel')));
  } else if (source.state !== 'succeeded') {
    actions.append(button('再試行', () => retry(source)));
  }
  actions.append(button('詳細', () => hooks.detail(source.id)));
  card.append(main, actions);
  paintProgress(card, source);
  return card;
}

// 既存のカードとフォーカスを保ったまま、変わったカードだけを差し替えて並べ直す。
export function reconcile(list: HTMLElement, sources: Source[]) {
  const existing = new Map<string, HTMLElement>();
  for (const el of list.querySelectorAll<HTMLElement>(':scope > .source-card')) existing.set(el.dataset.id!, el);
  const active = document.activeElement;
  let cursor = list.firstElementChild;
  for (const source of sources) {
    const old = existing.get(source.id);
    let card: HTMLElement;
    let focused: string | null = null;
    if (old && old.dataset.signature === signature(source)) {
      card = old;
      paintProgress(card, source);
    } else {
      card = sourceCard(source);
      if (old?.contains(document.activeElement)) focused = document.activeElement!.textContent;
      else if (old) focused = takeFocusIntent(source.id);
      if (old) {
        if (cursor === old) cursor = old.nextElementSibling;
        old.replaceWith(card);
      }
    }
    if (card === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(card, cursor);
    // 作り直したカードでは、同じ名前の操作（無ければ先頭の操作）へフォーカスを戻す。
    if (focused !== null) ([...card.querySelectorAll('button')].find(b => b.textContent === focused) || card.querySelector('button'))?.focus();
  }
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
  // 並べ替えで移動したカードのフォーカスも元に戻す。
  if (active instanceof HTMLElement && active.isConnected && list.contains(active) && document.activeElement !== active) active.focus();
}

export function findCard(listId: string, id: string) {
  return $(listId).querySelector<HTMLElement>(`:scope > [data-id="${CSS.escape(id)}"]`);
}
