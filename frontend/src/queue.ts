// キューの表示と更新。更新要求を合流させ、進捗は描画フレームごとにまとめて反映する。
import {api} from './api';
import {control, findCard, paintProgress, reconcile} from './cards';
import {$, empty, fail, notice} from './dom';
import {terminal} from './format';
import type {Progress, Snapshot, Source} from './types';

const sources = new Map<string, Source>();
let statusHandler: (error: string | null) => void = () => {};
export function onDiagnostics(handler: (error: string | null) => void) { statusHandler = handler; }

export function renderSnapshot(snapshot: Snapshot) {
  const list = $('queue-list');
  const incoming = new Set(snapshot.sources.map(s => s.id));
  for (const id of sources.keys()) if (!incoming.has(id)) sources.delete(id);
  for (const source of snapshot.sources) {
    const old = sources.get(source.id);
    if (!old || source.revision >= old.revision) sources.set(source.id, source);
  }
  const all = [...sources.values()];
  if (all.length) reconcile(list, all);
  else if (!list.querySelector('.empty-state')) empty(list, 'キューは空です', '保存したいメディアのURLを追加してください。');
  const waiting = all.filter(s => s.state === 'queued' || s.state === 'paused').length;
  const attention = all.filter(s => s.state === 'blocked').length;
  const counts = [`実行中 ${snapshot.diagnostics.running}`, `待機 ${waiting}`];
  if (attention) counts.push(`要確認 ${attention}`);
  $('queue-counts').textContent = all.length ? counts.join(' · ') : '';
  $<HTMLButtonElement>('pause-all').disabled = !all.some(s => s.state === 'queued' || s.state === 'running');
  $<HTMLButtonElement>('resume-all').disabled = !all.some(s => s.state === 'paused' || s.state === 'blocked');
  statusHandler(snapshot.diagnostics.error);
}

// 同時に届いた更新要求は1回の取得へまとめる。
let refreshing: Promise<void> | null = null;
let again = false;
export function refresh(): Promise<void> {
  if (refreshing) { again = true; return refreshing; }
  refreshing = (async () => {
    try {
      do { again = false; renderSnapshot(await api<Snapshot>('snapshot')); } while (again);
    } finally { refreshing = null; }
  })();
  return refreshing;
}

const pending = new Set<string>();
let frame = 0;
export function updateProgress(message: {source_id: string; progress: Progress}) {
  const source = sources.get(message.source_id);
  if (!source || terminal.has(source.state) || source.attempt_id !== message.progress.attempt_id) return;
  if ((source.progress.seq || 0) >= (message.progress.seq || 0)) return;
  source.progress = message.progress;
  pending.add(source.id);
  // 高頻度の進捗通知は描画フレームごとに1回だけ反映する。裏にある間は表示へ戻るまで待つ。
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    for (const id of pending) {
      const card = findCard('queue-list', id);
      const current = sources.get(id);
      if (card && current) paintProgress(card, current);
    }
    pending.clear();
  });
}

// 一括操作は対象のSourceを順に処理し、時間上限で止まったものは個別の再開に任せる。
async function controlAll(action: 'pause' | 'resume') {
  const targets = [...sources.values()].filter(s => action === 'pause'
    ? s.state === 'queued' || s.state === 'running'
    : s.state === 'paused' || s.state === 'blocked');
  let done = 0;
  let failed = 0;
  for (const source of targets) {
    try { if (await control(source, action, false)) done++; } catch { failed++; }
  }
  const skipped = targets.length - done - failed;
  const label = action === 'pause' ? '一時停止' : '再開';
  const message = `${done}件を${label}しました。`
    + (skipped ? ` 実行時間上限の${skipped}件は個別に再開してください。` : '')
    + (failed ? ` ${failed}件は${label}できませんでした。` : '');
  notice(message, failed > 0);
}

export function setupQueue() {
  const bind = (id: string, action: 'pause' | 'resume') => {
    const target = $<HTMLButtonElement>(id);
    target.onclick = async () => {
      target.disabled = true;
      try { await controlAll(action); } catch (error) { fail(error); } finally { await refresh().catch(fail); }
    };
  };
  bind('pause-all', 'pause');
  bind('resume-all', 'resume');
  $('refresh').onclick = () => void refresh().catch(fail);
  empty($('queue-list'), 'キューは空です', '保存したいメディアのURLを追加してください。');
}
