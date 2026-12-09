// 取得履歴。先頭ページの再取得では、読み込み済みの続きとスクロール位置を保つ。
import {api} from './api';
import {reconcile} from './cards';
import {$, empty, fail} from './dom';
import type {Source} from './types';

const items = new Map<string, Source>();
let cursor: number | null = null;

export async function history(more = false, merge = false) {
  const list = $('history-list');
  if (!more && !merge) { cursor = null; items.clear(); }
  const page = await api<{items: Source[]; next_cursor: number | null}>('sources?limit=50' + (more && cursor ? '&cursor=' + cursor : ''));
  if (merge) {
    const fresh = new Set(page.items.map(item => item.id));
    const rest = [...items.values()].filter(s => !fresh.has(s.id));
    items.clear();
    for (const s of [...page.items, ...rest]) items.set(s.id, s);
    if (cursor === null) cursor = page.next_cursor;
  } else {
    for (const s of page.items) items.set(s.id, s);
    cursor = page.next_cursor;
  }
  if (items.size) reconcile(list, [...items.values()]);
  else empty(list, '履歴はまだありません', '受付済みのSourceがここに表示されます。');
  $('more-history').hidden = !cursor;
}

export function setupHistory() {
  $('history-refresh').onclick = () => void history().catch(fail);
  $('more-history').onclick = () => void history(true).catch(fail);
}
