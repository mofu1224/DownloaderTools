// 設定画面：実行予算・保存先・認証Cookie・ツールセット・バックアップ。
import {api, sleep} from './api';
import {$, button, empty, input, node, notice, onSubmit, run, select} from './dom';
import type {Credential, Root, Settings, Tool} from './types';

let settings: Settings | null = null;
let preferredRoot: () => string | undefined = () => undefined;
export function setPreferredRoot(getter: () => string | undefined) { preferredRoot = getter; }

function row(...children: HTMLElement[]) {
  const el = node('div', undefined, 'row');
  el.append(...children);
  return el;
}

export async function loadCredentials() {
  const credentials = await api<Credential[]>('credentials');
  const chooser = select('credential');
  const chosen = chooser.value;
  chooser.replaceChildren(new Option('使用しない', ''), ...credentials.map(c => new Option(c.name, c.id)));
  if (credentials.some(c => c.id === chosen)) chooser.value = chosen;
  const target = $('credential-list');
  target.replaceChildren(...credentials.map(c => {
    const name = node('div', undefined, 'grow');
    name.append(node('strong', `${c.name} · v${c.version}`), node('small', c.domains.join(', ')));
    return row(name,
      button('名前を変更', async () => {
        const value = prompt('新しい表示名', c.name)?.trim();
        if (!value) return;
        await api('credentials/' + c.id, {name: value}, 'PATCH');
        await loadCredentials();
      }),
      button('削除', async () => {
        if (!confirm(`「${c.name}」を削除しますか？`)) return;
        await api('credentials/' + c.id, undefined, 'DELETE');
        await loadCredentials();
      }));
  }));
  if (!credentials.length) empty(target, 'Cookieは未登録です', '認証が必要なサイトを利用する場合に取り込んでください。');
}

export async function loadSettings() {
  const [s, roots, diagnostics] = await Promise.all([
    api<Settings>('settings'), api<Root[]>('output-roots'), api<{tools: Tool[]}>('diagnostics'),
  ]);
  settings = s;
  input('total-slots').value = String(s.total_slots);
  input('video-slots').value = String(s.video_slots);
  input('gallery-slots').value = String(s.gallery_slots);
  input('time-budget').value = String(s.time_budget / 3600);
  const chooser = select('output-root');
  const chosen = chooser.value || preferredRoot();
  chooser.replaceChildren(...roots.map(r => new Option((r.id === 'default' ? '標準 · ' : '') + r.path, r.id)));
  if (roots.some(r => r.id === chosen)) chooser.value = chosen!;
  $('roots-list').replaceChildren(...roots.map(r => row(node('code', r.path, 'grow'), button('開く', () => api('outputs/open', {output_root_id: r.id})))));
  select('toolset-choice').replaceChildren(...diagnostics.tools.map(t => new Option(t.id + (t.active ? '（使用中）' : ''), t.id)));
  const tools = $('toolsets-list');
  tools.replaceChildren(...diagnostics.tools.map(t => node('p',
    `${t.active ? '● 使用中' : '○'} ${t.id} · ${Object.entries(t.versions).map(([k, v]) => `${k} ${v}`).join(' / ')}`, 'hint')));
  if (!diagnostics.tools.length) tools.replaceChildren(node('p', '検証済みtoolsetがありません。セットアップを実行してください。', 'hint'));
  $('diagnostics').textContent = JSON.stringify(diagnostics, null, 2);
}

// 更新ジョブの完了を待つ。要求は重ならないよう前の応答を待ってから次を送る。
async function waitForUpdate(id: string) {
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    await sleep(3000);
    const result = await api<{state: string; toolset_id?: string}>('toolset-updates/' + id);
    if (result.state === 'completed') return result;
    if (result.state === 'failed') throw new Error('ツールセット更新に失敗しました。旧版を引き続き使用します。');
  }
  throw new Error('ツールセット更新の完了を確認できません。設定画面を開き直して状態を確認してください。');
}

export function setupSettings() {
  onSubmit('settings-form', async () => {
    if (!settings) await loadSettings();
    settings = await api<Settings>('settings', {
      ...settings!,
      total_slots: Number(input('total-slots').value),
      video_slots: Number(input('video-slots').value),
      gallery_slots: Number(input('gallery-slots').value),
      time_budget: Math.round(Number(input('time-budget').value) * 3600),
    }, 'PATCH');
    notice('実行予算を保存しました。');
  });
  onSubmit('root-form', async () => {
    await api('output-roots', {path: input('root-path').value});
    input('root-path').value = '';
    await loadSettings();
    notice('保存先を検証して登録しました。');
  });
  onSubmit('cookie-form', async () => {
    const file = input('cookie-file').files?.[0];
    if (!file || file.size > 262144) throw new Error('256 KiB以下の認証ファイルを選択してください。');
    await api('credentials', {name: input('cookie-name').value, content: await file.text()});
    input('cookie-file').value = '';
    input('cookie-name').value = '';
    notice('認証情報を新しい版として取り込みました。');
    await loadCredentials();
  });
  const backup = $<HTMLButtonElement>('backup');
  backup.onclick = () => run(backup, async () => {
    await api('backups', {});
    notice('data/backupsにバックアップを保存しました。');
  });
  const activate = $<HTMLButtonElement>('activate-toolset');
  activate.onclick = () => run(activate, async () => {
    await api('toolset-updates', {toolset_id: select('toolset-choice').value});
    await loadSettings();
    notice('新規受付用のツールセットを切り替えました。');
  });
  const update = $<HTMLButtonElement>('update-toolset');
  update.onclick = () => run(update, async () => {
    const status = $('update-status');
    const job = await api<{id: string}>('toolset-updates', {});
    status.textContent = '公式安定版を取得し、独立環境で検証しています…';
    try {
      const result = await waitForUpdate(job.id);
      status.textContent = '検証完了: ' + (result.toolset_id || '');
      await loadSettings();
    } catch (error) {
      status.textContent = '';
      throw error;
    }
  });
}
