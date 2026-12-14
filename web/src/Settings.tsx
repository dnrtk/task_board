import clsx from 'clsx'
import { Archive, ArchiveRestore, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LlmSettings } from './LlmSettings'
import { NotifySettings } from './NotifySettings'
import { ReportPromptSettings } from './ReportPromptSettings'
import { isSprintOver, md, type Index } from './model'
import { api, DEFAULT_LABELS, L, refreshLLMs, refreshNotify, setPrefs, toast, useLLMs, useNotify, usePrefs, type Labels, type Member, type Sprint } from './store'
import { Accordion, Check, Segmented, Select, Sheet } from './ui'

const palette = ['#2D5BA8', '#C2417A', '#2F7D5B', '#C56A1C', '#6A4FB0', '#1E8299', '#9A7B12', '#5B6470']

export function Settings({ open, onClose, x }: { open: boolean; onClose: () => void; x: Index }) {
  const prefs = usePrefs()
  const llms = useLLMs()
  const notify = useNotify()
  const [showArchivedM, setShowArchivedM] = useState(false)
  const [showArchivedP, setShowArchivedP] = useState(false)
  const [showOver, setShowOver] = useState(false)
  useEffect(() => { if (open) { refreshLLMs(); refreshNotify() } }, [open])

  const isOpen = (id: string) => !!prefs.settingsOpen[id]
  const toggle = (id: string) => setPrefs({ settingsOpen: { ...prefs.settingsOpen, [id]: !prefs.settingsOpen[id] } })
  const me = x.mem.get(prefs.me)
  const members = x.d.members, projects = x.d.projects
  const nArchM = members.filter(m => m.archived).length
  const nArchP = projects.filter(p => p.archived).length
  const sprints = [...x.d.sprints].sort((a, b) => (a.start || '9').localeCompare(b.start || '9'))
  const nOver = sprints.filter(isSprintOver).length
  const active = sprints.find(s => s.active)
  const wipSummary = x.cols.filter(c => c.wip).map(c => `${c.name} ${c.wip}`).join('・') || '上限なし'
  const defLLM = llms?.find(c => c.default)

  return (
    <Sheet open={open} onClose={onClose} title="設定" wide id="settings">
      <div className="settings">
        <Accordion id="personal" title="このブラウザの設定" open={isOpen('personal')} onToggle={toggle}
          summary={me ? `自分: ${me.name}` : '自分: 未設定'}>
          <p className="hint">この端末のブラウザにだけ保存されます。ほかの人には影響しません。</p>
          <div className="pref-row">
            <span>自分</span>
            <Select value={me && !me.archived ? prefs.me : ''} onChange={v => setPrefs({ me: v, meAsked: true })}
              options={[['', '選択してください'], ...x.activeMembers().map(m => [m.id, m.name] as [string, string])]} />
          </div>
          <div className="pref-row">
            <span>既存タスクを開く位置</span>
            <Segmented size="sm" value={prefs.openExisting} onChange={v => setPrefs({ openExisting: v })} label="既存タスクを開く位置"
              options={[{ value: 'side', label: '右側のパネル' }, { value: 'center', label: '画面中央' }]} />
          </div>
          {llms && llms.length > 1 && (
            <div className="pref-row">
              <span>AIの既定の接続先</span>
              <Select value={llms.some(c => c.id === prefs.llmId) ? prefs.llmId : ''} onChange={v => setPrefs({ llmId: v })}
                options={[['', 'チームの既定に従う'], ...llms.map(c => [c.id, c.name] as [string, string])]} />
            </div>
          )}
        </Accordion>

        <div className="settings-divider">ここから下はチーム共通の設定です(全員に反映されます)</div>

        <Accordion id="members" title="メンバー" open={isOpen('members')} onToggle={toggle}
          summary={`${members.length - nArchM}人${nArchM ? `(アーカイブ ${nArchM})` : ''}`}
          extra={nArchM > 0 && <Check checked={showArchivedM} onChange={setShowArchivedM}>アーカイブ済みも表示</Check>}>
          <p className="hint">異動・退職した人は「アーカイブ」にしてください。過去のタスクの担当名は残り、選択肢やレーンからは消えます。Teams のアドレス(メールアドレス)を入れておくと、担当になったときに Teams でメンションされます。</p>
          <NamedRows kind="members" x={x} items={members.filter(m => showArchivedM || !m.archived)}
            usage={id => x.d.tasks.filter(t => t.assignees.includes(id)).length} usageLabel="担当"
            extra={m => <TeamsIdInput m={m as Member} />} />
          <AddRow placeholder="名前を入力して Enter"
            onAdd={name => api('POST', '/api/members', { name, color: palette[members.length % palette.length] })} />
        </Accordion>

        <Accordion id="projects" title="プロジェクト" open={isOpen('projects')} onToggle={toggle}
          summary={`${projects.length - nArchP}件${nArchP ? `(アーカイブ ${nArchP})` : ''}`}
          extra={nArchP > 0 && <Check checked={showArchivedP} onChange={setShowArchivedP}>アーカイブ済みも表示</Check>}>
          <p className="hint">終わったプロジェクトは「アーカイブ」にすると、絞り込みやレーンから消えます。タスクはそのまま残ります。</p>
          <NamedRows kind="projects" x={x} items={projects.filter(p => showArchivedP || !p.archived)}
            usage={id => x.d.tasks.filter(t => t.projectId === id).length} usageLabel="タスク" />
          <AddRow placeholder="プロジェクト名を入力して Enter"
            onAdd={name => api('POST', '/api/projects', { name, color: palette[projects.length % palette.length] })} />
        </Accordion>

        <Accordion id="sprints" title={L.sprint} open={isOpen('sprints')} onToggle={toggle}
          summary={active ? `現在: ${active.name}${active.end ? `(${md(active.end)}まで)` : ''}` : `現在の${L.sprint}なし`}
          extra={nOver > 0 && <Check checked={showOver} onChange={setShowOver}>完了分も表示</Check>}>
          <p className="hint">「締める」と、未完了のタスクを次の{L.sprint}へ移して、次を「現在」にします。</p>
          {sprints.filter(s => showOver || !isSprintOver(s)).map(s => <SprintRow key={s.id} s={s} x={x} />)}
          {!showOver && nOver > 0 && <p className="hint hidden-note">終了した{L.sprint} {nOver}件を非表示にしています。</p>}
          <button className="btn btn-sm btn-quiet add-btn" onClick={async () => {
            const sp = await api<Sprint>('POST', '/api/sprints/next')
            toast(`${sp.name}(${md(sp.start)}〜${md(sp.end)})を作成しました`)
          }}><Plus size={15} />次の{L.sprint}を作成</button>
        </Accordion>

        <Accordion id="columns" title={`列と${L.wip}上限`} open={isOpen('columns')} onToggle={toggle} summary={wipSummary}>
          <p className="hint">{L.wip}上限は、その列に同時に置いてよい件数です。0 で上限なし。</p>
          {x.cols.map(c => (
            <div key={c.id} className="srow">
              <TextCommit value={c.name} onCommit={v => api('PATCH', `/api/columns/${c.id}`, { name: v })} />
              <label className="wip-input">{L.wip}
                <input type="number" min={0} defaultValue={c.wip} key={c.wip}
                  onBlur={e => { const n = Math.max(0, parseInt(e.target.value, 10) || 0); if (n !== c.wip) api('PATCH', `/api/columns/${c.id}`, { wip: n }) }} />
              </label>
            </div>
          ))}
        </Accordion>

        <Accordion id="terms" title="用語(画面の表示名)" open={isOpen('terms')} onToggle={toggle}
          summary={(() => { const ch = TERM_KEYS.filter(k => x.d.labels?.[k]); return ch.length ? ch.map(k => `${DEFAULT_LABELS[k]}→${L[k]}`).slice(0, 3).join('・') + (ch.length > 3 ? ` ほか${ch.length - 3}件` : '') : '既定(アジャイルの用語)' })()}>
          <Terms x={x} />
        </Accordion>

        <Accordion id="ai" title="AI接続先" open={isOpen('ai')} onToggle={toggle}
          summary={llms ? (llms.length ? `${llms.length}件${defLLM ? `(既定: ${defLLM.name})` : ''}` : '未設定') : ''}>
          <LlmSettings />
        </Accordion>

        <Accordion id="reportPrompts" title="活動報告のプロンプト" open={isOpen('reportPrompts')} onToggle={toggle}
          summary={(() => { const l = x.d.reportPrompts ?? []; return l.length ? l.map(p => p.name).slice(0, 3).join('・') + (l.length > 3 ? ` ほか${l.length - 3}件` : '') : 'なし' })()}>
          <ReportPromptSettings x={x} />
        </Accordion>

        <Accordion id="notify" title="Teams 通知" open={isOpen('notify')} onToggle={toggle}
          summary={notify ? (() => {
            const n = notify.projects.filter(id => x.prj.has(id)).length
            return notify.hasDefault || n ? [notify.hasDefault && '既定あり', n && `プロジェクト別 ${n}件`].filter(Boolean).join('・') : '未設定'
          })() : ''}>
          <NotifySettings x={x} />
        </Accordion>
      </div>
    </Sheet>
  )
}

type Named = { id: string; name: string; color: string; archived?: boolean }
function NamedRows({ kind, items, usage, usageLabel, extra }: {
  kind: 'members' | 'projects'; x: Index; items: Named[]
  usage: (id: string) => number; usageLabel: string; extra?: (item: Named) => React.ReactNode
}) {
  return (
    <>
      {items.map(m => (
        <div key={m.id} className={clsx('srow', m.archived && 'is-archived')}>
          <input type="color" className="swatch" defaultValue={m.color} key={m.color} aria-label="色"
            onChange={e => api('PATCH', `/api/${kind}/${m.id}`, { color: e.target.value })} />
          <TextCommit value={m.name} onCommit={v => api('PATCH', `/api/${kind}/${m.id}`, { name: v })} />
          {extra?.(m)}
          {m.archived && <span className="tag">アーカイブ</span>}
          <button className="btn btn-sm btn-quiet" title={m.archived ? '元に戻す' : 'アーカイブ'}
            onClick={() => api('PATCH', `/api/${kind}/${m.id}`, { archived: !m.archived })}>
            {m.archived ? <><ArchiveRestore size={14} />戻す</> : <><Archive size={14} />アーカイブ</>}
          </button>
          <DeleteBtn label={(() => { const n = usage(m.id); return n ? `${usageLabel}${n}件から外れます。削除` : '削除する' })()}
            onDelete={() => api('DELETE', `/api/${kind}/${m.id}`)} />
        </div>
      ))}
    </>
  )
}

/** Teams のメンション先(UPN / メールアドレス)。空欄可 */
function TeamsIdInput({ m }: { m: Member }) {
  const cur = m.teamsId ?? ''
  return (
    <input className="teams-id" type="email" defaultValue={cur} key={cur} placeholder="Teams のアドレス" aria-label={`${m.name} の Teams のアドレス`}
      title="Teams でメンションするときのアドレス(UPN / メールアドレス)"
      onBlur={e => {
        const v = e.target.value.trim()
        if (v === cur) return
        if (v && !v.includes('@')) { toast('メールアドレスの形式で入力してください', 'error'); e.target.value = cur; return }
        api('PATCH', `/api/members/${m.id}`, { teamsId: v }).catch(() => {})
      }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
  )
}

function SprintRow({ s, x }: { s: Sprint; x: Index }) {
  const [armed, setArmed] = useState(false)
  const over = isSprintOver(s)
  const open = x.d.tasks.filter(t => t.sprintId === s.id && t.type !== 'epic' && !x.isDone(t)).length
  const close = async () => {
    if (!armed) { setArmed(true); return }
    const r = await api<{ next: Sprint; moved: number }>('POST', `/api/sprints/${s.id}/close`)
    toast(`${s.name}を締めました。${r.moved}件を${r.next.name}に移しました`)
  }
  return (
    <div className={clsx('srow sprint-row', over && 'is-archived')}>
      <TextCommit value={s.name} onCommit={v => api('PATCH', `/api/sprints/${s.id}`, { name: v })} />
      <input type="date" defaultValue={s.start} key={'s' + s.start} onChange={e => api('PATCH', `/api/sprints/${s.id}`, { start: e.target.value })} aria-label="開始日" />
      <input type="date" defaultValue={s.end} key={'e' + s.end} onChange={e => api('PATCH', `/api/sprints/${s.id}`, { end: e.target.value })} aria-label="終了日" />
      <span className="sprint-state">{s.active
        ? <>
          <span className="tag tag-active">現在</span>
          <button className={clsx('btn btn-sm', armed ? 'btn-primary' : 'btn-quiet')} onClick={close} onBlur={() => setArmed(false)}
            title={`未完了のタスクを次の${L.sprint}へ移し、次を現在にします`}>
            {armed ? `未完了${open}件を移して締める` : '締める'}
          </button>
        </>
        : over
          ? <span className="tag">終了</span>
          : <button className="btn btn-sm btn-quiet" onClick={() => api('PATCH', `/api/sprints/${s.id}`, { active: true })}>現在にする</button>}</span>
      <DeleteBtn label={(() => { const n = x.d.tasks.filter(t => t.sprintId === s.id).length; return n ? `${n}件が${L.sprint}未割当になります。削除` : '削除する' })()}
        onDelete={() => api('DELETE', `/api/sprints/${s.id}`)} />
    </div>
  )
}

function TextCommit({ value, onCommit }: { value: string; onCommit: (v: string) => unknown }) {
  return (
    <input className="grow" defaultValue={value} key={value}
      onBlur={e => {
        const v = e.target.value.trim()
        if (!v) { toast('名前は空にできません', 'error'); e.target.value = value; return }
        if (v !== value) onCommit(v)
      }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
  )
}

function DeleteBtn({ onDelete, label }: { onDelete: () => unknown; label: string }) {
  const [armed, setArmed] = useState(false)
  return (
    <button className={clsx('btn btn-sm btn-ghost-danger', armed && 'is-armed')} onBlur={() => setArmed(false)}
      onClick={() => (armed ? onDelete() : setArmed(true))} aria-label="削除" title="削除">
      <Trash2 size={14} />{armed && label}
    </button>
  )
}

function AddRow({ placeholder, onAdd }: { placeholder: string; onAdd: (name: string) => unknown }) {
  const [v, setV] = useState('')
  return (
    <form className="srow srow-add" onSubmit={e => { e.preventDefault(); const n = v.trim(); if (n) { onAdd(n); setV('') } }}>
      <Plus size={15} className="muted" />
      <input className="grow" value={v} onChange={e => setV(e.target.value)} placeholder={placeholder} />
      <button className="btn btn-sm btn-quiet" disabled={!v.trim()}>追加</button>
    </form>
  )
}

const TERM_KEYS: (keyof Labels)[] = ['epic', 'story', 'task', 'sprint', 'acceptance', 'points', 'wip']
const TERM_HELP: Record<keyof Labels, string> = {
  epic: 'いちばん大きなまとまり', story: '中くらいのまとまり', task: '実際の作業',
  sprint: 'チームの作業期間の区切り', acceptance: 'チェックリストの見出し', points: '見積りの単位', wip: '同時に進めてよい件数の呼び名',
}
const PRESETS: { name: string; labels: Partial<Labels> }[] = [
  { name: 'アジャイル(既定)', labels: {} },
  { name: '一般的な言い方', labels: { epic: '大項目', story: '中項目', task: '作業', sprint: '期間', points: '工数', wip: '同時作業' } },
  { name: '受託開発向け', labels: { epic: '契約', story: '要件', task: '作業', acceptance: '検収条件' } },
]

/** 用語の置き換え。空欄にすると既定の表記に戻る(チーム全員に反映) */
function Terms({ x }: { x: Index }) {
  const cur = x.d.labels ?? {}
  const save = (l: Partial<Record<keyof Labels, string>>) => api('PUT', '/api/labels', l)
  return (
    <>
      <p className="hint">アジャイルの用語になじみのない人向けに、画面の表示名だけを置き換えます。データや動きは変わりません。空欄にすると既定の表記に戻ります。</p>
      <div className="term-presets">
        <span className="muted">まとめて設定:</span>
        {PRESETS.map(p => (
          <button key={p.name} className="btn btn-sm btn-quiet"
            onClick={() => save(Object.fromEntries(TERM_KEYS.map(k => [k, p.labels[k] ?? ''])))}>{p.name}</button>
        ))}
      </div>
      <div className="term-grid">
        {TERM_KEYS.map(k => (
          <label key={k} className="term">
            <span className="term-default">{DEFAULT_LABELS[k]}</span>
            <span className="term-arrow">→</span>
            <input defaultValue={cur[k] ?? ''} key={cur[k] ?? ''} placeholder={DEFAULT_LABELS[k]} maxLength={16}
              onBlur={e => { const v = e.target.value.trim(); if (v !== (cur[k] ?? '')) save({ [k]: v }) }}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
            <span className="term-help">{TERM_HELP[k]}</span>
          </label>
        ))}
      </div>
    </>
  )
}
