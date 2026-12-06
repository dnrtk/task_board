import {
  DndContext, DragOverlay, PointerSensor, TouchSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
  type DragEndEvent, type DragMoveEvent, type DragStartEvent,
} from '@dnd-kit/core'
import clsx from 'clsx'
import { ChevronRight, Flag, GripVertical, IndentDecrease, IndentIncrease, Layers, ListChecks, Plus } from 'lucide-react'
import { createContext, memo, useContext, useState } from 'react'
import { md, type Index, type UIState } from './model'
import { api, flash, toast, type Task } from './store'
import { AvatarStack } from './ui'

const typeIcon = { epic: Flag, story: Layers, task: ListChecks }

type Zone = 'before' | 'inside' | 'after'
type Intent = { kind: 'row'; id: string; zone: Zone } | { kind: 'group'; projectId: string } | null
interface MovePrev { parentId: string; projectId: string; order: number }

/** 親・並び順・プロジェクトを変える。トーストの「元に戻す」で戻せる */
async function moveTask(t: Task, parentId: string, order: number, projectId: string | undefined, msg: string) {
  try {
    const r = await api<{ prev: MovePrev }>('POST', `/api/tasks/${t.id}/move`, { parentId, order, projectId })
    flash(t.id)
    toast(msg, 'info', {
      label: '元に戻す',
      run: () => { api('POST', `/api/tasks/${t.id}/move`, r.prev).then(() => flash(t.id)).catch(() => {}) },
    })
  } catch { /* toast 済み */ }
}

/** 兄弟(同じ親。最上位なら同じプロジェクトの最上位)を並び順で */
function siblings(x: Index, t: Task) {
  if (t.parentId && x.task.has(t.parentId)) return x.children(t.parentId)
  return x.d.tasks.filter(o => (!o.parentId || !x.task.has(o.parentId)) && (o.projectId || '') === (t.projectId || ''))
    .sort((a, b) => a.order - b.order)
}
const between = (a: number | undefined, b: number | undefined) =>
  a === undefined ? (b === undefined ? 1 : b - 1) : b === undefined ? a + 1 : (a + b) / 2

interface Ctx {
  x: Index; ui: UIState; match: ((t: Task) => boolean) | null; intent: Intent; dragging: string | null
  visible: (t: Task) => boolean; toggle: (id: string) => void
  onOpen: (id: string) => void; onAdd: (d: Partial<Task>) => void
  indent: (t: Task) => void; outdent: (t: Task) => void
}
const TreeCtx = createContext<Ctx>(null!)

export function Tree({ x, ui, setUi, match, onOpen, onAdd }: {
  x: Index; ui: UIState; setUi: (p: Partial<UIState>) => void; match: ((t: Task) => boolean) | null
  onOpen: (id: string) => void; onAdd: (d: Partial<Task>) => void
}) {
  const [dragging, setDragging] = useState<string | null>(null)
  const [intent, setIntent] = useState<Intent>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 280, tolerance: 6 } }),
  )

  const groups = [
    ...x.d.projects.filter(p => (!ui.project || p.id === ui.project) && (!p.archived || ui.project === p.id))
      .map(p => ({ id: p.id, name: p.name, color: p.color })),
    ...(ui.project ? [] : [{ id: '', name: 'プロジェクトなし', color: '#9AA1A9' }]),
  ]
  const toggle = (id: string) => setUi({ treeClosed: { ...ui.treeClosed, [id]: !ui.treeClosed[id] } })
  // 完了済みの枝は既定で隠す。検索中は一致したものだけ
  const visible = (t: Task): boolean => (ui.treeShowDone || !x.allDone(t)) && (!match || match(t))
  const isOpen = (t: Task) => !!match || !ui.treeClosed[t.id]

  // ---- ボタン操作 ----
  const outdent = (t: Task) => {
    const p = x.parent(t); if (!p) return
    const sib = siblings(x, p); const i = sib.findIndex(s => s.id === p.id)
    moveTask(t, p.parentId, between(p.order, sib[i + 1]?.order), p.projectId, `「${t.title}」を1つ上の階層へ移動しました`)
  }
  const indent = (t: Task) => {
    const sib = siblings(x, t).filter(visible); const i = sib.findIndex(s => s.id === t.id)
    const np = sib[i - 1]; if (!np) return
    const ks = x.children(np.id)
    if (ui.treeClosed[np.id]) setUi({ treeClosed: { ...ui.treeClosed, [np.id]: false } })
    moveTask(t, np.id, between(ks[ks.length - 1]?.order, undefined), undefined, `「${t.title}」を「${np.title}」の子にしました`)
  }

  // ---- ドラッグ ----
  const invalid = (targetId: string) => !dragging || targetId === dragging || x.descendants(dragging).has(targetId)
  const onDragStart = (e: DragStartEvent) => setDragging(String(e.active.id))
  const onDragMove = (e: DragMoveEvent) => {
    const over = e.over
    if (!over) { setIntent(null); return }
    const data = over.data.current as { kind: 'row'; id: string } | { kind: 'group'; projectId: string }
    if (data.kind === 'group') { setIntent({ kind: 'group', projectId: data.projectId }); return }
    if (invalid(data.id)) { setIntent(null); return }
    const r = e.active.rect.current.translated
    if (!r) return
    const y = r.top + r.height / 2
    const rel = (y - over.rect.top) / over.rect.height
    const zone: Zone = rel < 0.3 ? 'before' : rel > 0.7 ? 'after' : 'inside'
    setIntent(i => (i?.kind === 'row' && i.id === data.id && i.zone === zone ? i : { kind: 'row', id: data.id, zone }))
  }
  const onDragEnd = (_e: DragEndEvent) => {
    const id = dragging, it = intent
    setDragging(null); setIntent(null)
    const t = id ? x.task.get(id) : undefined
    if (!t || !it) return
    if (it.kind === 'group') {
      const roots = x.d.tasks.filter(o => (!o.parentId || !x.task.has(o.parentId)) && (o.projectId || '') === it.projectId && o.id !== t.id)
      const name = x.prj.get(it.projectId)?.name ?? 'プロジェクトなし'
      moveTask(t, '', Math.max(0, ...roots.map(r => r.order)) + 1, it.projectId, `「${t.title}」を${name}の最上位へ移動しました`)
      return
    }
    const target = x.task.get(it.id); if (!target) return
    let zone = it.zone
    // 開いている親の「下」に落としたら、その子の先頭に入れる(見た目どおりに)
    const targetKids = x.children(target.id).filter(visible)
    if (zone === 'after' && isOpen(target) && targetKids.length) zone = 'inside'
    if (zone === 'inside') {
      const ks = x.children(target.id).filter(k => k.id !== t.id)
      const order = it.zone === 'after' ? between(undefined, ks[0]?.order) : between(ks[ks.length - 1]?.order, undefined)
      if (ui.treeClosed[target.id]) setUi({ treeClosed: { ...ui.treeClosed, [target.id]: false } })
      moveTask(t, target.id, order, undefined, `「${t.title}」を「${target.title}」の子にしました`)
      return
    }
    const sib = siblings(x, target).filter(s => s.id !== t.id)
    const i = sib.findIndex(s => s.id === target.id)
    const order = zone === 'before' ? between(sib[i - 1]?.order, target.order) : between(target.order, sib[i + 1]?.order)
    const where = target.parentId ? `「${x.task.get(target.parentId)?.title}」の中` : '最上位'
    moveTask(t, target.parentId, order, target.projectId, t.parentId === target.parentId ? `「${t.title}」を並べ替えました` : `「${t.title}」を${where}へ移動しました`)
  }

  let hiddenDone = 0
  const sections = groups.map(g => {
    const all = x.d.tasks.filter(t => (!t.parentId || !x.task.has(t.parentId)) && (t.projectId || '') === g.id).sort((a, b) => a.order - b.order)
    const roots = all.filter(visible)
    hiddenDone += all.filter(t => !ui.treeShowDone && x.allDone(t)).length
    if (!roots.length && (!g.id || match) && !dragging) return null
    return (
      <section key={g.id || '_none'} className="tree-group">
        <GroupHead id={g.id} name={g.name} color={g.color} active={intent?.kind === 'group' && intent.projectId === g.id}
          dragging={!!dragging} onAdd={() => onAdd({ projectId: g.id })} />
        {roots.length ? <ul>{roots.map(r => <Row key={r.id} t={r} depth={0} />)}</ul> : <p className="empty-line">進行中のタスクはありません。</p>}
      </section>
    )
  })

  const dragTask = dragging ? x.task.get(dragging) : undefined
  return (
    <TreeCtx.Provider value={{ x, ui, match, intent, dragging, visible, toggle, onOpen, onAdd, indent, outdent }}>
      <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={onDragStart} onDragMove={onDragMove}
        onDragEnd={onDragEnd} onDragCancel={() => { setDragging(null); setIntent(null) }}>
        <p className="tree-hint">行をドラッグして、ほかの行の<b>上・下</b>に落とすと並べ替え、<b>真ん中</b>に落とすとその子になります。</p>
        <div className={clsx('tree', dragging && 'is-dragging')}>
          {sections}
          {match && sections.every(s => !s) && <div className="empty"><p>検索に一致するタスクはありません。</p></div>}
          {!ui.treeShowDone && hiddenDone > 0 && (
            <button className="old-done tree-more" onClick={() => setUi({ treeShowDone: true })}>完了済みの {hiddenDone}件を表示</button>
          )}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragTask && <div className="tree-ghost">{(() => { const I = typeIcon[dragTask.type]; return <I size={14} className={`type-ic type-${dragTask.type}`} /> })()}{dragTask.title}
            {x.descendants(dragTask.id).size > 0 && <span className="muted">(子 {x.descendants(dragTask.id).size}件も一緒に)</span>}</div>}
        </DragOverlay>
      </DndContext>
    </TreeCtx.Provider>
  )
}

function GroupHead({ id, name, color, active, dragging, onAdd }: {
  id: string; name: string; color: string; active: boolean; dragging: boolean; onAdd: () => void
}) {
  const { setNodeRef } = useDroppable({ id: `group:${id}`, data: { kind: 'group', projectId: id } })
  return (
    <header ref={setNodeRef} className={clsx('tree-head', active && 'is-drop')}>
      <span className="lane-dot" style={{ background: color }} />{name}
      {dragging && <span className="tree-head-hint">ここに落とすと最上位へ</span>}
      <button className="icon-btn" title="このプロジェクトに追加" onClick={onAdd}><Plus size={15} /></button>
    </header>
  )
}

const Row = memo(function Row({ t, depth }: { t: Task; depth: number }) {
  const { x, match, intent, dragging, visible, toggle, onOpen, onAdd, indent, outdent, ui } = useContext(TreeCtx)
  const drag = useDraggable({ id: t.id })
  const drop = useDroppable({ id: `row:${t.id}`, data: { kind: 'row', id: t.id } })
  const ks = x.children(t.id)
  const shown = ks.filter(visible)
  const open = !!match || !ui.treeClosed[t.id]
  const Icon = typeIcon[t.type]
  const done = ks.filter(x.isDone).length
  const zone = intent?.kind === 'row' && intent.id === t.id ? intent.zone : null
  const sib = (t.parentId && x.task.has(t.parentId) ? x.children(t.parentId) : []).filter(visible)
  const canIndent = t.parentId && x.task.has(t.parentId)
    ? sib.findIndex(s => s.id === t.id) > 0
    : x.d.tasks.filter(o => (!o.parentId || !x.task.has(o.parentId)) && (o.projectId || '') === (t.projectId || '') && visible(o))
      .sort((a, b) => a.order - b.order).findIndex(s => s.id === t.id) > 0
  return (
    <li>
      <div ref={node => { drag.setNodeRef(node); drop.setNodeRef(node) }}
        className={clsx('trow', x.isDone(t) && 'is-done', `trow-${t.type}`, dragging === t.id && 'is-source', zone && `drop-${zone}`)}
        style={{ '--depth': depth } as React.CSSProperties}>
        <span className="trow-guides" aria-hidden />
        <span className="trow-grip" {...drag.listeners} {...drag.attributes} title="ドラッグで移動" aria-label="移動"><GripVertical size={14} /></span>
        {shown.length ? (
          <button className="icon-btn trow-tog" onClick={() => toggle(t.id)} aria-expanded={open} aria-label={open ? '閉じる' : '開く'}>
            <ChevronRight size={14} className={clsx('lane-chev', open && 'is-open')} />
          </button>
        ) : <span className="trow-tog" />}
        <button className="trow-main" onClick={() => onOpen(t.id)} {...drag.listeners}>
          <Icon size={14} className={`type-ic type-${t.type}`} />
          <span className="trow-title">{t.title}</span>
          {ks.length > 0 && <span className="muted trow-prog">{done}/{ks.length}</span>}
        </button>
        <span className="trow-tools">
          <button className="icon-btn" title="1つ上の階層へ" aria-label="1つ上の階層へ" disabled={!t.parentId} onClick={() => outdent(t)}><IndentDecrease size={15} /></button>
          <button className="icon-btn" title="直前のタスクの子にする" aria-label="直前のタスクの子にする" disabled={!canIndent} onClick={() => indent(t)}><IndentIncrease size={15} /></button>
        </span>
        <AvatarStack ms={t.assignees.map(id => x.mem.get(id)).filter(Boolean) as never[]} />
        <span className="status-pill">{x.col.get(t.status)?.name}</span>
        <span className="trow-due">{t.due ? md(t.due) : ''}</span>
        <button className="icon-btn" title="子タスクを追加" onClick={() => onAdd({ parentId: t.id, projectId: t.projectId, sprintId: t.sprintId, type: t.type === 'epic' ? 'story' : 'task' })}>
          <Plus size={15} />
        </button>
      </div>
      {open && shown.length > 0 && <ul>{shown.map(k => <Row key={k.id} t={k} depth={depth + 1} />)}</ul>}
    </li>
  )
})
