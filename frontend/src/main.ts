import './style.css';

type Source = {id:string; display_url:string; kind:string; provider:string; state:string; reason:string|null;
  phase:string; revision:number; attempt_id:string|null; completed_count:number; skipped_count:number;
  counts_complete:boolean; toolset_id:string; output_root_id:string; progress:Progress; references?:number};
type Progress = {attempt_id?:string; seq?:number; downloaded_bytes?:number; total_bytes?:number; speed?:number; eta?:number};
type Snapshot = {sources:Source[]; diagnostics:{error:string|null;running:number}};
type Settings = {revision:number;total_slots:number;video_slots:number;gallery_slots:number;reserve_bytes:number;time_budget:number};
type Credential = {id:string;name:string;domains:string[];version:number};
type Root = {id:string;path:string};
type Tool = {id:string;active:boolean;versions:Record<string,string>};
const $ = <T extends HTMLElement=HTMLElement>(id:string):T => document.getElementById(id) as T;
const input = (id:string) => $<HTMLInputElement>(id);
const select = (id:string) => $<HTMLSelectElement>(id);
let csrf = '';
let settings:Settings;
let currentTab = 'download';
let historyCursor:number|null = null;
let polling:number|undefined;
let pollDelay = 2000;
let detailSource:string|null = null;
let detailOffset = 0;
let detailTimer:number|undefined;
let noticeTimer:number|undefined;
const sourceMap = new Map<string,Source>();
const historyMap = new Map<string,Source>();
const terminal = new Set(['succeeded','partial','failed','cancelled']);
const states:Record<string,string> = {queued:'待機中',running:'取得中',stopping:'停止処理中',paused:'一時停止',blocked:'確認が必要',recovering:'復旧中',succeeded:'完了',partial:'一部成功',failed:'失敗',cancelled:'キャンセル'};
const reasons:Record<string,string> = {TOOLSET_UNAVAILABLE:'実行ツールが未設定です。設定を確認してください。',DISK_SPACE_LOW:'空き容量が不足しています。',OUTPUT_CONFLICT:'保存先に異なるファイルがあります。',time_budget:'実行時間上限です。延長して再開できます。',ENGINE_PROTOCOL_ERROR:'エンジンの構造化出力を確認できません。',HOST_EXIT_UNPROVEN:'プロセスの終了を確認できません。',OUTPUT_OWNERSHIP_UNRESOLVED:'保存先の所有プロセスを確認できません。',shutdown:'アプリ終了に伴う一時停止',DATE_CONTRACT_UNVERIFIED:'このサイトの期間指定は未対応です。',CREDENTIAL_IN_USE:'未完了のSourceがこのCookie版を使用しています。',SOURCE_TERMINAL:'完了済みです。「再試行」を使用してください。',SESSION_REQUIRED:'起動リンクから接続してください。',REVISION_CONFLICT:'設定が更新されています。画面を再読み込みしてください。'};
reasons.CREDENTIAL_REPLACEMENT_REQUIRED='元のCookie版は削除されています。新しいCookieを取り込み、ダウンロード画面で選択してから再試行してください。';
reasons.ENGINE_STALLED='5分間応答がありません。自動再開は最大2回です。ログを確認できます。';
reasons.ARCHIVE_INVALID='ZIPが破損・暗号化されているか、検証上限（展開量4GiB／1万項目）を超えています。';
reasons.INPUT_INVALID='入力を確認してください。URLはhttp://またはhttps://で指定し、設定値を有効な範囲にしてください。入力内容は保持しています。';
reasons.COOKIE_INVALID='Cookieファイルの形式または有効期限が不正です。サイトからNetscape TXTまたは対応JSONで書き出し直してください。登録は行っていません。';
reasons.BOOTSTRAP_INVALID='起動リンクが無効または使用済みです。接続済みのブラウザを使うか、アプリを再起動して新しいリンクで接続してください。';
reasons.TIME_BUDGET_INVALID='実行上限は1分〜168時間の数値で指定してください。現在の実行上限は変更していません。';
reasons.OUTPUT_UNAVAILABLE='保存先へ書き込めないか、別の処理が使用しています。ローカルの保存先とアクセス権を確認してください。登録は行っていません。';

// 成功の通知は数秒で消し、エラーは閉じるまで残す。
function notice(message:string, error=false) {
  const el=$('notice');$('notice-text').textContent=message;el.hidden=false;el.classList.toggle('error',error);
  el.setAttribute('role',error?'alert':'status');
  clearTimeout(noticeTimer);if(!error)noticeTimer=window.setTimeout(()=>{el.hidden=true;},6000);
}
$('notice-close').onclick=()=>{clearTimeout(noticeTimer);$('notice').hidden=true;};
function applyTheme(dark:boolean) {
  document.documentElement.dataset.theme=dark?'dark':'light';
  $('theme').setAttribute('aria-pressed',String(dark));
  $('theme').title=dark?'ライトモードに切り替え':'ダークモードに切り替え';
}
const themeKey='downloader-tools.theme';
const preferencesKey='downloader-tools.preferences';
let initialDark=matchMedia('(prefers-color-scheme: dark)').matches;
try { const saved=localStorage.getItem(themeKey); if(saved!==null)initialDark=saved==='dark'; } catch {}
applyTheme(initialDark);
$('theme').onclick=()=>{
  const dark=document.documentElement.dataset.theme!=='dark';
  try {localStorage.setItem(themeKey,dark?'dark':'light');applyTheme(dark);}
  catch {notice('テーマを保存できませんでした。ブラウザーの保存設定を確認してください。',true);}
};
async function api<T=any>(path:string, body?:unknown, method?:string, key?:string):Promise<T> {
  const headers:Record<string,string>={'X-CSRF-Token':csrf};
  if(body!==undefined) headers['Content-Type']='application/json';
  if(key) headers['Idempotency-Key']=key;
  const response=await fetch('/api/v1/'+path,{method:method||(body===undefined?'GET':'POST'),headers,body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok) throw new Error(reasons[data.error?.code]||data.error?.message||`通信エラー (${response.status})`);
  return data as T;
}
function node<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,cls?:string) {const el=document.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;return el;}
function button(text:string,action:()=>Promise<unknown>|unknown,cls='text-button') {const b=node('button',text,cls);b.type='button';b.onclick=()=>run(b,action);return b;}
// 無効化でフォーカスが外れても、操作したボタン（カードが作り直された場合は同じカード）へ戻す。
let focusIntent:{id:string;text:string}|null=null;
async function run(button:HTMLButtonElement,action:()=>Promise<unknown>|unknown) {
  const hadFocus=document.activeElement===button;const card=button.closest<HTMLElement>('.source-card');
  if(hadFocus&&card)focusIntent={id:card.dataset.id!,text:button.textContent||''};
  button.disabled=true;
  try{await action();}catch(error){notice(String((error as Error).message),true);}
  finally{button.disabled=false;if(hadFocus&&button.isConnected&&document.activeElement===document.body)button.focus();if(focusIntent?.id===card?.dataset.id)focusIntent=null;}
}
function empty(target:HTMLElement,title:string,description:string) {const el=node('div',undefined,'empty-state');el.append(node('h3',title),node('p',description));target.replaceChildren(el);}
const bytes=(value?:number)=>value==null?'—':value>=1024**3?(value/1024**3).toFixed(1)+' GiB':value>=1024**2?(value/1024**2).toFixed(1)+' MiB':(value/1024).toFixed(0)+' KiB';
const duration=(seconds:number)=>seconds>=3600?`${Math.floor(seconds/3600)}時間${Math.floor(seconds%3600/60)}分`:seconds>=60?`${Math.floor(seconds/60)}分${Math.floor(seconds%60)}秒`:`${Math.max(0,Math.floor(seconds))}秒`;
function progressText(source:Source) {
  if(source.state!=='running')return source.counts_complete?'件数確定':'総件数は未確定';
  const {downloaded_bytes,total_bytes,speed,eta}=source.progress;
  const percent=total_bytes?` (${Math.min(100,Math.floor((downloaded_bytes||0)*100/total_bytes))}%)`:'';
  return `${bytes(downloaded_bytes)} / ${bytes(total_bytes)}${percent} · ${bytes(speed)}/s${eta!=null&&eta>0?' · 残り '+duration(eta):''}`;
}
function paintProgress(card:HTMLElement,source:Source) {
  const bar=card.querySelector('progress')!;
  if(source.progress.total_bytes)bar.value=Math.min(1,(source.progress.downloaded_bytes||0)/source.progress.total_bytes);
  else if(source.state!=='running')bar.value=terminal.has(source.state)?1:0;
  else bar.removeAttribute('value');
  card.querySelector('.source-speed')!.textContent=progressText(source);
}
// 進捗以外の表示内容が変わったときだけカードを作り直す。
const signature=(source:Source)=>[source.revision,source.state,source.reason,source.completed_count,source.skipped_count,source.counts_complete].join('|');
function sourceCard(source:Source) {
  const article=node('article',undefined,'source-card state-'+source.state);article.dataset.id=source.id;article.dataset.signature=signature(source);
  const icon=node('div',source.kind==='video'?'▶':'▧','source-icon');icon.setAttribute('aria-hidden','true');
  const info=node('div',undefined,'source-info');
  const title=node('div',undefined,'source-title');title.append(node('strong',source.display_url),node('span',states[source.state]||source.state,'state state-'+source.state));
  const meta=node('p',`${source.provider.replace('generic:','')} · 保存 ${source.completed_count}件 · スキップ ${source.skipped_count}件`,'source-meta');
  const progress=node('div',undefined,'progress-track');const bar=node('progress');bar.max=1;
  bar.setAttribute('aria-label','この項目の転送進捗');progress.append(bar);
  const speed=node('span',undefined,'source-speed');
  info.append(title,meta);
  if(source.reason)info.append(node('p',reasons[source.reason]||source.reason,'source-reason'));
  info.append(progress,speed);
  const actions=node('div',undefined,'source-actions');
  if(!terminal.has(source.state)) {
    if(source.state==='queued'||source.state==='running')actions.append(button('一時停止',()=>control(source,'pause')));
    if(source.state==='paused'||source.state==='blocked'||source.state==='stopping')actions.append(button('再開',()=>control(source,'resume')));
    actions.append(button('キャンセル',()=>control(source,'cancel')));
  } else if(source.state!=='succeeded') actions.append(button('再試行',async()=>{await api('retries',{source_id:source.id,credential_id:select('credential').value||null},'POST',crypto.randomUUID());notice('新しいSourceを追加しました。');await refresh();}));
  actions.append(button('詳細',()=>detail(source.id)));
  article.append(icon,info,actions);paintProgress(article,source);return article;
}
async function control(source:Source,action:string,ask=true) {
  let path=`sources/${source.id}/${action}`;
  if(action==='resume'&&source.reason==='time_budget'){if(!ask)return;const hours=prompt('新しい累積実行上限（時間）','12');if(!hours)return;path+='?budget='+Math.floor(Number(hours)*3600);}
  await api(path,{});await refresh();
}
// 既存のカードとフォーカスを保ったまま、変わったカードだけを差し替えて並べ直す。
function reconcile(list:HTMLElement,sources:Source[]) {
  const existing=new Map<string,HTMLElement>();
  for(const el of list.querySelectorAll<HTMLElement>(':scope > .source-card'))existing.set(el.dataset.id!,el);
  const active=document.activeElement;
  let cursor=list.firstElementChild;
  for(const source of sources){
    const old=existing.get(source.id);let card:HTMLElement;let focused:string|null=null;
    if(old&&old.dataset.signature===signature(source)){card=old;paintProgress(card,source);}
    else{
      card=sourceCard(source);
      if(old?.contains(document.activeElement))focused=document.activeElement!.textContent;
      else if(old&&focusIntent?.id===source.id&&document.activeElement===document.body){focused=focusIntent.text;focusIntent=null;}
      if(old){if(cursor===old)cursor=old.nextElementSibling;old.replaceWith(card);}
    }
    if(card===cursor)cursor=cursor.nextElementSibling;else list.insertBefore(card,cursor);
    // 作り直したカードでは、同じ名前の操作（無ければ先頭の操作）へフォーカスを戻す。
    if(focused!==null)([...card.querySelectorAll('button')].find(b=>b.textContent===focused)||card.querySelector('button'))?.focus();
  }
  while(cursor){const next=cursor.nextElementSibling;cursor.remove();cursor=next;}
  // 並べ替えで移動したカードのフォーカスも元に戻す。
  if(active instanceof HTMLElement&&active.isConnected&&list.contains(active)&&document.activeElement!==active)active.focus();
}
function renderSnapshot(snapshot:Snapshot){
  const list=$('queue-list');
  const incoming=new Set(snapshot.sources.map(s=>s.id));
  for(const id of sourceMap.keys())if(!incoming.has(id))sourceMap.delete(id);
  for(const source of snapshot.sources){const old=sourceMap.get(source.id);if(!old||source.revision>=old.revision)sourceMap.set(source.id,source);}
  if(sourceMap.size)reconcile(list,[...sourceMap.values()]);
  else if(!list.querySelector('.empty-state'))empty(list,'キューは空です','保存したいメディアのURLを追加してください。');
  const sources=[...sourceMap.values()];
  $('running-count').replaceChildren(document.createTextNode(String(snapshot.diagnostics.running)),node('small',' 件'));
  $('waiting-count').replaceChildren(document.createTextNode(String(sources.filter(s=>s.state==='queued'||s.state==='paused').length)),node('small',' 件'));
  $('saved-count').replaceChildren(document.createTextNode(String(sources.reduce((n,s)=>n+s.completed_count,0))),node('small',' ファイル'));
  $<HTMLButtonElement>('pause-all').disabled=!sources.some(s=>s.state==='queued'||s.state==='running');
  $<HTMLButtonElement>('resume-all').disabled=!sources.some(s=>s.state==='paused'||s.state==='blocked');
  if(snapshot.diagnostics.error)notice('実行を保留しています: '+snapshot.diagnostics.error,true);
}
// 同時に届いた更新要求は1回の取得へまとめ、画面が裏にある間は表示へ戻るまで遅らせる。
let refreshing:Promise<void>|null=null;
let refreshAgain=false;
let refreshDeferred=false;
function refresh():Promise<void>{
  if(refreshing){refreshAgain=true;return refreshing;}
  refreshing=(async()=>{try{do{refreshAgain=false;renderSnapshot(await api<Snapshot>('snapshot'));}while(refreshAgain);}finally{refreshing=null;}})();
  return refreshing;
}
function requestRefresh(){
  if(document.hidden){refreshDeferred=true;return;}
  void refresh().catch(e=>notice(e.message,true));
  if(currentTab==='history')void history(false,true).catch(e=>notice(e.message,true));
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&refreshDeferred){refreshDeferred=false;requestRefresh();}});
const pendingProgress=new Set<string>();
let progressFrame=0;
function updateProgress(message:{source_id:string;progress:Progress}){
  const source=sourceMap.get(message.source_id);if(!source||terminal.has(source.state)||source.attempt_id!==message.progress.attempt_id)return;
  if((source.progress.seq||0)>=(message.progress.seq||0))return;
  source.progress=message.progress;pendingProgress.add(source.id);
  // 高頻度の進捗通知は描画フレームごとに1回だけ反映する。
  if(!progressFrame)progressFrame=requestAnimationFrame(()=>{
    progressFrame=0;
    for(const id of pendingProgress){const card=$('queue-list').querySelector<HTMLElement>(`:scope > [data-id="${CSS.escape(id)}"]`);const current=sourceMap.get(id);if(card&&current)paintProgress(card,current);}
    pendingProgress.clear();
  });
}
async function history(more=false,merge=false){
  const list=$('history-list');
  if(!more&&!merge){historyCursor=null;historyMap.clear();}
  const page=await api<{items:Source[];next_cursor:number|null}>('sources?limit=50'+(more&&historyCursor?'&cursor='+historyCursor:''));
  if(merge){
    // 先頭ページだけを取り直し、読み込み済みの続きとスクロール位置は保つ。
    const rest=[...historyMap.values()].filter(s=>!page.items.some(item=>item.id===s.id));
    historyMap.clear();for(const s of [...page.items,...rest])historyMap.set(s.id,s);
    if(historyCursor===null)historyCursor=page.next_cursor;
  }else{for(const s of page.items)historyMap.set(s.id,s);historyCursor=page.next_cursor;}
  if(historyMap.size)reconcile(list,[...historyMap.values()]);
  else empty(list,'履歴はまだありません','受付済みのSourceがここに表示されます。');
  $('more-history').hidden=!historyCursor;
}
async function followLog(id:string){
  if(detailSource!==id||!$<HTMLDialogElement>('detail-dialog').open)return;
  let delay=1000;
  try{
    const log=await api<{text:string;next_offset:number}>(`sources/${id}/logs?offset=${detailOffset}`);
    if(detailSource!==id)return;
    const target=$('detail-log');
    const atBottom=target.scrollHeight-target.scrollTop-target.clientHeight<40;
    const previous=detailOffset===0?'':target.textContent||'';
    target.textContent=(previous+log.text).slice(-200000)||'ログの出力を待っています…';
    if(atBottom)target.scrollTop=target.scrollHeight;
    delay=log.next_offset-detailOffset>=65532?100:1000;
    detailOffset=log.next_offset;
  }catch(error){if(detailSource===id)notice(`ログ取得: ${(error as Error).message}`,true);delay=5000;}
  if(detailSource===id)detailTimer=window.setTimeout(()=>void followLog(id),delay);
}
async function detail(id:string){const source=await api<Source&{profile:unknown;skip_reasons:{reason:string;count:number}[];artifacts:{relative_path:string;valid:boolean}[];references:number}>('sources/'+id);const content=$('detail-content');content.replaceChildren(node('p',`${states[source.state]} · 保存 ${source.completed_count}件`),node('p',`ツールセット: ${source.toolset_id}`),node('p',`参照Batch: ${source.references}件（停止操作はすべての参照先へ影響します）`));
  const labels:Record<string,string>={DATE_UNKNOWN:'投稿日時不明',DATE_OUTSIDE_RANGE:'指定期間外',MEDIA_POLICY_IMAGES_ONLY:'画像以外'};
  for(const {reason,count} of source.skip_reasons)content.append(node('p',`${labels[reason]||reason}でスキップ: ${count}件`));
  const profile=node('details');profile.append(node('summary','保存オプション'),node('pre',JSON.stringify(source.profile,null,2)));
  content.append(button('保存先を開く',()=>api('outputs/open',{output_root_id:source.output_root_id}),'secondary'));
  if(source.artifacts.length){const files=node('ul',undefined,'artifact-list');files.append(...source.artifacts.map(artifact=>node('li',(artifact.valid?'✓ ':'欠損・変更あり: ')+artifact.relative_path)));content.append(files);}
  content.append(profile);clearTimeout(detailTimer);detailSource=id;detailOffset=0;$('detail-log').textContent='ログを読み込んでいます…';$<HTMLDialogElement>('detail-dialog').showModal();void followLog(id);}
async function loadCredentials(){const credentials=await api<Credential[]>('credentials');const chosen=select('credential').value;const options=[new Option('使用しない',''),...credentials.map(c=>new Option(c.name,c.id))];select('credential').replaceChildren(...options);if(credentials.some(c=>c.id===chosen))select('credential').value=chosen;const target=$('credential-list');target.replaceChildren(...credentials.map(c=>{const row=node('div',undefined,'credential-row');const name=node('div',undefined,'grow');name.append(node('strong',`${c.name} · v${c.version}`),node('small',c.domains.join(', ')));row.append(name,button('名前を変更',async()=>{const value=prompt('新しい表示名',c.name);if(value){await api('credentials/'+c.id,{name:value},'PATCH');await loadCredentials();}}),button('削除',async()=>{if(!confirm(`「${c.name}」を削除しますか？`))return;await api('credentials/'+c.id,undefined,'DELETE');await loadCredentials();}));return row;}));if(!credentials.length)empty(target,'Cookieは未登録です','認証が必要なサイトを利用する場合に取り込んでください。');}
async function loadSettings(){
  const [s,roots,diagnostics]=await Promise.all([api<Settings>('settings'),api<Root[]>('output-roots'),api<{tools:Tool[]}>('diagnostics')]);settings=s;
  input('total-slots').value=String(s.total_slots);input('video-slots').value=String(s.video_slots);input('gallery-slots').value=String(s.gallery_slots);input('time-budget').value=String(s.time_budget/3600);
  const chosen=select('output-root').value||preferences().output_root;
  select('output-root').replaceChildren(...roots.map(r=>new Option((r.id==='default'?'標準 · ':'')+r.path,r.id)));
  if(roots.some(r=>r.id===chosen))select('output-root').value=chosen!;
  $('roots-list').replaceChildren(...roots.map(r=>{const row=node('div',undefined,'credential-row');row.append(node('code',r.path,'grow'),button('開く',()=>api('outputs/open',{output_root_id:r.id})));return row;}));
  select('toolset-choice').replaceChildren(...diagnostics.tools.map(t=>new Option(t.id+(t.active?'（使用中）':''),t.id)));
  $('toolsets-list').replaceChildren(...diagnostics.tools.map(t=>node('p',`${t.active?'● 使用中':'○'} ${t.id} · ${Object.entries(t.versions).map(([k,v])=>`${k} ${v}`).join(' / ')}`,'help')));
  if(!diagnostics.tools.length)$('toolsets-list').textContent='検証済みtoolsetがありません。セットアップを実行してください。';
  $('diagnostics').textContent=JSON.stringify(diagnostics,null,2);
}
const descriptions:Record<string,[string,string]>={download:['ダウンロード','URLを追加して、動画と画像をまとめて保存。'],history:['履歴','取得結果と保存済みファイルを確認。'],credentials:['認証','サイトごとのCookieを、このPC内で管理。'],settings:['設定','実行予算と保存先、ツールセットを管理。']};
async function tab(name:string){currentTab=name;for(const key of Object.keys(descriptions))$('panel-'+key).hidden=key!==name;for(const button of document.querySelectorAll<HTMLButtonElement>('[data-tab]')){if(button.dataset.tab===name)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');}[$('page-title').textContent,$('page-description').textContent]=descriptions[name];if(name==='history')await history();if(name==='credentials')await loadCredentials();if(name==='settings')await loadSettings();}
async function initialize(){
  const bootstrap=location.hash.startsWith('#token=')?decodeURIComponent(location.hash.slice(7)):null;
  historyApiReplace();
  let session;
  try { session=await api('session'); } catch(error) { if(!bootstrap)throw error;session=await api('session',{token:bootstrap}); }
  csrf=session.csrf;
  await Promise.all([refresh(),loadCredentials(),loadSettings()]);
  const stream=new EventSource('/api/v1/events');
  stream.addEventListener('snapshot',event=>{renderSnapshot(JSON.parse((event as MessageEvent).data));$('connection').textContent='接続済み';$('connection').dataset.state='online';clearTimeout(polling);polling=undefined;pollDelay=2000;});
  stream.addEventListener('refresh',requestRefresh);
  stream.addEventListener('progress',event=>updateProgress(JSON.parse((event as MessageEvent).data)));
  stream.onerror=()=>{$('connection').textContent='再接続しています…';$('connection').dataset.state='offline';if(!polling){const poll=async()=>{try{await refresh();}catch{}pollDelay=Math.min(30000,pollDelay*2);polling=window.setTimeout(poll,document.hidden?30000:pollDelay);};polling=window.setTimeout(poll,pollDelay);}};
}
function historyApiReplace(){window.history.replaceState(null,'',location.pathname+location.search);}
for(const nav of document.querySelectorAll<HTMLButtonElement>('[data-tab]'))nav.onclick=()=>run(nav,()=>tab(nav.dataset.tab!));
type Preferences={kind?:string;container?:string;height?:string;playlist?:boolean;media_policy?:string;output_root?:string};
function preferences():Preferences{try{return JSON.parse(localStorage.getItem(preferencesKey)||'{}') as Preferences;}catch{return {};}}
function savePreferences(){
  const value:Preferences={kind:document.querySelector<HTMLInputElement>('[name="kind"]:checked')!.value,container:select('container').value,height:select('height').value,playlist:input('playlist').checked,media_policy:select('media-policy').value,output_root:select('output-root').value};
  try{localStorage.setItem(preferencesKey,JSON.stringify(value));}catch{}
}
function restorePreferences(){
  const saved=preferences();
  const pick=(el:HTMLSelectElement,value?:string)=>{if(value&&[...el.options].some(o=>o.value===value))el.value=value;};
  pick(select('container'),saved.container);pick(select('height'),saved.height);pick(select('media-policy'),saved.media_policy);
  if(saved.playlist!=null)input('playlist').checked=saved.playlist;
  const kind=document.querySelector<HTMLInputElement>(`[name="kind"][value="${saved.kind==='gallery'?'gallery':'video'}"]`)!;kind.checked=true;showKind(kind.value);
}
function parseUrls(){
  const all=$<HTMLTextAreaElement>('urls').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  return {all,unique:[...new Set(all)]};
}
// 入力中のURL件数と重複・上限超過をその場で示す。
function updateUrlStatus(){
  const {all,unique}=parseUrls();const status=$('url-status');
  const duplicates=all.length-unique.length;
  status.textContent=!all.length?'Ctrl+Enter（⌘+Enter）でも追加できます。':`${unique.length}件${duplicates?`（重複${duplicates}件は除外）`:''}${unique.length>100?' · 上限は100件です':''}`;
  status.classList.toggle('over',unique.length>100);
}
function updateDateControls(){
  const urls=$<HTMLTextAreaElement>('urls').value.trim().split(/\s+/);
  const supported=urls.every(value=>{try{const url=new URL(value);return ['pixiv.net','www.pixiv.net'].includes(url.hostname)&&/^\/(?:en\/)?(?:artworks\/\d+|users\/\d+\/artworks)\/?$/.test(url.pathname);}catch{return false;}});
  $<HTMLFieldSetElement>('gallery-dates').disabled=!supported && !input('date-from').value && !input('date-to').value;
  return supported;
}
function showKind(kind:string){$('video-options').hidden=kind!=='video';$('gallery-options').hidden=kind!=='gallery';$('options-summary').textContent=kind==='video'?'保存形式・解像度・保存先':'取得対象・投稿日・保存先';}
$('urls').addEventListener('input',()=>{updateDateControls();updateUrlStatus();});
$('urls').addEventListener('keydown',event=>{if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();$<HTMLFormElement>('download-form').requestSubmit();}});
for(const radio of document.querySelectorAll<HTMLInputElement>('[name="kind"]'))radio.onchange=()=>{showKind(radio.value);updateDateControls();savePreferences();};
for(const id of ['container','height','playlist','media-policy','output-root'])$(id).addEventListener('change',savePreferences);
restorePreferences();updateUrlStatus();
$<HTMLFormElement>('download-form').onsubmit=event=>{event.preventDefault();void run($<HTMLButtonElement>('submit-download'),async()=>{
  const kind=document.querySelector<HTMLInputElement>('[name="kind"]:checked')!.value;
  const {all,unique:urls}=parseUrls();
  if(!urls.length||urls.length>100)throw new Error('URLは1〜100件で入力してください。');
  const dates:Record<string,string|null>={};
  if(kind==='gallery'&&(input('date-from').value||input('date-to').value)){
    if(!updateDateControls())throw new Error('期間指定はPixivの作品・作品一覧のみ対応しています。期間を解除するか、対応URLだけを入力してください。');
    dates.date_from=input('date-from').value||null;dates.date_to=input('date-to').value||null;
    if(dates.date_from&&dates.date_to&&dates.date_from>dates.date_to)throw new Error('終了日は開始日以降を指定してください。');
    dates.timezone=input('date-zone').value.trim();
  }
  const profile=await api('profiles',{name:'カスタム',kind,container:kind==='video'?select('container').value:'original',height:Number(select('height').value),playlist:input('playlist').checked,media_policy:select('media-policy').value,...dates});
  const result=await api('batches',{kind,urls,profile_id:profile.id,credential_id:select('credential').value||null,output_root_id:select('output-root').value},'POST',crypto.randomUUID());const shared=result.sources.filter((s:{shared:boolean})=>s.shared).length;const duplicates=all.length-urls.length;
  notice(`${urls.length}件をキューに追加しました。${duplicates?` 重複${duplicates}件は除外しました。`:''}${shared?` ${shared}件は既存Sourceへの参照です。`:''}`);$<HTMLTextAreaElement>('urls').value='';updateDateControls();updateUrlStatus();await refresh();});};
$<HTMLFormElement>('cookie-form').onsubmit=event=>{event.preventDefault();void run((event.submitter as HTMLButtonElement),async()=>{const file=input('cookie-file').files?.[0];if(!file||file.size>262144)throw new Error('256 KiB以下の認証ファイルを選択してください。');await api('credentials',{name:input('cookie-name').value,content:await file.text()});input('cookie-file').value='';input('cookie-name').value='';notice('認証情報を新しい版として取り込みました。');await loadCredentials();});};
$<HTMLFormElement>('settings-form').onsubmit=event=>{event.preventDefault();void run(event.submitter as HTMLButtonElement,async()=>{settings=await api('settings',{...settings,total_slots:Number(input('total-slots').value),video_slots:Number(input('video-slots').value),gallery_slots:Number(input('gallery-slots').value),time_budget:Number(input('time-budget').value)*3600},'PATCH');notice('実行予算を保存しました。');});};
$<HTMLFormElement>('root-form').onsubmit=event=>{event.preventDefault();void run(event.submitter as HTMLButtonElement,async()=>{await api('output-roots',{path:input('root-path').value});input('root-path').value='';await loadSettings();notice('保存先を検証して登録しました。');});};
// 一括操作は対象のSourceを順に処理し、時間上限で止まったものは個別の再開に任せる。
async function controlAll(action:'pause'|'resume'){
  const targets=[...sourceMap.values()].filter(s=>action==='pause'?s.state==='queued'||s.state==='running':s.state==='paused'||s.state==='blocked');
  let done=0;for(const source of targets){if(action==='resume'&&source.reason==='time_budget')continue;await control(source,action,false);done++;}
  notice(`${done}件を${action==='pause'?'一時停止':'再開'}しました。${targets.length-done?` 実行時間上限の${targets.length-done}件は個別に再開してください。`:''}`);
}
$<HTMLButtonElement>('pause-all').onclick=()=>run($('pause-all'),()=>controlAll('pause'));
$<HTMLButtonElement>('resume-all').onclick=()=>run($('resume-all'),()=>controlAll('resume'));
$('refresh').onclick=()=>void refresh().catch(e=>notice(e.message,true));$('history-refresh').onclick=()=>void history().catch(e=>notice(e.message,true));$('more-history').onclick=()=>void history(true).catch(e=>notice(e.message,true));
$('close-detail').onclick=()=>$<HTMLDialogElement>('detail-dialog').close();
$<HTMLDialogElement>('detail-dialog').addEventListener('close',()=>{detailSource=null;clearTimeout(detailTimer);});
$<HTMLButtonElement>('backup').onclick=()=>run($('backup'),async()=>{await api('backups',{});notice('data/backupsにバックアップを保存しました。');});
$<HTMLButtonElement>('activate-toolset').onclick=()=>run($('activate-toolset'),async()=>{await api('toolset-updates',{toolset_id:select('toolset-choice').value});await loadSettings();notice('新規受付用のツールセットを切り替えました。');});
$<HTMLButtonElement>('update-toolset').onclick=()=>run($('update-toolset'),async()=>{const job=await api('toolset-updates',{});$('update-status').textContent='公式安定版を取得し、独立環境で検証しています…';await new Promise<void>((resolve,reject)=>{const timer=window.setInterval(async()=>{try{const result=await api('toolset-updates/'+job.id);if(result.state==='completed'){$('update-status').textContent='検証完了: '+result.toolset_id;clearInterval(timer);await loadSettings();resolve();}else if(result.state==='failed'){clearInterval(timer);reject(new Error('ツールセット更新に失敗しました。旧版を引き続き使用します。'));}}catch(error){clearInterval(timer);reject(error);}},3000);});});
void initialize().catch(error=>{$('connection').textContent='接続できません';$('connection').dataset.state='offline';notice(error.message,true);});
