import { useSyncExternalStore } from 'react'

export type TaskType = 'epic' | 'story' | 'task'
export interface Task {
  id: string; parentId: string; type: TaskType; title: string; note: string
  projectId: string; sprintId: string; status: string; assignees: string[]
  points: number; start: string; due: string; order: number
  statusChangedAt: string; createdAt: string; updatedAt: string
  checklist?: CheckItem[]; attachments?: Attachment[]
  history?: StatusEvent[]
}
/** 状態(列)の変更 1 回分。from が空なら作成時。サーバーだけが記録する */
export interface StatusEvent { at: string; from: string; to: string }
export type ReportUnit = 'week' | 'month' | 'quarter'
/** 活動報告のプロンプト(チーム共通)。unit は報告画面で期間の単位に合わせて自動で選ぶのに使う */
export interface ReportPrompt { id: string; name: string; unit: ReportUnit | ''; prompt: string }
export interface CheckItem { id: string; text: string; done: boolean; depth: number }
export interface Attachment { id: string; name: string; size: number; type: string; uploadedAt: string }
export interface Member { id: string; name: string; color: string; archived?: boolean; teamsId?: string }
export interface Project { id: string; name: string; color: string; archived?: boolean }
export interface Sprint { id: string; name: string; start: string; end: string; active: boolean }
export interface Column { id: string; name: string; wip: number; done: boolean; order: number }
export interface Data {
  labels?: Partial<Labels>
  version: number; members: Member[]; projects: Project[]; sprints: Sprint[]; columns: Column[]; tasks: Task[]
  reportPrompts?: ReportPrompt[]
}

// ---- tiny external store ----
function createStore<T>(initial: T) {
  let v = initial
  const ls = new Set<() => void>()
  return {
    get: () => v,
    set: (n: T) => { v = n; ls.forEach(l => l()) },
    sub: (l: () => void) => { ls.add(l); return () => { ls.delete(l) } },
  }
}

export const dataStore = createStore<Data | null>(null)
export const connStore = createStore(false)
export interface ToastAction { label: string; run: () => void }
export const toastStore = createStore<{ id: number; text: string; tone: 'info' | 'error'; actions: ToastAction[] } | null>(null)
export const flashStore = createStore<string>('') // 直近に動いたカード

export const useData = () => useSyncExternalStore(dataStore.sub, dataStore.get)
export const useConn = () => useSyncExternalStore(connStore.sub, connStore.get)
export const useToast = () => useSyncExternalStore(toastStore.sub, toastStore.get)
export const useFlash = () => useSyncExternalStore(flashStore.sub, flashStore.get)

let toastTimer = 0
export function toast(text: string, tone: 'info' | 'error' = 'info', action?: ToastAction | ToastAction[]) {
  const actions = action ? (Array.isArray(action) ? action : [action]) : []
  toastStore.set({ id: Date.now(), text, tone, actions })
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => toastStore.set(null), actions.length ? 6000 : 2800)
}
export const dismissToast = () => { clearTimeout(toastTimer); toastStore.set(null) }

let flashTimer = 0
export function flash(id: string) {
  flashStore.set(id)
  clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => flashStore.set(''), 1200)
}

// ---- server sync ----
let inflight: Promise<void> | null = null
let again = false
export async function refresh(): Promise<void> {
  if (inflight) { again = true; return inflight }
  inflight = (async () => {
    do {
      again = false
      const r = await fetch('/api/state', { cache: 'no-store' })
      if (r.ok) { const d: Data = await r.json(); applyLabels(d.labels); dataStore.set(d) }
    } while (again)
  })()
  try { await inflight } finally { inflight = null }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!r.ok) {
    let msg = `HTTP ${r.status}`
    try { msg = (await r.json()).error || msg } catch { /* noop */ }
    toast(msg, 'error')
    await refresh()
    throw new Error(msg)
  }
  const res = r.status === 204 ? null : await r.json()
  await refresh()
  return res as T
}

/** 画面だけ先に反映してからサーバーへ送る */
export function patchTask(id: string, patch: Partial<Task>) {
  const d = dataStore.get()
  if (d) dataStore.set({ ...d, tasks: d.tasks.map(t => (t.id === id ? { ...t, ...patch, ...(patch.status && patch.status !== t.status ? { statusChangedAt: new Date().toISOString() } : {}) } : t)) })
  return api<Task>('PATCH', `/api/tasks/${id}`, patch)
}

export function connectSSE() {
  const es = new EventSource('/api/events')
  es.onopen = () => { connStore.set(true); refresh() }
  es.onerror = () => connStore.set(false)
  es.addEventListener('changed', () => { refresh() })
  return () => es.close()
}

// ---- 個人設定(このブラウザだけ) ----
export interface Prefs {
  openExisting: 'side' | 'center'
  llmId: string
  me: string                              // 自分のメンバーID
  meAsked: boolean                        // 「あなたは誰？」を閉じた
  settingsOpen: Record<string, boolean>   // 設定画面のどの欄を開いているか
  sprintNudge: string                     // 締めのお知らせを「あとで」にしたスプリント+日付
  sheetW?: Record<string, number>         // パネルの幅(画面ごと)
  sheetH?: Record<string, number>         // パネルの高さ(中央表示のみ、画面ごと)
  reportUnit?: ReportUnit | 'custom'      // 活動報告: 期間の単位
  reportMember?: string                   // 活動報告: 対象('' = 全員、未設定なら自分)
  reportProject?: string                  // 活動報告: プロジェクト
  reportPrompt?: Record<string, string>   // 活動報告: 期間の単位ごとに最後に使ったテンプレート
}
const prefsDefault: Prefs = { openExisting: 'side', llmId: '', me: '', meAsked: false, settingsOpen: { personal: true }, sprintNudge: '' }
export const prefsStore = createStore<Prefs>((() => {
  try { return { ...prefsDefault, ...JSON.parse(localStorage.getItem('tb2.prefs') || '{}') } } catch { return prefsDefault }
})())
export const usePrefs = () => useSyncExternalStore(prefsStore.sub, prefsStore.get)
export function setPrefs(p: Partial<Prefs>) {
  const n = { ...prefsStore.get(), ...p }
  prefsStore.set(n)
  try { localStorage.setItem('tb2.prefs', JSON.stringify(n)) } catch { /* noop */ }
}

// ---- AI 接続先(チーム共通・サーバー保存。キーは返ってこない) ----
export interface LLMConn {
  id: string; name: string; type: 'openai' | 'azure' | 'anthropic'; baseUrl: string; model: string
  apiVersion?: string; jsonMode: boolean; timeoutSec: number; default: boolean; hasKey: boolean
}
export const llmStore = createStore<LLMConn[] | null>(null)
export const useLLMs = () => useSyncExternalStore(llmStore.sub, llmStore.get)
export async function refreshLLMs() {
  const r = await fetch('/api/llm', { cache: 'no-store' })
  if (r.ok) llmStore.set(await r.json())
}
/** 個人の既定 → チームの既定 → 先頭 の順で選ぶ */
export function pickLLM(list: LLMConn[], prefId: string) {
  return list.find(c => c.id === prefId) ?? list.find(c => c.default) ?? list[0]
}

export interface SubtaskSugg { title: string; type: 'story' | 'task'; points: number; work: string[]; acceptance: string[] }
export interface Suggestion { summary: string; work: string[]; acceptance: string[]; subtasks: SubtaskSugg[] }

// ---- 画面上の用語(チーム共通・サーバー保存)。空なら既定の表記 ----
export interface Labels { epic: string; story: string; task: string; sprint: string; points: string; wip: string; acceptance: string }
export const DEFAULT_LABELS: Labels = { epic: 'Epic', story: 'Story', task: 'Task', sprint: 'スプリント', points: 'pt', wip: 'WIP', acceptance: '完了条件' }
/** 現在の用語。描画のたびに読むこと(サーバーの値で上書きされる) */
export const L: Labels = { ...DEFAULT_LABELS }
export function applyLabels(l?: Partial<Labels>) {
  Object.assign(L, DEFAULT_LABELS)
  for (const [k, v] of Object.entries(l ?? {})) if (v && k in L) (L as unknown as Record<string, string>)[k] = v
}

// ---- Teams 通知(チーム共通・サーバー保存。Webhook URL は返ってこない) ----
export interface NotifyConf { baseUrl: string; hasDefault: boolean; projects: string[] }
export const notifyStore = createStore<NotifyConf | null>(null)
export const useNotify = () => useSyncExternalStore(notifyStore.sub, notifyStore.get)
export async function refreshNotify() {
  const r = await fetch('/api/notify', { cache: 'no-store' })
  if (r.ok) notifyStore.set(await r.json())
}
/** このプロジェクトのタスクを通知できるか(プロジェクトの投稿先 → チームの既定) */
export function canNotify(projectId: string) {
  const c = notifyStore.get()
  return !!c && (c.hasDefault || (!!projectId && c.projects.includes(projectId)))
}

/** 担当変更の通知ダイアログ。開くと送る前にコメントを添えられる */
export interface AssignChange { taskId: string; added: string[]; removed: string[] }
export const assignNotifyStore = createStore<AssignChange | null>(null)
export const useAssignNotify = () => useSyncExternalStore(assignNotifyStore.sub, assignNotifyStore.get)
export function diffAssignees(before: string[], after: string[]) {
  return { added: after.filter(a => !before.includes(a)), removed: before.filter(b => !after.includes(b)) }
}
/** 担当が増えていて投稿先があれば通知ダイアログを開く。開いたら true */
export function offerAssignNotify(t: { id: string; projectId: string }, before: string[], after: string[]) {
  const { added, removed } = diffAssignees(before, after)
  if (!added.length || !canNotify(t.projectId)) return false
  assignNotifyStore.set({ taskId: t.id, added, removed })
  return true
}
