import clsx from 'clsx'
import { CalendarCheck, ChartGantt, ChevronDown, Columns3, FileText, Filter, ListTree, Plus, Search, Settings, User, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AssignNotify } from './AssignNotify'
import { Board } from './Board'
import {
  draftFor, isSprintOver, makeMatcher, md, overdueActiveSprint, resolveSprint, staleFilters, today, useIndex, useMedia, useUIState,
  type Lane, type Level, type View, type Zoom,
} from './model'
import { ReportSheet } from './Report'
import { Settings as SettingsSheet } from './Settings'
import { api, connectSSE, dataStore, L, refresh, refreshNotify, setPrefs, toast, useConn, useData, usePrefs, type Sprint, type Task } from './store'
import { TaskPanel, type PanelTarget } from './TaskPanel'
import { Timeline } from './Timeline'
import { Tree } from './Tree'
import { Avatar, Check, Segmented, Select, Toaster } from './ui'

export default function App() {
  const data = useData()
  const x = useIndex(data)
  const conn = useConn()
  const prefs = usePrefs()
  const [savedUi, setUi] = useUIState()
  // 記憶した表示条件が古い(削除されたプロジェクトなど)ときは既定に戻して使う
  const fix = useMemo(() => (data ? staleFilters(savedUi, data) : null), [savedUi, data])
  const ui = useMemo(() => (fix ? { ...savedUi, ...fix } : savedUi), [savedUi, fix])
  useEffect(() => { if (fix) setUi(fix) }, [fix]) // eslint-disable-line react-hooks/exhaustive-deps
  const mobile = useMedia('(max-width: 760px)')
  const [panel, setPanel] = useState<PanelTarget>(null)
  const [settings, setSettings] = useState(false)
  const [report, setReport] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [q, setQ] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => { refresh(); refreshNotify(); return connectSSE() }, [])
  const open = useCallback((id: string) => setPanel({ id }), [])

  // チケットへのリンク(#task=<ID>。Teams の通知などから開く)
  const loaded = !!data
  useEffect(() => {
    if (!loaded) return
    const fromHash = () => {
      const id = new URLSearchParams(location.hash.slice(1)).get('task')
      if (!id) return
      history.replaceState(null, '', location.pathname + location.search) // 閉じたあとに再度開かないように
      if (dataStore.get()?.tasks.some(t => t.id === id)) setPanel({ id })
      else toast('リンク先のタスクが見つかりません(削除された可能性があります)', 'error')
    }
    fromHash()
    window.addEventListener('hashchange', fromHash)
    return () => window.removeEventListener('hashchange', fromHash)
  }, [loaded])
  const close = useCallback(() => setPanel(null), [])
  const match = useMemo(() => (x ? makeMatcher(x, q) : null), [x, q])

  const add = useCallback((d: Partial<Task>) => {
    if (!x) return
    setPanel({ draft: draftFor(x, ui, { status: mobile && ui.view === 'board' ? ui.mcol || undefined : undefined, ...d }) })
  }, [x, ui, mobile])

  // キーボード: / で検索、n で新規
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || panel || settings || report) return
      const el = e.target as HTMLElement
      if (el.closest('input, textarea, select, [contenteditable="true"]')) return
      if (e.key === '/') { e.preventDefault(); setFiltersOpen(true); setTimeout(() => searchRef.current?.focus(), 0) }
      else if (e.key === 'n') { e.preventDefault(); add({}) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [panel, settings, report, add])

  if (!x || !data) return <div className="loading">読み込み中…</div>

  const me = x.mem.get(prefs.me)
  const meValid = me && !me.archived ? me : undefined
  const sprintId = resolveSprint(ui, data)
  const sprint = data.sprints.find(s => s.id === sprintId)
  const daysLeft = sprint?.end ? Math.ceil((new Date(sprint.end).getTime() - new Date(today()).getTime()) / 86400000) : null
  const activeFilters = [ui.member, ui.project, q].filter(Boolean).length + (ui.sprint !== 'active' ? 1 : 0)
  const mineOn = !!meValid && ui.member === meValid.id

  // ---- お知らせ ----
  const askMe = ui.view === 'board' && !meValid && !prefs.meAsked && x.activeMembers().length > 0
  const overdue = overdueActiveSprint(data)
  const nudgeKey = overdue ? `${overdue.id}:${today()}` : ''
  const showNudge = ui.view === 'board' && overdue && prefs.sprintNudge !== nudgeKey
  const openCount = overdue ? data.tasks.filter(t => t.sprintId === overdue.id && t.type !== 'epic' && !x.isDone(t)).length : 0
  const closeSprint = async (s: Sprint) => {
    const r = await api<{ next: Sprint; moved: number }>('POST', `/api/sprints/${s.id}/close`)
    toast(`${s.name}を締めました。${r.moved}件を${r.next.name}に移しました`)
  }

  // ---- スプリント選択肢: 現在 / これから / 終了済み(新しい順に6件) ----
  const upcoming = data.sprints.filter(s => !s.active && !isSprintOver(s)).sort((a, b) => a.start.localeCompare(b.start))
  const over = data.sprints.filter(isSprintOver).sort((a, b) => b.end.localeCompare(a.end))
  const overShown = over.filter((s, i) => i < 6 || s.id === ui.sprint)
  const activeSprint = data.sprints.find(s => s.active)

  const memberOpts: [string, string][] = [['', '全員'],
    ...data.members.filter(m => !m.archived || m.id === ui.member).map(m => [m.id, m.name] as [string, string]), ['_none', '担当なし']]
  const projectOpts: [string, string][] = [['', 'すべて'],
    ...data.projects.filter(p => !p.archived || p.id === ui.project).map(p => [p.id, p.name] as [string, string])]

  return (
    <div className="app">
      <header className="appbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden><i /><i /><i /></span>
          <span>タスク看板</span>
        </div>
        <Segmented<View> value={ui.view} onChange={v => setUi({ view: v })} label="表示"
          options={[
            { value: 'board', label: <><Columns3 size={15} /><span>看板</span></> },
            { value: 'tree', label: <><ListTree size={15} /><span>ツリー</span></> },
            { value: 'timeline', label: <><ChartGantt size={15} /><span>タイムライン</span></> },
          ]} />
        {!mobile && ui.view === 'board' && sprint && (
          <span className="sprint-info">
            {sprint.name}{sprint.start && `　${md(sprint.start)}–${md(sprint.end)}`}
            {daysLeft !== null && <b className={clsx(daysLeft <= 2 && 'is-soon')}>{daysLeft >= 0 ? `残り${daysLeft}日` : '終了'}</b>}
          </span>
        )}
        <span className="grow" />
        <span className={clsx('conn', conn && 'is-on')} title={conn ? 'リアルタイム同期中' : '再接続中…'} />
        {meValid && ui.view === 'board' && (mobile
          ? <button className={clsx('icon-btn icon-btn-lg', mineOn && 'is-on')} onClick={() => setUi({ member: mineOn ? '' : meValid.id })} aria-label="自分のタスク" aria-pressed={mineOn}>
            <User size={18} />
          </button>
          : <button className={clsx('btn btn-sm mine', mineOn && 'is-on')} onClick={() => setUi({ member: mineOn ? '' : meValid.id })} aria-pressed={mineOn}>
            <User size={14} />自分のタスク
          </button>)}
        {mobile && (
          <button className={clsx('icon-btn icon-btn-lg', filtersOpen && 'is-on')} onClick={() => setFiltersOpen(o => !o)} aria-label="表示条件">
            <Filter size={18} />{activeFilters > 0 && <span className="dot-badge">{activeFilters}</span>}
          </button>
        )}
        {mobile
          ? <button className="icon-btn icon-btn-lg" onClick={() => setReport(true)} aria-label="活動報告"><FileText size={18} /></button>
          : <button className="btn btn-sm btn-quiet" onClick={() => setReport(true)} title="期間を指定して活動報告を作成"><FileText size={14} />活動報告</button>}
        <button className="btn btn-primary" onClick={() => add({})} title="新しいタスク(N)"><Plus size={16} />{!mobile && 'タスク'}</button>
        <button className="icon-btn icon-btn-lg" onClick={() => setSettings(true)} aria-label="設定"><Settings size={18} /></button>
      </header>

      {(!mobile || filtersOpen) && (
        <div className="toolbar">
          <label className="search">
            <Search size={15} aria-hidden />
            <input ref={searchRef} value={q} onChange={e => setQ(e.target.value)} placeholder="検索" aria-label="検索"
              onKeyDown={e => { if (e.key === 'Escape') { setQ(''); (e.target as HTMLInputElement).blur() } }} />
            {q ? <button className="icon-btn" onClick={() => setQ('')} aria-label="検索をクリア"><X size={14} /></button> : !mobile && <kbd>/</kbd>}
          </label>
          {ui.view === 'board' && (
            <>
              <span className="tool-sep" />
              <div className="tool">
                <span className="tool-label">レーン</span>
                <Segmented<Lane> size="sm" value={ui.lane} onChange={v => setUi({ lane: v })} label="レーン"
                  options={[{ value: 'member', label: '人' }, { value: 'project', label: 'プロジェクト' }, { value: 'epic', label: L.epic }, { value: 'none', label: 'なし' }]} />
              </div>
              <div className="tool">
                <span className="tool-label">粒度</span>
                <Segmented<Level> size="sm" value={ui.level} onChange={v => setUi({ level: v })} label="粒度"
                  options={[{ value: 'story', label: L.story, title: `${L.epic}直下の単位で表示` }, { value: 'task', label: L.task, title: '末端のタスクだけ表示' }]} />
              </div>
              <span className="tool-sep" />
              <label className="select">
                <span className="select-label">{L.sprint}</span>
                <span className="select-box">
                  <select value={ui.sprint} onChange={e => setUi({ sprint: e.target.value })}>
                    <option value="active">現在{activeSprint ? `(${activeSprint.name})` : ''}</option>
                    {upcoming.length > 0 && <optgroup label="これから">{upcoming.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
                    {overShown.length > 0 && <optgroup label="終了済み">{overShown.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
                    <option value="none">{L.sprint}未割当</option>
                    <option value="all">すべて</option>
                  </select>
                  <ChevronDown size={14} aria-hidden />
                </span>
              </label>
              <Select value={ui.member} onChange={v => setUi({ member: v })} label="担当" options={memberOpts} />
            </>
          )}
          <Select value={ui.project} onChange={v => setUi({ project: v })} label="プロジェクト" options={projectOpts} />
          {ui.view === 'tree' && <Check checked={ui.treeShowDone} onChange={v => setUi({ treeShowDone: v })}>完了済みも表示</Check>}
          {ui.view === 'timeline' && (
            <>
              <Segmented<Zoom> size="sm" value={ui.tlZoom} onChange={v => setUi({ tlZoom: v })} label="表示の細かさ"
                options={[{ value: 'day', label: '日' }, { value: 'week', label: '週' }, { value: 'month', label: '月' }]} />
              <Check checked={ui.tlShowDone} onChange={v => setUi({ tlShowDone: v })}>完了済みも表示</Check>
              {!mobile && <span className="tool-hint">棒をドラッグで期間を移動、端をドラッグで開始日・期限を変更</span>}
            </>
          )}
          {mobile && ui.view === 'board' && sprint && (
            <span className="sprint-info">
              {sprint.name}{sprint.start && `　${md(sprint.start)}–${md(sprint.end)}`}
              {daysLeft !== null && <b className={clsx(daysLeft <= 2 && 'is-soon')}>{daysLeft >= 0 ? `残り${daysLeft}日` : '終了'}</b>}
            </span>
          )}
        </div>
      )}

      {(askMe || showNudge) && (
        <div className="notices">
          {askMe && (
            <div className="notice">
              <User size={16} className="notice-ic" />
              <span className="notice-text">あなたはどなたですか? 選んでおくと「自分のタスク」ですぐ絞り込めます。</span>
              <div className="notice-actions">
                {x.activeMembers().map(m => (
                  <button key={m.id} className="person" onClick={() => setPrefs({ me: m.id, meAsked: true })}><Avatar m={m} size={20} />{m.name}</button>
                ))}
                <button className="icon-btn" onClick={() => setPrefs({ meAsked: true })} aria-label="閉じる" title="あとで(設定からも選べます)"><X size={15} /></button>
              </div>
            </div>
          )}
          {showNudge && overdue && (
            <div className="notice notice-sprint">
              <CalendarCheck size={16} className="notice-ic" />
              <span className="notice-text">
                {overdue.name}は{md(overdue.end)}に終了しました。
                {openCount > 0 ? `未完了の${openCount}件を次の${L.sprint}へ移して締めますか?` : `締めて次の${L.sprint}を始めますか?`}
              </span>
              <div className="notice-actions">
                <button className="btn btn-sm btn-primary" onClick={() => closeSprint(overdue)}>締める</button>
                <button className="btn btn-sm btn-quiet" onClick={() => setPrefs({ sprintNudge: nudgeKey })}>今日はあとで</button>
              </div>
            </div>
          )}
        </div>
      )}

      <main className={clsx('main', ui.view === 'tree' && 'main-tree', ui.view === 'timeline' && 'main-tl')}>
        {ui.view === 'board'
          ? <Board x={x} ui={ui} setUi={setUi} mobile={mobile} me={meValid?.id ?? ''} match={match} onOpen={open} onAdd={add} />
          : ui.view === 'tree'
            ? <Tree x={x} ui={ui} setUi={setUi} match={match} onOpen={open} onAdd={add} />
            : <Timeline x={x} ui={ui} setUi={setUi} match={match} onOpen={open} />}
      </main>

      <TaskPanel target={panel} x={x} onClose={close} onOpen={open} onOpenSettings={() => setSettings(true)}
        variant={panel && 'draft' in panel ? 'center' : prefs.openExisting} />
      <SettingsSheet open={settings} onClose={() => setSettings(false)} x={x} />
      <ReportSheet open={report} onClose={() => setReport(false)} x={x} onOpenSettings={sec => { setPrefs({ settingsOpen: { ...prefs.settingsOpen, [sec]: true } }); setReport(false); setSettings(true) }} />
      <AssignNotify x={x} />
      <Toaster />
    </div>
  )
}
