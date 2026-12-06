import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, pointerWithin, rectIntersection,
  useDraggable, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core'
import clsx from 'clsx'
import { CalendarClock, ChevronRight, Hourglass, Layers, ListChecks, Paperclip, Plus, SquareCheck } from 'lucide-react'
import { checklistProgress } from './Checklist'
import { memo, useState, type ReactNode } from 'react'
import { boardCards, daysSince, draftFor, lanesFor, md, today, RECENT_DONE_DAYS, type Index, type UIState } from './model'
import { api, canNotify, diffAssignees, flash, L, offerAssignNotify, patchTask, toast, useFlash, type Column, type Task } from './store'
import { AvatarStack, WipMeter } from './ui'

const collision: CollisionDetection = args => {
  const p = pointerWithin(args)
  const card = p.find(c => String(c.id).startsWith('card:'))
  if (card) return [card]
  return p.length ? p : rectIntersection(args)
}

/** 変更前の値を覚えておき、トーストの「元に戻す」で戻す */
function patchWithUndo(t: Task, p: Partial<Task>, msg: string) {
  const prev = Object.fromEntries(Object.keys(p).map(k => [k, t[k as keyof Task]])) as Partial<Task>
  const undo = { label: '元に戻す', run: () => { flash(t.id); patchTask(t.id, prev).catch(() => {}) } }
  // 担当が増えた(人レーンへのドラッグ)ときは Teams への通知もトーストから選べる
  const after = p.assignees ?? t.assignees, prj = p.projectId ?? t.projectId
  const added = diffAssignees(t.assignees, after).added
  const notify = { label: 'Teams に通知', run: () => { offerAssignNotify({ id: t.id, projectId: prj }, t.assignees, after) } }
  patchTask(t.id, p)
    .then(() => toast(msg, 'info', added.length && canNotify(prj) ? [notify, undo] : undo))
    .catch(() => {})
}

export function Board({ x, ui, setUi, mobile, me, match, onOpen, onAdd }: {
  x: Index; ui: UIState; setUi: (p: Partial<UIState>) => void; mobile: boolean; me: string
  match: ((t: Task) => boolean) | null
  onOpen: (id: string) => void; onAdd: (d: Partial<Task>) => void
}) {
  const all = boardCards(x, ui, match)
  // 完了列は直近の分だけ(長く使っても Done が埋まらないように)
  const oldDone = all.filter(x.isOldDone)
  const cards = ui.oldDone ? all : all.filter(t => !x.isOldDone(t))
  const lanes = lanesFor(x, ui, cards, me)
  const mcol = x.col.has(ui.mcol) ? ui.mcol : (x.col.has('doing') ? 'doing' : x.cols[0]?.id)
  const cols = mobile ? x.cols.filter(c => c.id === mcol) : x.cols
  const count = (c: Column) => cards.filter(t => t.status === c.id).length
  const oldDoneToggle = oldDone.length > 0 && (
    <button className="old-done" onClick={() => setUi({ oldDone: !ui.oldDone })}
      title={`${RECENT_DONE_DAYS}日より前に完了したタスク`}>
      {ui.oldDone ? '直近の完了だけにする' : `以前の完了 ${oldDone.length}件を表示`}
    </button>
  )

  const [active, setActive] = useState<{ id: string; lane: string } | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 280, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  )

  const onDragStart = (e: DragStartEvent) => setActive(e.active.data.current as { id: string; lane: string })
  const onDragEnd = (e: DragEndEvent) => {
    setActive(null)
    const from = e.active.data.current as { id: string; lane: string } | undefined
    const over = e.over?.data.current as { col?: string; lane: string; beforeId?: string } | undefined
    if (!from || !over) return
    const t = x.task.get(from.id); if (!t) return
    if (over.beforeId === t.id) return
    const to = { ...over, col: over.col ?? t.status } // チップに落としたときは列はそのまま
    const p: Partial<Task> = {}
    if (t.status !== to.col) p.status = to.col
    const lane = lanes.find(l => l.key === to.lane)
    const sibs = cards.filter(c => c.id !== t.id && c.status === to.col && (lane ? lane.match(c) : true))
    if (to.beforeId) {
      const i = sibs.findIndex(s => s.id === to.beforeId)
      if (i >= 0) p.order = i > 0 ? (sibs[i - 1].order + sibs[i].order) / 2 : sibs[i].order - 1
    } else if (sibs.length && sibs[sibs.length - 1].order >= t.order) {
      p.order = sibs[sibs.length - 1].order + 1
    }
    const what: string[] = []
    if (p.status) what.push(x.col.get(p.status)?.name ?? '')
    if (to.lane !== from.lane) {
      if (ui.lane === 'member') {
        p.assignees = to.lane === '_none' ? [] : [...t.assignees.filter(a => a !== from.lane && a !== to.lane), to.lane]
        what.push(to.lane === '_none' ? '担当なし' : `担当 ${x.mem.get(to.lane)?.name}`)
      } else if (ui.lane === 'project') {
        p.projectId = to.lane === '_none' ? '' : to.lane
        what.push(x.prj.get(to.lane)?.name ?? 'プロジェクトなし')
      } else if (ui.lane === 'epic') {
        const par = x.parent(t)
        if (!par || par.type === 'epic') { p.parentId = to.lane === '_none' ? '' : to.lane; what.push(x.task.get(to.lane)?.title ?? `${L.epic}なし`) }
        else toast(`${L.story}配下のタスクは${L.epic}を直接変えられません。詳細の「親」から変更してください`)
      }
    }
    if (!Object.keys(p).length) return
    if (p.status || p.assignees || p.projectId !== undefined) flash(t.id)
    patchWithUndo(t, p, what.length ? `「${t.title}」→ ${what.join('・')}` : `「${t.title}」を並べ替えました`)
  }

  const advance = (t: Task) => {
    const n = x.nextStatus(t); if (!n) return
    flash(t.id)
    patchWithUndo(t, { status: n.id }, `「${t.title}」→ ${n.name}`)
  }

  // 表示中の列にカードがないレーンは最下段にまとめる。絞り込み・検索中は出さない
  const filtering = !!(ui.member || match || (ui.lane !== 'project' && ui.project))
  // 自分のレーン(と担当で絞っている人のレーン)は空でも残す: その場追加できるように
  const keepLane = (k: string) => ui.lane === 'member' && (k === me || k === ui.member)
  const emptyLanes = ui.lane === 'none' ? [] : lanes.filter(l => !keepLane(l.key) && !cards.some(t => l.match(t) && cols.some(c => c.id === t.status)))
  const emptyKeys = new Set(emptyLanes.map(l => l.key))
  if (filtering || ui.lane === 'epic') emptyLanes.length = 0

  const quickAdd = async (title: string, col: string, lane: string) => {
    const body = { title, type: 'task', status: col, ...draftFor(x, ui, { lane }) }
    const t = await api<Task>('POST', '/api/tasks', body)
    flash(t.id)
  }

  const activeTask = active ? x.task.get(active.id) : undefined

  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
      {mobile && (
        <nav className="coltabs" aria-label="列">
          {x.cols.map(c => {
            const n = count(c); const over = c.wip > 0 && n > c.wip
            return (
              <button key={c.id} className={clsx('coltab', c.id === mcol && 'is-on', over && 'is-over')} onClick={() => setUi({ mcol: c.id })}>
                {c.name}<span className="coltab-n">{n}{c.wip ? `/${c.wip}` : ''}</span>
              </button>
            )
          })}
        </nav>
      )}
      {mobile && x.col.get(mcol)?.done && oldDoneToggle && <div className="old-done-bar">{oldDoneToggle}</div>}
      <div className="board-scroll">
        <div className={clsx('board', mobile && 'board-mobile')} style={mobile ? { gridTemplateColumns: '1fr' } : { gridTemplateColumns: `repeat(${cols.length}, minmax(248px, 1fr))`, minWidth: cols.length * 248 + (cols.length - 1) * 12 }}>
          {!mobile && cols.map(c => (
            <div key={c.id} className={clsx('colhead', c.wip > 0 && count(c) > c.wip && 'is-over')}>
              <span className="colhead-name">{c.name}</span>
              <WipMeter n={count(c)} wip={c.wip} />
              {c.done && oldDoneToggle}
              <button className="icon-btn colhead-add" title={`${c.name} に追加`} onClick={() => onAdd({ status: c.id })}><Plus size={16} /></button>
            </div>
          ))}
          {lanes.filter(l => !emptyKeys.has(l.key)).map(l => {
            const lc = cards.filter(l.match)
            const vis = lc.filter(t => cols.some(c => c.id === t.status))
            const key = `${ui.lane}:${l.key}`
            const collapsed = ui.lane !== 'none' && !!ui.collapsed[key]
            const pts = vis.reduce((s, t) => s + (t.points || 0), 0)
            if (l.key === '_none' && !lc.length && ui.lane !== 'member') return null
            const empty = false
            return (
              <LaneBlock key={l.key} show={ui.lane !== 'none'} collapsed={collapsed} empty={empty}
                head={<>
                  <span className="lane-dot" style={{ background: l.color }} />
                  <span className="lane-name">{l.name}</span>
                  {l.key === me && ui.lane === 'member' && <span className="tag tag-me">自分</span>}
                  {l.archived && <span className="tag">アーカイブ</span>}
                  <span className="lane-meta">{empty ? 'タスクなし' : `${vis.length}件${pts ? `・${pts}${L.points}` : ''}`}</span>
                </>}
                onToggle={() => setUi({ collapsed: { ...ui.collapsed, [key]: !collapsed } })}>
                {cols.map(c => (
                  <Cell key={c.id} col={c.id} lane={l.key} compact={empty} canAdd={!mobile && !l.archived}
                    onQuickAdd={title => quickAdd(title, c.id, l.key)}>
                    {lc.filter(t => t.status === c.id).map(t => (
                      <DraggableCard key={t.id} t={t} x={x} lane={l.key} onOpen={onOpen} onAdvance={advance} dimmed={active?.id === t.id} />
                    ))}
                  </Cell>
                ))}
              </LaneBlock>
            )
          })}
        </div>
        {emptyLanes.length > 0 && (
          <div className="empty-lanes">
            <span className="empty-lanes-label">タスクなし</span>
            {emptyLanes.map(l => <EmptyLaneChip key={l.key} lane={l.key} name={l.name} color={l.color} me={l.key === me && ui.lane === 'member'} />)}
            <span className="empty-lanes-hint">{ui.lane === 'member' ? 'カードをここに落とすと担当を変えられます' : 'カードをここに落とすと移せます'}</span>
          </div>
        )}
        {!cards.length && (
          <div className="empty">
            <p>{match ? '検索に一致するタスクはありません。' : 'この条件に合うタスクはありません。'}</p>
            {!match && <button className="btn" onClick={() => onAdd({})}><Plus size={16} />タスクを追加</button>}
          </div>
        )}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' }}>
        {activeTask && <CardBody t={activeTask} x={x} overlay />}
      </DragOverlay>
    </DndContext>
  )
}

function LaneBlock({ show, collapsed, empty, head, onToggle, children }: {
  show: boolean; collapsed: boolean; empty: boolean; head: ReactNode; onToggle: () => void; children: ReactNode
}) {
  return (
    <>
      {show && (
        <button className={clsx('lanehead', empty && 'is-empty')} onClick={onToggle} aria-expanded={!collapsed}>
          <ChevronRight size={14} className={clsx('lane-chev', !collapsed && 'is-open')} />
          {head}
        </button>
      )}
      {!collapsed && children}
    </>
  )
}

function EmptyLaneChip({ lane, name, color, me }: { lane: string; name: string; color: string; me: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `lane:${lane}`, data: { lane } })
  return (
    <span ref={setNodeRef} className={clsx('lane-chip', isOver && 'is-over')}>
      <span className="lane-dot" style={{ background: color }} />{name}{me && <span className="tag tag-me">自分</span>}
    </span>
  )
}

function Cell({ col, lane, compact, canAdd, onQuickAdd, children }: {
  col: string; lane: string; compact: boolean; canAdd: boolean; onQuickAdd: (title: string) => Promise<void>; children: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `cell:${col}::${lane}`, data: { col, lane } })
  const [adding, setAdding] = useState(false)
  const [v, setV] = useState('')
  const submit = async () => {
    const t = v.trim(); if (!t) { setAdding(false); return }
    setV('')
    await onQuickAdd(t).catch(() => {})
  }
  return (
    <div ref={setNodeRef} className={clsx('cell', isOver && 'is-over', compact && !adding && 'is-compact')}>
      {children}
      {adding
        ? (
          <input className="quick-add" autoFocus value={v} placeholder="タイトルを入力して Enter(Esc で閉じる)"
            onChange={e => setV(e.target.value)} onBlur={() => { if (!v.trim()) setAdding(false) }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
              if (e.key === 'Escape') { e.stopPropagation(); setV(''); setAdding(false) }
            }} />
        )
        : canAdd && <button className="cell-add" onClick={() => setAdding(true)} aria-label="ここに追加"><Plus size={14} /></button>}
    </div>
  )
}

const DraggableCard = memo(function DraggableCard({ t, x, lane, onOpen, onAdvance, dimmed }: {
  t: Task; x: Index; lane: string; onOpen: (id: string) => void; onAdvance: (t: Task) => void; dimmed: boolean
}) {
  const drag = useDraggable({ id: `${t.id}::${lane}`, data: { id: t.id, lane } })
  const drop = useDroppable({ id: `card:${t.id}::${lane}`, data: { col: t.status, lane, beforeId: t.id } })
  const flashId = useFlash()
  return (
    <div ref={node => { drag.setNodeRef(node); drop.setNodeRef(node) }}
      className={clsx('card-slot', drop.isOver && !dimmed && 'drop-before')}
      {...drag.attributes} {...drag.listeners}
      onClick={() => onOpen(t.id)}
      onKeyDown={e => { if (e.key === 'Enter') onOpen(t.id); else drag.listeners?.onKeyDown?.(e) }}>
      <CardBody t={t} x={x} dimmed={dimmed} flash={flashId === t.id} onAdvance={onAdvance} />
    </div>
  )
})

function CardBody({ t, x, overlay, dimmed, flash, onAdvance }: {
  t: Task; x: Index; overlay?: boolean; dimmed?: boolean; flash?: boolean; onAdvance?: (t: Task) => void
}) {
  const anc = x.ancestors(t)
  const ks = x.children(t.id).filter(k => k.type !== 'epic')
  const kd = ks.filter(x.isDone).length
  const done = x.isDone(t)
  const late = !!t.due && !done && t.due < today()
  const age = daysSince(t.statusChangedAt)
  const showAge = !done && t.status !== x.cols[0]?.id && age >= 1
  const proj = x.prj.get(t.projectId)
  const ms = t.assignees.map(id => x.mem.get(id)).filter(Boolean) as NonNullable<ReturnType<typeof x.mem.get>>[]
  const TypeIcon = t.type === 'story' ? Layers : ListChecks
  const ck = checklistProgress(t.checklist)
  const nAtt = t.attachments?.length ?? 0
  return (
    <article className={clsx('card', overlay && 'is-overlay', dimmed && 'is-dimmed', flash && 'is-flash', done && 'is-done')}>
      {proj && <span className="card-tab" style={{ background: proj.color }} title={proj.name} />}
      {anc.length > 0 && <div className="card-crumb">{anc.map(a => a.title).join(' / ')}</div>}
      <h3 className="card-title"><TypeIcon size={14} className={`type-ic type-${t.type}`} aria-label={t.type} />{t.title}</h3>
      <div className="card-meta">
        <AvatarStack ms={ms} />
        {t.points > 0 && <span className="chip">{t.points}{L.points}</span>}
        {ks.length > 0 && (
          <span className="progress" title={`子タスク ${kd}/${ks.length} 完了`}>
            <span className="progress-bar"><i style={{ width: `${(kd / ks.length) * 100}%` }} /></span>{kd}/{ks.length}
          </span>
        )}
        {ck && <span className={clsx('chip', ck.done === ck.total && 'chip-ok')} title={`${L.acceptance} ${ck.done}/${ck.total}`}><SquareCheck size={12} />{ck.done}/{ck.total}</span>}
        {nAtt > 0 && <span className="chip" title={`添付 ${nAtt}件`}><Paperclip size={12} />{nAtt}</span>}
        {t.due && <span className={clsx('chip', late && 'chip-late')} title="期限"><CalendarClock size={12} />{md(t.due)}</span>}
        {showAge && <span className={clsx('chip', age >= 4 && 'chip-stale')} title="この列に入ってからの日数"><Hourglass size={12} />{age}日</span>}
      </div>
      {!done && onAdvance && (
        <button className="card-next" title={`${x.nextStatus(t)?.name} へ進める`} aria-label="次の列へ進める"
          onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onAdvance(t) }}>
          <ChevronRight size={16} />
        </button>
      )}
    </article>
  )
}
