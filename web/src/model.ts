import { useEffect, useMemo, useState } from 'react'
import { L, type Column, type Data, type Member, type Project, type Sprint, type Task } from './store'

export type Lane = 'none' | 'member' | 'project' | 'epic'
export type Level = 'story' | 'task'
export type View = 'board' | 'tree' | 'timeline'
export type Zoom = 'day' | 'week' | 'month'
export interface UIState {
  view: View; lane: Lane; level: Level; sprint: string; member: string; project: string
  mcol: string; collapsed: Record<string, boolean>; treeClosed: Record<string, boolean>
  oldDone: boolean       // 古い完了タスクも看板に出す
  treeShowDone: boolean  // ツリーで完了済みの枝も出す
  tlZoom: Zoom           // タイムラインの拡大率
  tlShowDone: boolean    // タイムラインで完了済みの契約も出す
  tlOpen: Record<string, boolean> // タイムラインで開いている Epic
}
const defaults: UIState = {
  view: 'board', lane: 'member', level: 'story', sprint: 'active', member: '', project: '',
  mcol: '', collapsed: {}, treeClosed: {}, oldDone: false, treeShowDone: false, tlZoom: 'week', tlShowDone: false, tlOpen: {},
}

export function useUIState() {
  const [ui, setUi] = useState<UIState>(() => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem('tb2.ui') || '{}') } } catch { return defaults }
  })
  useEffect(() => { try { localStorage.setItem('tb2.ui', JSON.stringify(ui)) } catch { /* noop */ } }, [ui])
  const patch = (p: Partial<UIState>) => setUi(u => ({ ...u, ...p }))
  return [ui, patch] as const
}

/**
 * ブラウザに記憶した表示条件のうち、もう存在しないもの(削除されたプロジェクト・メンバー・スプリント・列)を
 * 既定に戻す差分を返す。選択欄は存在しない値を先頭の「すべて」等で表示するため、直さないと見た目と絞り込みが食い違う。
 */
export function staleFilters(ui: UIState, d: Data): Partial<UIState> | null {
  const fix: Partial<UIState> = {}
  if (ui.project && !d.projects.some(p => p.id === ui.project)) fix.project = ''
  if (ui.member && ui.member !== '_none' && !d.members.some(m => m.id === ui.member)) fix.member = ''
  if (!['active', 'none', 'all'].includes(ui.sprint) && !d.sprints.some(s => s.id === ui.sprint)) fix.sprint = 'active'
  if (ui.mcol && !d.columns.some(c => c.id === ui.mcol)) fix.mcol = ''
  return Object.keys(fix).length ? fix : null
}

export function useMedia(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches)
  useEffect(() => {
    const mq = matchMedia(q); const h = () => setM(mq.matches)
    mq.addEventListener('change', h); return () => mq.removeEventListener('change', h)
  }, [q])
  return m
}

/** 看板に「最近の完了」として出す日数 */
export const RECENT_DONE_DAYS = 14

export class Index {
  task = new Map<string, Task>()
  kids = new Map<string, Task[]>()
  cols: Column[]
  col = new Map<string, Column>()
  done = new Set<string>()
  mem = new Map<string, Member>()
  prj = new Map<string, Project>()
  constructor(public d: Data) {
    for (const t of d.tasks) { t.assignees ??= []; this.task.set(t.id, t) }
    for (const t of d.tasks) {
      if (t.parentId && this.task.has(t.parentId)) {
        const l = this.kids.get(t.parentId) ?? []; l.push(t); this.kids.set(t.parentId, l)
      }
    }
    for (const l of this.kids.values()) l.sort((a, b) => a.order - b.order)
    this.cols = [...d.columns].sort((a, b) => a.order - b.order)
    for (const c of this.cols) { this.col.set(c.id, c); if (c.done) this.done.add(c.id) }
    for (const m of d.members) this.mem.set(m.id, m)
    for (const p of d.projects) this.prj.set(p.id, p)
  }
  children = (id: string) => this.kids.get(id) ?? []
  parent = (t: Task) => (t.parentId ? this.task.get(t.parentId) : undefined)
  ancestors(t: Task) {
    const a: Task[] = []; let p = this.parent(t)
    for (let i = 0; p && i < 50; i++) { a.unshift(p); p = this.parent(p) }
    return a
  }
  epicOf = (t: Task) => [...this.ancestors(t)].reverse().find(a => a.type === 'epic')
  isDone = (t: Task) => this.done.has(t.status)
  /** 自分も子孫もすべて完了 */
  allDone = (t: Task): boolean => this.isDone(t) && this.children(t.id).every(this.allDone)
  isOldDone = (t: Task) => this.isDone(t) && daysSince(t.statusChangedAt) > RECENT_DONE_DAYS
  descendants(id: string, out = new Set<string>()) {
    for (const k of this.children(id)) { out.add(k.id); this.descendants(k.id, out) }
    return out
  }
  nextStatus(t: Task) {
    const i = this.cols.findIndex(c => c.id === t.status)
    return this.cols[i + 1]
  }
  activeMembers = () => this.d.members.filter(m => !m.archived)
  activeProjects = () => this.d.projects.filter(p => !p.archived)
}

export const useIndex = (d: Data | null) => useMemo(() => (d ? new Index(d) : null), [d])

// ---- 検索 ----
/** 空白区切りの全語を含むか(タイトル・メモ・担当・プロジェクト・子孫のタイトル) */
export function makeMatcher(x: Index, q: string) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return null
  const cache = new Map<string, string>()
  const hay = (t: Task): string => {
    let h = cache.get(t.id)
    if (h === undefined) {
      h = [t.title, t.note, x.prj.get(t.projectId)?.name ?? '', ...t.assignees.map(a => x.mem.get(a)?.name ?? ''),
        ...x.children(t.id).map(hay)].join('\n').toLowerCase()
      cache.set(t.id, h)
    }
    return h
  }
  return (t: Task) => { const h = hay(t); return terms.every(w => h.includes(w)) }
}

// ---- スプリント ----
export const isSprintOver = (s: Sprint) => !s.active && !!s.end && s.end < today()
export function resolveSprint(ui: UIState, d: Data) {
  return ui.sprint === 'active' ? d.sprints.find(s => s.active)?.id ?? 'none' : ui.sprint
}
/** 現在のスプリントが終了日を過ぎているか */
export function overdueActiveSprint(d: Data) {
  const s = d.sprints.find(sp => sp.active)
  return s && s.end && s.end < today() ? s : undefined
}

export function passFilters(t: Task, ui: UIState, d: Data, match: ((t: Task) => boolean) | null) {
  const s = resolveSprint(ui, d)
  if (s !== 'all' && (s === 'none' ? !!t.sprintId : t.sprintId !== s)) return false
  if (ui.member === '_none' ? t.assignees.length > 0 : ui.member && !t.assignees.includes(ui.member)) return false
  if (ui.project && t.projectId !== ui.project) return false
  if (match && !match(t)) return false
  return true
}

export function boardCards(x: Index, ui: UIState, match: ((t: Task) => boolean) | null) {
  return x.d.tasks.filter(t => {
    if (t.type === 'epic') return false
    if (ui.level === 'story') { if (x.ancestors(t).some(a => a.type !== 'epic')) return false }
    else if (x.children(t.id).some(k => k.type !== 'epic')) return false
    return passFilters(t, ui, x.d, match)
  }).sort((a, b) => a.order - b.order)
}

export interface LaneDef { key: string; name: string; color: string; match: (t: Task) => boolean; archived?: boolean }
export function lanesFor(x: Index, ui: UIState, cards: Task[], me: string): LaneDef[] {
  const grey = '#9AA1A9'
  // アーカイブ済みはカードがあるときだけ出す
  const keep = <T extends { archived?: boolean }>(o: T, has: boolean) => !o.archived || has
  switch (ui.lane) {
    case 'member': {
      const ms = x.d.members.filter(m => keep(m, cards.some(t => t.assignees.includes(m.id))))
      ms.sort((a, b) => Number(b.id === me) - Number(a.id === me)) // 自分を先頭に
      return [
        ...ms.map(m => ({ key: m.id, name: m.name, color: m.color, archived: m.archived, match: (t: Task) => t.assignees.includes(m.id) })),
        { key: '_none', name: '担当なし', color: grey, match: (t: Task) => t.assignees.length === 0 },
      ]
    }
    case 'project':
      return [
        ...x.d.projects.filter(p => (!ui.project || p.id === ui.project) && keep(p, cards.some(t => t.projectId === p.id)))
          .map(p => ({ key: p.id, name: p.name, color: p.color, archived: p.archived, match: (t: Task) => t.projectId === p.id })),
        { key: '_none', name: 'プロジェクトなし', color: grey, match: (t: Task) => !t.projectId },
      ]
    case 'epic': {
      const used = new Set(cards.map(c => x.epicOf(c)?.id).filter(Boolean))
      return [
        ...x.d.tasks.filter(e => e.type === 'epic' && used.has(e.id)).sort((a, b) => a.order - b.order)
          .map(e => ({ key: e.id, name: e.title, color: x.prj.get(e.projectId)?.color ?? '#5B4BA8', match: (t: Task) => x.epicOf(t)?.id === e.id })),
        { key: '_none', name: `${L.epic}なし`, color: grey, match: (t: Task) => !x.epicOf(t) },
      ]
    }
    default:
      return [{ key: '_all', name: '', color: grey, match: () => true }]
  }
}

/** 新規タスクの既定値(看板の表示条件・レーン・列から決める) */
export function draftFor(x: Index, ui: UIState, extra: Partial<Task> & { lane?: string } = {}): Partial<Task> {
  const { lane, ...rest } = extra
  const s = resolveSprint(ui, x.d)
  const d: Partial<Task> = {
    assignees: ui.member && ui.member !== '_none' ? [ui.member] : [],
    projectId: ui.project,
    sprintId: s !== 'all' && s !== 'none' ? s : '',
  }
  if (lane && lane !== '_none' && lane !== '_all') {
    if (ui.lane === 'member') d.assignees = [lane]
    if (ui.lane === 'project') d.projectId = lane
    if (ui.lane === 'epic') {
      const e = x.task.get(lane)
      d.parentId = lane; d.type = 'story'
      if (e?.projectId && !d.projectId) d.projectId = e.projectId
    }
  }
  for (const [k, v] of Object.entries(rest)) if (v !== undefined) (d as Record<string, unknown>)[k] = v
  return d
}

// ---- dates ----
const pad = (n: number) => String(n).padStart(2, '0')
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
export const md = (s: string) => (s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : '')
export const daysSince = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)
/** 種別の表示名(設定の用語に従う) */
export const TYPE_LABEL = { get epic() { return L.epic }, get story() { return L.story }, get task() { return L.task } }
