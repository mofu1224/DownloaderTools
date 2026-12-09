// 画面部品の生成と、通知・ボタン実行の共通処理。

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const input = (id: string) => $<HTMLInputElement>(id);
export const select = (id: string) => $<HTMLSelectElement>(id);

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

let noticeTimer: number | undefined;
// 成功の通知は数秒で消し、エラーは閉じるまで残す。
export function notice(message: string, error = false) {
  const el = $('notice');
  $('notice-text').textContent = message;
  el.hidden = false;
  el.classList.toggle('error', error);
  el.setAttribute('role', error ? 'alert' : 'status');
  clearTimeout(noticeTimer);
  if (!error) noticeTimer = window.setTimeout(() => { el.hidden = true; }, 6000);
}
$('notice-close').onclick = () => { clearTimeout(noticeTimer); $('notice').hidden = true; };

export const fail = (error: unknown) => notice((error as Error).message || String(error), true);

// 無効化でフォーカスが外れても、操作したボタン（カードが作り直された場合は同じカード）へ戻す。
export let focusIntent: {id: string; text: string} | null = null;
export function takeFocusIntent(id: string) {
  if (focusIntent?.id !== id || document.activeElement !== document.body) return null;
  const text = focusIntent.text;
  focusIntent = null;
  return text;
}

export async function run(button: HTMLButtonElement, action: () => Promise<unknown> | unknown) {
  if (button.disabled) return;
  const hadFocus = document.activeElement === button;
  const card = button.closest<HTMLElement>('.source-card');
  if (hadFocus && card) focusIntent = {id: card.dataset.id!, text: button.textContent || ''};
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
    if (hadFocus && button.isConnected && document.activeElement === document.body) button.focus();
    if (focusIntent?.id === card?.dataset.id) focusIntent = null;
  }
}

export function button(text: string, action: () => Promise<unknown> | unknown, cls = 'text-button') {
  const b = node('button', text, cls);
  b.type = 'button';
  b.onclick = () => run(b, action);
  return b;
}

export function empty(target: HTMLElement, title: string, description: string) {
  const el = node('div', undefined, 'empty-state');
  el.append(node('strong', title), node('p', description));
  target.replaceChildren(el);
}

// フォームの送信を共通化し、送信ボタンを処理中は無効にする。
export function onSubmit(id: string, action: () => Promise<unknown>) {
  const form = $<HTMLFormElement>(id);
  form.onsubmit = event => {
    event.preventDefault();
    const submitter = (event.submitter as HTMLButtonElement | null) || form.querySelector<HTMLButtonElement>('[type=submit]')!;
    void run(submitter, action);
  };
}
