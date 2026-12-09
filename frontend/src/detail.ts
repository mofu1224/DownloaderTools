// Sourceの詳細とログの追従表示。ダイアログを閉じると取得を止める。
import {api, reasons} from './api';
import {$, button, node, notice} from './dom';
import {kinds, states} from './format';
import type {Source} from './types';

type Detail = Source & {
  profile: unknown; references: number;
  skip_reasons: {reason: string; count: number}[];
  artifacts: {relative_path: string; valid: boolean}[];
};

const skipLabels: Record<string, string> = {DATE_UNKNOWN: '投稿日時不明', DATE_OUTSIDE_RANGE: '指定期間外', MEDIA_POLICY_IMAGES_ONLY: '画像以外'};
const dialog = () => $<HTMLDialogElement>('detail-dialog');
let current: string | null = null;
let offset = 0;
let timer: number | undefined;

async function follow(id: string) {
  if (current !== id || !dialog().open) return;
  let delay = 1000;
  try {
    const log = await api<{text: string; next_offset: number}>(`sources/${id}/logs?offset=${offset}`);
    if (current !== id) return;
    const target = $('detail-log');
    const atBottom = target.scrollHeight - target.scrollTop - target.clientHeight < 40;
    const previous = offset === 0 ? '' : target.textContent || '';
    target.textContent = (previous + log.text).slice(-200000) || 'ログの出力を待っています…';
    if (atBottom) target.scrollTop = target.scrollHeight;
    // 未読が多い間は続けて読み、追いついたら1秒間隔に戻す。
    delay = log.next_offset - offset >= 65532 ? 100 : 1000;
    offset = log.next_offset;
  } catch (error) {
    if (current === id) notice(`ログ取得: ${(error as Error).message}`, true);
    delay = 5000;
  }
  if (current === id) timer = window.setTimeout(() => void follow(id), delay);
}

function row(list: HTMLElement, term: string, value: string) {
  list.append(node('dt', term), node('dd', value));
}

export async function detail(id: string) {
  const source = await api<Detail>('sources/' + id);
  const facts = node('dl', undefined, 'facts');
  row(facts, '状態', states[source.state] || source.state);
  row(facts, '種類', `${kinds[source.kind] || source.kind} · ${source.provider.replace('generic:', '')}`);
  row(facts, '保存', `${source.completed_count}件` + (source.skipped_count ? `（スキップ ${source.skipped_count}件）` : ''));
  if (source.reason) row(facts, '理由', reasons[source.reason] || source.reason);
  for (const {reason, count} of source.skip_reasons) row(facts, 'スキップ', `${skipLabels[reason] || reason}: ${count}件`);
  row(facts, 'ツールセット', source.toolset_id);
  row(facts, '参照Batch', `${source.references}件（停止操作はすべての参照先へ影響します）`);
  const content = $('detail-content');
  content.replaceChildren(facts, button('保存先を開く', () => api('outputs/open', {output_root_id: source.output_root_id}), 'secondary'));
  if (source.artifacts.length) {
    const files = node('details');
    const list = node('ul', undefined, 'artifact-list');
    list.append(...source.artifacts.map(a => node('li', (a.valid ? '✓ ' : '欠損・変更あり: ') + a.relative_path)));
    files.append(node('summary', `保存ファイル（${source.artifacts.length}件）`), list);
    content.append(files);
  }
  const profile = node('details');
  profile.append(node('summary', '保存オプション'), node('pre', JSON.stringify(source.profile, null, 2)));
  content.append(profile);
  clearTimeout(timer);
  current = id;
  offset = 0;
  $('detail-log').textContent = 'ログを読み込んでいます…';
  if (!dialog().open) dialog().showModal();
  void follow(id);
}

export function setupDetail() {
  $('close-detail').onclick = () => dialog().close();
  dialog().addEventListener('close', () => { current = null; clearTimeout(timer); });
  // ダイアログの外側（背景）のクリックでも閉じる。
  dialog().addEventListener('click', event => {
    if (event.target !== dialog()) return;
    const r = dialog().getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog().close();
  });
}
