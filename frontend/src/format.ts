import type {Source} from './types';

export const terminal = new Set(['succeeded', 'partial', 'failed', 'cancelled']);
export const live = new Set(['running', 'stopping', 'recovering']);
export const states: Record<string, string> = {
  queued: '待機中', running: '取得中', stopping: '停止処理中', paused: '一時停止', blocked: '確認が必要',
  recovering: '復旧中', succeeded: '完了', partial: '一部成功', failed: '失敗', cancelled: 'キャンセル',
};
export const kinds: Record<string, string> = {video: '動画', gallery: '画像'};

export const bytes = (value?: number) => value == null ? '—'
  : value >= 1024 ** 3 ? (value / 1024 ** 3).toFixed(1) + ' GiB'
  : value >= 1024 ** 2 ? (value / 1024 ** 2).toFixed(1) + ' MiB'
  : (value / 1024).toFixed(0) + ' KiB';

export const duration = (seconds: number) => seconds >= 3600
  ? `${Math.floor(seconds / 3600)}時間${Math.floor(seconds % 3600 / 60)}分`
  : seconds >= 60 ? `${Math.floor(seconds / 60)}分${Math.floor(seconds % 60)}秒`
  : `${Math.max(0, Math.floor(seconds))}秒`;

export function progressText(source: Source) {
  if (source.state !== 'running') return '';
  const {downloaded_bytes, total_bytes, speed, eta} = source.progress;
  if (downloaded_bytes == null && total_bytes == null) return '開始しています…';
  const percent = total_bytes ? ` (${Math.min(100, Math.floor((downloaded_bytes || 0) * 100 / total_bytes))}%)` : '';
  return `${bytes(downloaded_bytes)} / ${bytes(total_bytes)}${percent} · ${bytes(speed)}/s`
    + (eta != null && eta > 0 ? ' · 残り ' + duration(eta) : '');
}
