import clsx from 'clsx'
import { Flag, Layers, ListChecks, Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { checklistProgress } from './Checklist'
import { isSprintOver, TYPE_LABEL, type Index } from './model'
import { AssistBox, noteSections } from './Assist'
import { Attachments, namePasted, uploadFiles } from './Attachments'
import { Checklist } from './Checklist'
import { MarkdownField } from './Markdown'
import { api, flash, L, offerAssignNotify, toast, type CheckItem, type SubtaskSugg, type Task, type TaskType } from './store'
import { Avatar, Segmented, Select, Sheet } from './ui'

type Cascade = 'none' | 'same' | 'all'
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(v => b.includes(v))

export type PanelTarget = { id: string } | { draft: Partial<Task> } | null

const typeIcon = { epic: Flag, story: Layers, task: ListChecks }

export function TaskPanel({ target, x, onClose, onOpen, variant, onOpenSettings }: {
  target: PanelTarget; x: Index; onClose: () => void; onOpen: (id: string) => void
  variant: 'side' | 'center'; onOpenSettings: () => void
}) {
  const isNew = !!target && 'draft' in target
  const source = target && ('id' in target ? x.task.get(target.id) : undefined)
  const [f, setF] = useState<Task | null>(null)
  const [armed, setArmed] = useState(false)
  const [staged, setStaged] = useState<SubtaskSugg[]>([])
  const [saving, setSaving] = useState(false)
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
  const ckTimer = useRef(0), ckPending = useRef<{ id: string; items: CheckItem[] } | null>(null)
  const [cascade, setCascade] = useState<{ assignees: Cascade; sprintId: Cascade }>({ assignees: 'same', sprintId: 'same' })
  const titleRef = useRef<HTMLInputElement>(null)

  // target が変わったときだけフォームを初期化(他人の更新で入力中の内容を消さない)
  const key = target ? ('id' in target ? target.id : 'new') : ''
  useEffect(() => {
    setArmed(false); setStaged([]); setPendingFiles([]); setCascade({ assignees: 'same', sprintId: 'same' })
    if (!target) { setF(null); return }
    if ('id' in target) { const t = x.task.get(target.id); setF(t ? structuredClone(t) : null) }
    else {
      setF({
        id: '', parentId: '', type: 'task', title: '', note: '', projectId: '', sprintId: '', status: x.cols[0]?.id ?? '',
        assignees: [], points: 0, start: '', due: '', order: 0, statusChangedAt: '', createdAt: '', updatedAt: '', ...target.draft,
      } as Task)
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const parents = useMemo(() => {
    if (!f) return []
    const banned = isNew ? new Set<string>() : new Set([f.id, ...x.descendants(f.id)])
    return x.d.tasks.filter(p => !banned.has(p.id) && p.type !== 'task')
      .sort((a, b) => a.type.localeCompare(b.type) || a.order - b.order)
  }, [f?.id, x, isNew]) // eslint-disable-line react-hooks/exhaustive-deps

  function flushChecklist() {
    const p = ckPending.current; if (!p) return
    ckPending.current = null
    // 空行(入力途中)は送らない
    api('PATCH', `/api/tasks/${p.id}`, { checklist: p.items.filter(c => c.text.trim()) }).catch(() => {})
  }
  // 閉じるときに未送信のチェックリストを送る
  useEffect(() => () => { clearTimeout(ckTimer.current); flushChecklist() }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!target || !f) return null
  const set = (p: Partial<Task>) => setF({ ...f, ...p })
  /** チェックリストは既存タスクならその場で保存(保存ボタンを待たない) */
  const setChecklist = (items: CheckItem[], note?: string) => {
    setF({ ...f, checklist: items, ...(note !== undefined ? { note } : {}) })
    if (isNew) return
    ckPending.current = { id: f.id, items }
    clearTimeout(ckTimer.current)
    ckTimer.current = window.setTimeout(flushChecklist, 500)
  }
  const Icon = typeIcon[f.type]

  const save = async () => {
    if (!f.title.trim()) { titleRef.current?.focus(); return }
    const body = {
      title: f.title.trim(), type: f.type, status: f.status, assignees: f.assignees, projectId: f.projectId, sprintId: f.sprintId,
      parentId: f.parentId, points: f.points || 0, start: f.start, due: f.due, note: f.note,
      ...(isNew ? { checklist: f.checklist ?? [] } : {}), // 既存タスクのチェックリストはその場で保存済み
    }
    setSaving(true)
    try {
      let id = f.id
      if (isNew) {
        const t = await api<Task>('POST', '/api/tasks', body); id = t.id; flash(t.id)
        if (pendingFiles.length) await uploadFiles(t.id, pendingFiles).catch(() => {})
      }
      else {
        await api('PATCH', `/api/tasks/${f.id}`, body); if (source && source.status !== f.status) flash(f.id)
        // 子タスクへの反映(1回の更新で。トーストから元に戻せる)
        const ups = new Map<string, Partial<Task>>(), prev = new Map<string, Partial<Task>>()
        for (const t of targetsA) { ups.set(t.id, { assignees: f.assignees }); prev.set(t.id, { assignees: t.assignees }) }
        for (const t of targetsS) {
          ups.set(t.id, { ...ups.get(t.id), sprintId: f.sprintId }); prev.set(t.id, { ...prev.get(t.id), sprintId: t.sprintId })
        }
        if (ups.size) {
          await api('POST', '/api/tasks/bulk', { updates: [...ups].map(([id, patch]) => ({ id, patch })) })
          ups.forEach((_, id) => flash(id))
          toast(`子タスク${ups.size}件にも反映しました`, 'info', {
            label: '元に戻す', run: () => { api('POST', '/api/tasks/bulk', { updates: [...prev].map(([id, patch]) => ({ id, patch })) }).catch(() => {}) },
          })
        }
      }
      // AI 提案から採用した子タスク
      for (const st of staged) {
        await api('POST', '/api/tasks', {
          title: st.title.trim(), type: st.type, parentId: id, status: x.cols[0]?.id, points: st.points || 0,
          projectId: body.projectId, sprintId: body.sprintId, assignees: [], note: noteSections(st.work, []),
          checklist: st.acceptance.map(text => ({ text, done: false, depth: 0 })),
        })
      }
      onClose()
      // 担当が増えたら Teams への通知を確認する(レビュー依頼・引き継ぎ用)
      if (source) offerAssignNotify({ id: source.id, projectId: body.projectId }, source.assignees, f.assignees)
    } catch { /* toast 済み */ } finally { setSaving(false) }
  }
  const del = async () => {
    if (!armed) { setArmed(true); return }
    await api('DELETE', `/api/tasks/${f.id}`).catch(() => {}); onClose()
  }
  const nDesc = isNew ? 0 : x.descendants(f.id).size
  // ---- 子タスクへの反映(担当・スプリント)。完了済みの子は対象外 ----
  const open = source ? [...x.descendants(source.id)].map(id => x.task.get(id)!).filter(t => t && !x.isDone(t)) : []
  const changedA = !!source && !sameSet(source.assignees, f.assignees)
  const changedS = !!source && source.sprintId !== f.sprintId
  const pickA = (m: Cascade) => !changedA || m === 'none' ? [] : open.filter(t =>
    (m === 'all' || sameSet(t.assignees, source!.assignees)) && !sameSet(t.assignees, f.assignees))
  const pickS = (m: Cascade) => !changedS || m === 'none' ? [] : open.filter(t =>
    (m === 'all' || t.sprintId === source!.sprintId) && t.sprintId !== f.sprintId)
  const targetsA = pickA(cascade.assignees), targetsS = pickS(cascade.sprintId)
  const showCascade = open.length > 0 && ((changedA && pickA('all').length > 0) || (changedS && pickS('all').length > 0))
  const cascadeOpts = (pick: (m: Cascade) => Task[]) => [
    { value: 'none' as Cascade, label: 'しない' },
    { value: 'same' as Cascade, label: `親と同じだった子だけ(${pick('same').length})`, title: '変更前の親と同じ値だった子だけ変えます' },
    { value: 'all' as Cascade, label: `すべて(${pick('all').length})` },
  ]

  return (
    <Sheet open onClose={onClose} variant={variant} wide={variant === 'center'} id="task"
      title={<><Icon size={16} className={`type-ic type-${f.type}`} />{isNew ? '新しいタスク' : TYPE_LABEL[f.type]}</>}
      footer={<>
        {showCascade && (
          <div className="cascade">
            <span className="cascade-title">子タスクにも反映しますか?<span className="muted">(未完了の子 {open.length}件が対象)</span></span>
            {changedA && pickA('all').length > 0 && (
              <div className="cascade-row"><span>担当</span>
                <Segmented<Cascade> size="sm" value={cascade.assignees} onChange={v => setCascade(c => ({ ...c, assignees: v }))} label="担当の反映" options={cascadeOpts(pickA)} />
              </div>
            )}
            {changedS && pickS('all').length > 0 && (
              <div className="cascade-row"><span>{L.sprint}</span>
                <Segmented<Cascade> size="sm" value={cascade.sprintId} onChange={v => setCascade(c => ({ ...c, sprintId: v }))} label={`${L.sprint}の反映`} options={cascadeOpts(pickS)} />
              </div>
            )}
          </div>
        )}
        {!isNew && (
          <button className={clsx('btn btn-ghost-danger', armed && 'is-armed')} onClick={del} onBlur={() => setArmed(false)}>
            <Trash2 size={15} />{armed ? (nDesc ? `子${nDesc}件も削除する` : '削除する') : '削除'}
          </button>
        )}
        <span className="grow" />
        <button className="btn btn-quiet" onClick={onClose}>キャンセル</button>
        <button className="btn btn-primary" onClick={save} disabled={saving}>
          {(isNew ? '作成' : '保存') + (staged.length ? `(子タスク${staged.length}件も作成)` : '')}
        </button>
      </>}>
      <div className="tpanel" onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save() }}
        onPaste={e => {
          // スクショなどファイルの貼り付けは添付に(文字の貼り付けはそのまま)
          const files = [...e.clipboardData.files].map(namePasted)
          if (!files.length) return
          e.preventDefault()
          if (isNew) setPendingFiles(p => [...p, ...files])
          else uploadFiles(f.id, files).then(() => toast(`${files.length}件を添付しました`)).catch(() => {})
        }}>
      <div className="tpanel-head">
        {x.ancestors(f).length > 0 && (
          <nav className="tform-crumb" aria-label="親タスク">
            <span className="tform-crumb-label">{isNew ? '追加先' : '親'}</span>
            {x.ancestors(f).map(a => {
              const I = typeIcon[a.type]
              return <button type="button" key={a.id} onClick={() => onOpen(a.id)} title={`${a.title} を開く`}><I size={12} />{a.title}</button>
            })}
          </nav>
        )}
        <input ref={titleRef} autoFocus={isNew} className="tform-title" value={f.title} placeholder="タイトル" aria-label="タイトル"
          onChange={e => set({ title: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault() }} />
      </div>
      <div className="tpanel-ai">
        <AssistBox key={key} taskId={isNew ? undefined : f.id} onOpenSettings={onOpenSettings} onStage={setStaged}
          draft={{ title: f.title, type: f.type, note: f.note, parentId: f.parentId, projectId: f.projectId }}
          onApply={(work, acc) => {
            const md = noteSections(work, [])
            setChecklist([...(f.checklist ?? []), ...acc.map(text => ({ id: Math.random().toString(36).slice(2, 10), text, done: false, depth: 0 }))],
              md ? (f.note.trim() ? `${f.note.trimEnd()}\n\n${md}` : md) : undefined)
          }} />
      </div>
      <div className="tpanel-main">
      <form className="tform" onSubmit={e => { e.preventDefault(); save() }}>

        <Field label="状態">
          <Segmented size="sm" value={f.status} onChange={v => set({ status: v })} label="状態"
            options={x.cols.map(c => ({ value: c.id, label: c.name }))} />
        </Field>
        <Field label="種別">
          <Segmented<TaskType> size="sm" value={f.type} onChange={v => set({ type: v })} label="種別"
            options={(['epic', 'story', 'task'] as const).map(t => ({ value: t, label: TYPE_LABEL[t] }))} />
        </Field>
        <Field label="担当">
          <div className="people">
            {x.d.members.filter(m => !m.archived || f.assignees.includes(m.id)).map(m => {
              const on = f.assignees.includes(m.id)
              return (
                <button type="button" key={m.id} className={clsx('person', on && 'is-on')} aria-pressed={on}
                  onClick={() => set({ assignees: on ? f.assignees.filter(a => a !== m.id) : [...f.assignees, m.id] })}>
                  <Avatar m={m} size={20} />{m.name}
                </button>
              )
            })}
          </div>
        </Field>
        <div className="tform-grid">
          <Select label="プロジェクト" value={f.projectId} onChange={v => set({ projectId: v })}
            options={[['', 'なし'], ...x.d.projects.filter(p => !p.archived || p.id === f.projectId).map(p => [p.id, p.name] as [string, string])]} />
          <Select label={L.sprint} value={f.sprintId} onChange={v => set({ sprintId: v })}
            options={[['', 'なし'], ...x.d.sprints.filter(s => !isSprintOver(s) || s.id === f.sprintId).sort((a, b) => a.start.localeCompare(b.start)).map(s => [s.id, s.name + (s.active ? '(現在)' : '')] as [string, string])]} />
          <Select label="親" className="span-2" value={f.parentId} onChange={v => set({ parentId: v })}
            options={[['', 'なし(最上位)'], ...parents.map(p => [p.id, `${TYPE_LABEL[p.type]}: ${[...x.ancestors(p), p].map(a => a.title).join(' / ')}`] as [string, string])]} />
          <label className="input"><span className="select-label">ポイント({L.points})</span>
            <input type="number" min={0} step={0.5} value={f.points || ''} onChange={e => set({ points: parseFloat(e.target.value) || 0 })} /></label>
          <span className="spacer" />
          <label className="input"><span className="select-label">開始</span>
            <input type="date" value={f.start} onChange={e => set({ start: e.target.value })} /></label>
          <label className="input"><span className="select-label">期限</span>
            <input type="date" value={f.due} onChange={e => set({ due: e.target.value })} /></label>
        </div>
        <Field label={`${L.acceptance}${(() => { const p = checklistProgress(f.checklist); return p ? `(${p.done}/${p.total})` : '' })()}`}>
          <Checklist items={f.checklist ?? []} onChange={items => setChecklist(items)} />
        </Field>
        <MarkdownField key={key} label="メモ" value={f.note} onChange={v => set({ note: v })} placeholder="背景や補足など(Markdown 可)" />
        <Field label="添付">
          <Attachments taskId={isNew ? undefined : f.id} items={(isNew ? [] : x.task.get(f.id)?.attachments) ?? []}
            pending={pendingFiles} setPending={setPendingFiles} />
        </Field>
      </form>

      {!isNew && <Children parent={x.task.get(f.id) ?? f} x={x} onOpen={onOpen} />}
      </div>
      </div>
    </Sheet>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="field"><span className="field-label">{label}</span>{children}</div>
}

function Children({ parent, x, onOpen }: { parent: Task; x: Index; onOpen: (id: string) => void }) {
  const [v, setV] = useState('')
  const ks = x.children(parent.id)
  const done = ks.filter(x.isDone).length
  const add = async () => {
    const title = v.trim(); if (!title) return
    setV('')
    await api('POST', '/api/tasks', {
      title, parentId: parent.id, type: parent.type === 'epic' ? 'story' : 'task', status: x.cols[0]?.id,
      projectId: parent.projectId, sprintId: parent.sprintId, assignees: [],
    }).catch(() => {})
  }
  return (
    <section className="children">
      <div className="children-head">
        <span>子タスク</span>
        {ks.length > 0 && <span className="muted">{done}/{ks.length} 完了</span>}
      </div>
      <ul>
        {ks.map(k => {
          const KI = typeIcon[k.type]
          return (
            <li key={k.id}>
              <button className={clsx('child', x.isDone(k) && 'is-done')} onClick={() => onOpen(k.id)}>
                <KI size={14} className={`type-ic type-${k.type}`} />
                <span className="child-title">{k.title}</span>
                <span className="child-who">{k.assignees.map(id => x.mem.get(id)).filter(Boolean).map(m => <Avatar key={m!.id} m={m!} size={18} />)}</span>
                <span className="status-pill">{x.col.get(k.status)?.name}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <form className="child-add" onSubmit={e => { e.preventDefault(); add() }}>
        <Plus size={15} className="muted" />
        <input value={v} onChange={e => setV(e.target.value)} placeholder="子タスクを追加して Enter" />
      </form>
    </section>
  )
}
