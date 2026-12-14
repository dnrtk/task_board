import clsx from 'clsx'
import { ChevronRight, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Index } from './model'
import { api, toast, type ReportPrompt } from './store'
import { Select } from './ui'

const UNIT_OPTS: [string, string][] = [['week', '週'], ['month', '月'], ['quarter', '四半期'], ['', '指定なし']]

/** 活動報告のプロンプト(チーム共通)。活動データはサーバーが後ろに自動で付ける */
export function ReportPromptSettings({ x }: { x: Index }) {
  const prompts = x.d.reportPrompts ?? []
  const [defaults, setDefaults] = useState<ReportPrompt[]>([])
  const [openId, setOpenId] = useState('')
  useEffect(() => { fetch('/api/report/defaults').then(r => (r.ok ? r.json() : [])).then(setDefaults).catch(() => {}) }, [])

  const add = async () => {
    const base = defaults[0]
    const p = await api<ReportPrompt>('POST', '/api/report-prompts', {
      name: `新しいテンプレート${prompts.length + 1}`, unit: '', prompt: base?.prompt ?? '活動データをもとに、報告書を Markdown で作成してください。',
    })
    setOpenId(p.id)
  }
  const missing = defaults.filter(d => !prompts.some(p => p.name === d.name))

  return (
    <>
      <p className="hint">
        報告画面の「テンプレート」で選ぶ指示文です。出力の要点や見出しの構成をここで調整できます。
        期間・対象・活動データ(完了・状態が進んだ・新規・進行中・期限超過・今後の予定のタスクと、Epic の進み具合)は、この指示の後ろに自動で付けて AI に渡します。
        「期間の単位」を合わせておくと、報告画面で週・月・四半期を切り替えたときに自動で選ばれます。
      </p>
      {prompts.map(p => (
        <PromptRow key={p.id} p={p} open={openId === p.id} onToggle={() => setOpenId(openId === p.id ? '' : p.id)}
          initial={defaults.find(d => d.unit === p.unit && p.unit !== '') ?? defaults.find(d => d.name === p.name)} />
      ))}
      <div className="rp-foot">
        <button className="btn btn-sm btn-quiet" onClick={add}><Plus size={15} />テンプレートを追加</button>
        {missing.length > 0 && (
          <button className="btn btn-sm btn-quiet" title="消してしまった初期のテンプレートを追加し直します"
            onClick={async () => { for (const d of missing) await api('POST', '/api/report-prompts', { ...d, id: '' }); toast(`${missing.length}件追加しました`) }}>
            <RotateCcw size={14} />初期のテンプレートを追加({missing.map(d => d.name).join('・')})
          </button>
        )}
      </div>
    </>
  )
}

function PromptRow({ p, open, onToggle, initial }: { p: ReportPrompt; open: boolean; onToggle: () => void; initial?: ReportPrompt }) {
  const [draft, setDraft] = useState(p.prompt)
  const [armed, setArmed] = useState(false)
  useEffect(() => { setDraft(p.prompt) }, [p.prompt])
  const dirty = draft.trim() !== p.prompt
  const save = (patch: Partial<ReportPrompt>) => api('PATCH', `/api/report-prompts/${p.id}`, patch).then(() => true, () => false)
  const unitName = UNIT_OPTS.find(([v]) => v === p.unit)?.[1] ?? ''

  return (
    <div className={clsx('rp', open && 'is-open')}>
      <div className="srow">
        <button type="button" className="icon-btn" onClick={onToggle} aria-expanded={open} aria-label={open ? '閉じる' : 'プロンプトを編集'}>
          <ChevronRight size={15} className={clsx('lane-chev', open && 'is-open')} />
        </button>
        <input className="grow" defaultValue={p.name} key={p.name} aria-label="テンプレート名"
          onBlur={e => {
            const v = e.target.value.trim()
            if (!v) { toast('名前は空にできません', 'error'); e.target.value = p.name; return }
            if (v !== p.name) save({ name: v })
          }}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
        <Select label="期間の単位" value={p.unit} onChange={v => save({ unit: v as ReportPrompt['unit'] })} options={UNIT_OPTS} className="rp-unit" />
        {!open && <span className="rp-sum muted" title={p.prompt}>{p.prompt.split('\n')[0]}</span>}
        <button className={clsx('btn btn-sm btn-ghost-danger', armed && 'is-armed')} onBlur={() => setArmed(false)} aria-label="削除" title="削除"
          onClick={() => (armed ? api('DELETE', `/api/report-prompts/${p.id}`).catch(() => {}) : setArmed(true))}>
          <Trash2 size={14} />{armed && '削除する'}
        </button>
      </div>
      {open && (
        <div className="rp-edit">
          <textarea className="mdf-input rp-text" rows={16} value={draft} onChange={e => setDraft(e.target.value)} spellCheck={false}
            aria-label={`${p.name}(${unitName})のプロンプト`} />
          <div className="rp-edit-foot">
            <span className="muted">{[...draft].length.toLocaleString()} 文字</span>
            <span className="grow" />
            {initial && draft.trim() !== initial.prompt && (
              <button className="btn btn-sm btn-quiet" onClick={() => setDraft(initial.prompt)} title={`「${initial.name}」の初期の文面を入れます(保存するまで反映されません)`}>
                <RotateCcw size={14} />初期の文面に戻す
              </button>
            )}
            <button className="btn btn-sm btn-quiet" disabled={!dirty} onClick={() => setDraft(p.prompt)}>元に戻す</button>
            <button className="btn btn-sm btn-primary" disabled={!dirty || !draft.trim()}
              onClick={async () => { if (await save({ prompt: draft })) toast('プロンプトを保存しました') }}>保存</button>
          </div>
        </div>
      )}
    </div>
  )
}
