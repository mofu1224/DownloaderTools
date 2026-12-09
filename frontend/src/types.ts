export type Progress = {
  attempt_id?: string; seq?: number; downloaded_bytes?: number; total_bytes?: number; speed?: number; eta?: number;
};
export type Source = {
  id: string; display_url: string; kind: string; provider: string; state: string; reason: string | null;
  phase: string; revision: number; attempt_id: string | null; completed_count: number; skipped_count: number;
  counts_complete: boolean; toolset_id: string; output_root_id: string; progress: Progress; references?: number;
};
export type Snapshot = {sources: Source[]; diagnostics: {error: string | null; running: number}};
export type Settings = {
  revision: number; total_slots: number; video_slots: number; gallery_slots: number;
  reserve_bytes: number; time_budget: number;
};
export type Credential = {id: string; name: string; domains: string[]; version: number};
export type Root = {id: string; path: string};
export type Tool = {id: string; active: boolean; versions: Record<string, string>};
