import clsx from 'clsx'
import { ChevronRight, Flag, Layers, ListChecks } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isSprintOver, today, type Index, type UIState } from './model'
import { flash, L, patchTask, toast, type Task } from './store'

// ---- 日付は「1970-01-01 からの日数」で扱う(タイムゾーンの影響を受けないように) ----
const dayNum = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const [y, m, d] = s.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 86400000
}
const fmt = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10)
const mdOf = (n: number) => { const d = new Date(n * 86400000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}` }
const dow = (n: number) => new Date(n * 86400000).getUTCDay()

const DAY_W = { day: 30, week: 13, month: 4 } as const
const typeIcon = { epic: Flag, story: Layers, task: ListChecks }

interface Range { s: number; e: number; derived: boolean }
type Row =
  | { kind: 'group'; key: string; name: string; color: string }
  | { kind: 'task'; key: string; t: Task; depth: number; color: string }

export function Timeline({ x, ui, setUi, match, onOpen }: {
  x: Index; ui: UIState; setUi: (p: Partial<UIState>) => void; match: ((t: Task) => boolean) | null; onOpen: (id: string) => void
}) {
  const w = DAY_W[ui.tlZoom]
  const now = dayNum(today())!
  const scroller = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<{ id: string; s: number; e: number } | null>(null)

  /** 自分の開始日・期限。足りない分は子孫の日付から推定 */
  const rangeOf = (t: Task): Range | null => {
    let s = dayNum(t.start), e = dayNum(t.due)
    if (s !== null && e !== null) return { s: Math.min(s, e), e: Math.max(s, e), derived: false }
    let ds: number | null = null, de: number | null = null
    for (const id of x.descendants(t.id)) {
      const k = x.task.get(id)!; const a = dayNum(k.start) ?? dayNum(k.due), b = dayNum(k.due) ?? dayNum(k.start)
      if (a !== null) ds = ds === null ? a : Math.min(ds, a)
      if (b !== null) de = de === null ? b : Math.max(de, b)
    }
    s ??= ds; e ??= de
    if (s === null && e === null) return null
    s ??= e; e ??= s
    return { s: Math.min(s!, e!), e: Math.max(s!, e!), derived: true }
  }

  // ---- 行: プロジェクト(顧客) > Epic(契約) > 直下の子(要件) ----
  const rows: Row[] = []
  const groups = [
    ...x.d.projects.filter(p => (!ui.project || p.id === ui.project) && (!p.archived || p.id === ui.project)),
    ...(ui.project ? [] : [{ id: '', name: 'プロジェクトなし', color: '#9AA1A9' }]),
  ]
  for (const g of groups) {
    const epics = x.d.tasks.filter(t => t.type === 'epic' && (t.projectId || '') === g.id && !(t.parentId && x.task.get(t.parentId)?.type === 'epic'))
      .filter(t => (ui.tlShowDone || !x.allDone(t)) && (!match || match(t)))
      .sort((a, b) => (rangeOf(a)?.s ?? 1e9) - (rangeOf(b)?.s ?? 1e9) || a.order - b.order)
    if (!epics.length) continue
    rows.push({ kind: 'group', key: 'g' + g.id, name: g.name, color: g.color })
    for (const e of epics) {
      rows.push({ kind: 'task', key: e.id, t: e, depth: 0, color: g.color })
      if (ui.tlOpen[e.id]) {
        for (const k of x.children(e.id).filter(k => ui.tlShowDone || !x.allDone(k))) {
          rows.push({ kind: 'task', key: k.id, t: k, depth: 1, color: g.color })
        }
      }
    }
  }

  // ---- 表示範囲 ----
  let lo = now - 14, hi = now + 60
  for (const r of rows) if (r.kind === 'task') { const g = rangeOf(r.t); if (g) { lo = Math.min(lo, g.s); hi = Math.max(hi, g.e) } }
  for (const sp of x.d.sprints) { const a = dayNum(sp.start), b = dayNum(sp.end); if (a !== null && b !== null && b >= lo - 30 && a <= hi + 30) { lo = Math.min(lo, a); hi = Math.max(hi, b) } }
  lo -= 7; hi += 14
  if (hi - lo > 1100) { lo = Math.max(lo, now - 365); hi = Math.min(hi, now + 730) }
  // 週の頭(月曜)にそろえる
  lo -= (dow(lo) + 6) % 7
  const days = hi - lo + 1
  const X = (n: number) => (n - lo) * w

  // 今日の位置へスクロール
  useLayoutEffect(() => {
    const el = scroller.current; if (!el) return
    el.scrollLeft = Math.max(0, X(now) - el.clientWidth * 0.3)
  }, [ui.tlZoom]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- ヘッダー: 月 / スプリント / 目盛り ----
  const months: { s: number; e: number; label: string }[] = []
  for (let n = lo; n <= hi;) {
    const d = new Date(n * 86400000); const y = d.getUTCFullYear(), m = d.getUTCMonth()
    const end = Math.min(hi, Date.UTC(y, m + 1, 1) / 86400000 - 1)
    months.push({ s: n, e: end, label: ui.tlZoom === 'month' ? `${y % 100}/${m + 1}` : `${y}年${m + 1}月` })
    n = end + 1
  }
  const ticks: number[] = []
  if (ui.tlZoom === 'day') for (let n = lo; n <= hi; n++) ticks.push(n)
  else if (ui.tlZoom === 'week') for (let n = lo; n <= hi; n += 7) ticks.push(n)
  const sprints = x.d.sprints.map(sp => ({ sp, a: dayNum(sp.start), b: dayNum(sp.end) }))
    .filter(v => v.a !== null && v.b !== null && v.b! >= lo && v.a! <= hi) as { sp: typeof x.d.sprints[0]; a: number; b: number }[]

  // ---- ドラッグ(移動・伸縮)。動かさずに離したら詳細を開く ----
  const drag = useRef<{ t: Task; mode: 'move' | 'l' | 'r'; x0: number; r: Range; moved: boolean } | null>(null)
  const onDown = (t: Task, r: Range, mode: 'move' | 'l' | 'r') => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.stopPropagation(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { t, mode, x0: e.clientX, r, moved: false }
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return
    const dd = Math.round((e.clientX - d.x0) / w)
    if (Math.abs(e.clientX - d.x0) > 3) d.moved = true
    let s = d.r.s, en = d.r.e
    if (d.mode === 'move') { s += dd; en += dd }
    if (d.mode === 'l') s = Math.min(s + dd, en)
    if (d.mode === 'r') en = Math.max(en + dd, s)
    setPreview(p => (p && p.id === d.t.id && p.s === s && p.e === en ? p : { id: d.t.id, s, e: en }))
  }
  const onUp = () => {
    const d = drag.current; drag.current = null
    const p = preview; setPreview(null)
    if (!d) return
    if (!d.moved) { onOpen(d.t.id); return }
    if (!p || (p.s === d.r.s && p.e === d.r.e && !d.r.derived)) return
    const prev = { start: d.t.start, due: d.t.due }
    flash(d.t.id)
    patchTask(d.t.id, { start: fmt(p.s), due: fmt(p.e) })
      .then(() => toast(`「${d.t.title}」を ${mdOf(p.s)}〜${mdOf(p.e)} にしました`, 'info', {
        label: '元に戻す', run: () => { flash(d.t.id); patchTask(d.t.id, prev).catch(() => {}) },
      }))
      .catch(() => {})
  }
  // 期間未設定の行: クリックした日から期間を作る
  const createAt = (t: Task) => (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const s = lo + Math.floor((e.clientX - rect.left) / w)
    const len = t.type === 'epic' ? 29 : 13
    flash(t.id)
    patchTask(t.id, { start: fmt(s), due: fmt(s + len) })
      .then(() => toast(`「${t.title}」の期間を ${mdOf(s)}〜${mdOf(s + len)} にしました。棒の端をドラッグして調整できます`, 'info', {
        label: '元に戻す', run: () => { patchTask(t.id, { start: '', due: '' }).catch(() => {}) },
      }))
      .catch(() => {})
  }

  useEffect(() => { const up = () => { if (drag.current) onUp() }; window.addEventListener('pointercancel', up); return () => window.removeEventListener('pointercancel', up) })

  if (!rows.length) {
    return (
      <div className="empty">
        <p>{match ? '検索に一致する' : '表示できる'}{L.epic}がありません。</p>
        <p className="muted">{L.epic}に開始日と期限を入れると、ここに期間が横棒で並びます。</p>
      </div>
    )
  }

  const progress = (t: Task) => {
    const ids = [...x.descendants(t.id)].map(id => x.task.get(id)!).filter(k => !x.children(k.id).length)
    if (!ids.length) return x.isDone(t) ? 1 : 0
    return ids.filter(x.isDone).length / ids.length
  }

  return (
    <div className={clsx('tl', `tl-${ui.tlZoom}`)}>
      <div className="tl-scroll" ref={scroller} onPointerMove={onMove} onPointerUp={onUp}>
        <div className="tl-inner" style={{ width: `calc(var(--tl-label) + ${days * w}px)` }}>
          {/* ヘッダー */}
          <div className="tl-head">
            <div className="tl-corner">{L.epic} / {L.story}</div>
            <div className="tl-scale" style={{ width: days * w }}>
              <div className="tl-months">
                {months.map(m => <span key={m.s} style={{ left: X(m.s), width: (m.e - m.s + 1) * w }}>{m.label}</span>)}
              </div>
              <div className="tl-sprints">
                {sprints.map(({ sp, a, b }) => (
                  <span key={sp.id} className={clsx(sp.active && 'is-active', isSprintOver(sp) && 'is-over')}
                    style={{ left: X(a), width: (b - a + 1) * w }} title={`${sp.name} ${mdOf(a)}〜${mdOf(b)}`}>{sp.name}</span>
                ))}
              </div>
              {ticks.length > 0 && (
                <div className="tl-ticks">
                  {ticks.map(n => (
                    <span key={n} className={clsx(ui.tlZoom === 'day' && (dow(n) === 0 || dow(n) === 6) && 'is-weekend')} style={{ left: X(n), width: ui.tlZoom === 'day' ? w : 7 * w }}>
                      {ui.tlZoom === 'day' ? new Date(n * 86400000).getUTCDate() : mdOf(n)}
                    </span>
                  ))}
                </div>
              )}
              <span className="tl-today-label" style={{ left: X(now) + w / 2 }}>今日</span>
            </div>
          </div>

          {/* 本体 */}
          <div className="tl-body">
            <div className="tl-bg" style={{ width: days * w }}>
              {sprints.map(({ sp, a, b }, i) => (
                <span key={sp.id} className={clsx('tl-band', i % 2 && 'is-alt', sp.active && 'is-active')} style={{ left: X(a), width: (b - a + 1) * w }} />
              ))}
              {ui.tlZoom === 'day' && ticks.filter(n => dow(n) === 0 || dow(n) === 6).map(n => <span key={n} className="tl-weekend" style={{ left: X(n), width: w }} />)}
              {months.map(m => <span key={m.s} className="tl-mline" style={{ left: X(m.s) }} />)}
              <span className="tl-today" style={{ left: X(now) + w / 2 }} />
            </div>
            {rows.map(r => {
              if (r.kind === 'group') {
                return (
                  <div key={r.key} className="tl-row tl-group">
                    <div className="tl-label"><span className="lane-dot" style={{ background: r.color }} />{r.name}</div>
                    <div className="tl-track" />
                  </div>
                )
              }
              const t = r.t
              const base = rangeOf(t)
              const rg = preview?.id === t.id ? { ...base!, s: preview.s, e: preview.e } : base
              const Icon = typeIcon[t.type]
              const kids = x.children(t.id).length
              const open = !!ui.tlOpen[t.id]
              const late = !!rg && rg.e < now && !x.isDone(t)
              const pr = progress(t)
              const width = rg ? (rg.e - rg.s + 1) * w : 0
              return (
                <div key={r.key} className={clsx('tl-row', `tl-d${r.depth}`, x.isDone(t) && 'is-done')}>
                  <div className="tl-label">
                    {r.depth === 0 && kids > 0
                      ? <button className="icon-btn" onClick={() => setUi({ tlOpen: { ...ui.tlOpen, [t.id]: !open } })} aria-expanded={open} aria-label={open ? '閉じる' : '開く'}>
                        <ChevronRight size={14} className={clsx('lane-chev', open && 'is-open')} />
                      </button>
                      : <span className="tl-indent" />}
                    <button className="tl-name" onClick={() => onOpen(t.id)} title={t.title}>
                      <Icon size={13} className={`type-ic type-${t.type}`} /><span>{t.title}</span>
                    </button>
                  </div>
                  <div className={clsx('tl-track', !rg && 'is-empty')} onClick={!rg ? createAt(t) : undefined}
                    title={!rg ? 'クリックした日から期間を作成' : undefined}>
                    {rg ? (
                      <div className={clsx('tl-bar', rg.derived && 'is-derived', late && 'is-late', preview?.id === t.id && 'is-dragging')}
                        style={{ left: X(rg.s), width, '--c': r.color } as React.CSSProperties}
                        title={`${t.title}\n${mdOf(rg.s)}〜${mdOf(rg.e)}(${rg.e - rg.s + 1}日)${rg.derived ? '\n※子タスクの日付から推定。ドラッグすると確定します' : ''}`}
                        onPointerDown={onDown(t, rg, 'move')}>
                        <i className="tl-fill" style={{ width: `${pr * 100}%` }} />
                        <span className="tl-h tl-hl" onPointerDown={onDown(t, rg, 'l')} />
                        <span className="tl-h tl-hr" onPointerDown={onDown(t, rg, 'r')} />
                        {width > 90 && <span className="tl-bar-text">{t.title}</span>}
                        {preview?.id === t.id && <span className="tl-tip">{mdOf(rg.s)}〜{mdOf(rg.e)}</span>}
                      </div>
                    ) : <span className="tl-unset">期間未設定(クリックした日から作成)</span>}
                    {rg && width <= 90 && <span className="tl-after" style={{ left: X(rg.e) + w + 6 }}>{t.title}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
