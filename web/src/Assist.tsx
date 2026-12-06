import clsx from 'clsx'
import { Check, ChevronRight, Loader2, RotateCcw, WandSparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  pickLLM, refreshLLMs, setPrefs, useLLMs, usePrefs,
  L, type SubtaskSugg, type Suggestion, type TaskType,
} from './store'
import { Select } from './ui'

export interface AssistDraft { title: string; type: TaskType; note: string; parentId: string; projectId: string }

/** 作業内容・完了条件をメモ用の Markdown にする */
export function noteSections(work: string[], acceptance: string[]) {
  const out: string[] = []
  if (work.length) out.push('## 作業内容', ...work.map(w => `- ${w}`))
  if (acceptance.length) out.push(...(out.length ? [''] : []), '## 完了条件', ...acceptance.map(a => `- [ ] ${a}`))
  return out.join('\n')
}

type Staged = SubtaskSugg & { on: boolean; open: boolean }

export function AssistBox({ draft, taskId, onApply, onStage, onOpenSettings }: {
  draft: AssistDraft; taskId?: string
  onApply: (work: string[], acceptance: string[]) => void
  onStage: (subs: SubtaskSugg[]) => void
  onOpenSettings: () => void
}) {
  const llms = useLLMs()
  const prefs = usePrefs()
  const [connId, setConnId] = useState('')
  const [instr, setInstr] = useState('')
  const [showInstr, setShowInstr] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [res, setRes] = useState<Suggestion | null>(null)
  const [subs, setSubs] = useState<Staged[]>([])
  const [workOn, setWorkOn] = useState<boolean[]>([])
  const [accOn, setAccOn] = useState<boolean[]>([])
  const [appended, setAppended] = useState(false)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => { refreshLLMs() }, [])
  useEffect(() => {
    if (llms?.length && !llms.some(c => c.id === connId)) setConnId(pickLLM(llms, prefs.llmId)?.id ?? '')
  }, [llms, prefs.llmId, connId])
  useEffect(() => () => abort.current?.abort(), [])
  useEffect(() => { onStage(subs.filter(s => s.on && s.title.trim()).map(({ on: _o, open: _p, ...s }) => s)) }, [subs]) // eslint-disable-line react-hooks/exhaustive-deps

  if (llms && llms.length === 0) {
    return (
      <section className="ai ai-empty">
        <WandSparkles size={16} />
        <span>AIによる分解・整理を使うには、接続先(社内LLMなど)を登録してください。</span>
        <button type="button" className="btn btn-sm btn-quiet" onClick={onOpenSettings}>設定を開く</button>
      </section>
    )
  }

  const run = async () => {
    if (loading) { abort.current?.abort(); return }
    if (!draft.title.trim()) { setError('先にタイトルを入力してください。'); return }
    setError(''); setLoading(true)
    const ac = new AbortController(); abort.current = ac
    try {
      const r = await fetch('/api/assist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
        body: JSON.stringify({ connectionId: connId, taskId, draft, instruction: instr }),
      })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`)
      const sg = body as Suggestion
      setRes(sg); setAppended(false)
      setWorkOn(sg.work.map(() => true)); setAccOn(sg.acceptance.map(() => true))
      setSubs(sg.subtasks.map(s => ({ ...s, on: true, open: false })))
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message)
    } finally {
      setLoading(false); abort.current = null
    }
  }

  const upd = (i: number, p: Partial<Staged>) => setSubs(l => l.map((s, j) => (j === i ? { ...s, ...p } : s)))
  const nOn = subs.filter(s => s.on).length
  const conn = llms?.find(c => c.id === connId)

  return (
    <section className={clsx('ai', res && 'has-result')}>
      <div className="ai-bar">
        <span className="ai-title"><WandSparkles size={16} />AIで整理</span>
        {llms && llms.length > 1 && (
          <Select value={connId} onChange={v => setConnId(v)} className="ai-conn"
            options={llms.map(c => [c.id, c.name + (c.default ? '(既定)' : '')] as [string, string])} />
        )}
        {llms && llms.length === 1 && <span className="ai-conn-name">{conn?.name}</span>}
        <span className="grow" />
        <button type="button" className={clsx('btn btn-sm btn-quiet', showInstr && 'is-on')} onClick={() => setShowInstr(v => !v)}>補足指示</button>
        <button type="button" className={clsx('btn btn-sm', loading ? 'btn-quiet' : 'btn-ai')} onClick={run} disabled={!connId}>
          {loading ? <><Loader2 size={14} className="spin" />キャンセル</> : res ? <><RotateCcw size={14} />作り直す</> : '提案を作成'}
        </button>
      </div>
      {showInstr && (
        <textarea className="ai-instr" rows={2} value={instr} onChange={e => setInstr(e.target.value)}
          placeholder="例: テストは別の子タスクにする / 2週間で終わる範囲に絞る" />
      )}
      {loading && <p className="ai-status">提案を作成しています。モデルによっては1分ほどかかります。</p>}
      {error && <p className="ai-error">{error}</p>}
      {conn && llms && llms.length > 1 && connId !== pickLLM(llms, prefs.llmId)?.id && !loading && !res && (
        <button type="button" className="ai-remember" onClick={() => setPrefs({ llmId: connId })}>この接続先をこのブラウザの既定にする</button>
      )}

      {res && !loading && (
        <div className="ai-result">
          {res.summary && <p className="ai-summary">{res.summary}</p>}

          {(res.work.length > 0 || res.acceptance.length > 0) && (
            <div className="ai-block">
              <CheckList title="このチケットの作業内容" items={res.work} on={workOn} setOn={setWorkOn} />
              <CheckList title={L.acceptance} items={res.acceptance} on={accOn} setOn={setAccOn} />
              <button type="button" className="btn btn-sm btn-quiet" disabled={appended}
                onClick={() => {
                  onApply(res.work.filter((_, i) => workOn[i]), res.acceptance.filter((_, i) => accOn[i]))
                  setAppended(true)
                }}>
                {appended ? <><Check size={14} />追加しました</> : `作業内容をメモに、${L.acceptance}をチェックリストに追加`}
              </button>
            </div>
          )}

          {subs.length > 0 && (
            <div className="ai-block">
              <div className="ai-block-head">子タスクの提案</div>
              <ul className="ai-subs">
                {subs.map((s, i) => (
                  <li key={i} className={clsx('ai-sub', !s.on && 'is-off')}>
                    <div className="ai-sub-row">
                      <input type="checkbox" checked={s.on} onChange={e => upd(i, { on: e.target.checked })} aria-label="作成する" />
                      <input className="ai-sub-title" value={s.title} onChange={e => upd(i, { title: e.target.value })} aria-label="タイトル" />
                      <button type="button" className="ai-sub-type" title="種別を切り替え"
                        onClick={() => upd(i, { type: s.type === 'story' ? 'task' : 'story' })}>{s.type === 'story' ? L.story : L.task}</button>
                      {s.points > 0 && <span className="chip">{s.points}{L.points}</span>}
                      {(s.work.length > 0 || s.acceptance.length > 0) && (
                        <button type="button" className="icon-btn" onClick={() => upd(i, { open: !s.open })} aria-expanded={s.open} aria-label="詳細">
                          <ChevronRight size={14} className={clsx('lane-chev', s.open && 'is-open')} />
                        </button>
                      )}
                    </div>
                    {s.open && (
                      <div className="ai-sub-detail">
                        {s.work.length > 0 && <><b>作業内容</b><ul>{s.work.map((w, k) => <li key={k}>{w}</li>)}</ul></>}
                        {s.acceptance.length > 0 && <><b>{L.acceptance}</b><ul>{s.acceptance.map((a, k) => <li key={k}>{a}</li>)}</ul></>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <p className="ai-note">
                {nOn > 0 ? `チェックした${nOn}件は、保存したときに子タスクとして作成します。作業内容はメモに、${L.acceptance}はチェックリストに入ります。` : '作成する子タスクはありません。'}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function CheckList({ title, items, on, setOn }: { title: string; items: string[]; on: boolean[]; setOn: (v: boolean[]) => void }) {
  if (!items.length) return null
  return (
    <div className="ai-check">
      <div className="ai-block-head">{title}</div>
      <ul>
        {items.map((t, i) => (
          <li key={i}>
            <label className={clsx(!on[i] && 'is-off')}>
              <input type="checkbox" checked={!!on[i]} onChange={e => setOn(on.map((v, j) => (j === i ? e.target.checked : v)))} />
              <span>{t}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}
