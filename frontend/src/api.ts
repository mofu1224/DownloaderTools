// サーバーAPIとの通信。応答のない要求・JSON以外の応答・セッション切れを利用者向けの文に変換する。

export const reasons: Record<string, string> = {
  TOOLSET_UNAVAILABLE: '実行ツールが未設定です。設定を確認してください。',
  DISK_SPACE_LOW: '空き容量が不足しています。',
  OUTPUT_CONFLICT: '保存先に異なるファイルがあります。',
  time_budget: '実行時間上限です。延長して再開できます。',
  ENGINE_PROTOCOL_ERROR: 'エンジンの構造化出力を確認できません。',
  HOST_EXIT_UNPROVEN: 'プロセスの終了を確認できません。',
  OUTPUT_OWNERSHIP_UNRESOLVED: '保存先の所有プロセスを確認できません。',
  shutdown: 'アプリ終了に伴う一時停止',
  DATE_CONTRACT_UNVERIFIED: 'このサイトの期間指定は未対応です。',
  CREDENTIAL_IN_USE: '未完了のSourceがこのCookie版を使用しています。',
  SOURCE_TERMINAL: '完了済みです。「再試行」を使用してください。',
  SESSION_REQUIRED: '接続が切れました。起動リンクから開き直してください。',
  REVISION_CONFLICT: '設定が更新されています。画面を再読み込みしてください。',
  CREDENTIAL_REPLACEMENT_REQUIRED: '元のCookie版は削除されています。新しいCookieを取り込み、ダウンロード画面で選択してから再試行してください。',
  ENGINE_STALLED: '5分間応答がありません。自動再開は最大2回です。ログを確認できます。',
  ARCHIVE_INVALID: 'ZIPが破損・暗号化されているか、検証上限（展開量4GiB／1万項目）を超えています。',
  INPUT_INVALID: '入力を確認してください。URLはhttp://またはhttps://で指定し、設定値を有効な範囲にしてください。入力内容は保持しています。',
  COOKIE_INVALID: 'Cookieファイルの形式または有効期限が不正です。サイトからNetscape TXTまたは対応JSONで書き出し直してください。登録は行っていません。',
  BOOTSTRAP_INVALID: '起動リンクが無効または使用済みです。接続済みのブラウザを使うか、アプリを再起動して新しいリンクで接続してください。',
  TIME_BUDGET_INVALID: '実行上限は1分〜168時間の数値で指定してください。現在の実行上限は変更していません。',
  OUTPUT_UNAVAILABLE: '保存先へ書き込めないか、別の処理が使用しています。ローカルの保存先とアクセス権を確認してください。登録は行っていません。',
  DB_UNAVAILABLE: 'データベースが一時的に使用できません。しばらくしてから再度お試しください。',
  DB_QUEUE_FULL: '処理が混み合っています。しばらくしてから再度お試しください。',
  QUEUE_FULL: '未完了のSourceが上限（1,000件）に達しています。完了を待ってから追加してください。',
};

export class ApiError extends Error {
  constructor(message: string, readonly code: string | null = null, readonly status = 0) {
    super(message);
  }
}

const TIMEOUT = 30_000;
let csrf = '';
let sessionLost: () => void = () => {};

export function setCsrf(value: string) { csrf = value; }
export function onSessionLost(handler: () => void) { sessionLost = handler; }

export async function api<T = any>(path: string, body?: unknown, method?: string, key?: string): Promise<T> {
  const headers: Record<string, string> = {'X-CSRF-Token': csrf};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  let response: Response;
  try {
    response = await fetch('/api/v1/' + path, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (error) {
    const timeout = (error as Error).name === 'TimeoutError';
    throw new ApiError(timeout
      ? 'サーバーの応答がありません。しばらくしてから再度お試しください。'
      : 'サーバーに接続できません。アプリが起動しているか確認してください。', 'NETWORK');
  }
  let data: any = null;
  try { data = await response.json(); } catch { /* JSON以外の応答は下で扱う */ }
  if (!response.ok) {
    const code: string | null = data?.error?.code ?? null;
    if (code === 'SESSION_REQUIRED') sessionLost();
    throw new ApiError((code && reasons[code]) || code || `通信エラー (${response.status})`, code, response.status);
  }
  if (data === null) throw new ApiError(`サーバーの応答を読み取れません (${response.status})`, 'RESPONSE_INVALID', response.status);
  return data as T;
}

export const sleep = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
