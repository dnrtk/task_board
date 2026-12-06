import clsx from 'clsx'
import { Pencil, Plus, Star, Trash2, Zap } from 'lucide-react'
import { useState } from 'react'
import { api, refreshLLMs, useLLMs, type LLMConn } from './store'
import { Segmented } from './ui'

const TYPE_NAME = { openai: 'OpenAI互換', azure: 'Azure OpenAI', anthropic: 'Anthropic' } as const
const URL_HINT = {
  openai: 'http://llm-server:8000/v1(vLLM / Ollama / LM Studio など)',
  azure: 'https://<リソース名>.openai.azure.com',
  anthropic: '空欄で https://api.anthropic.com',
} as const

type Form = Omit<LLMConn, 'id' | 'hasKey'> & { apiKey: string; clearKey: boolean }
const empty: Form = { name: '', type: 'openai', baseUrl: '', model: '', apiVersion: '', jsonMode: true, timeoutSec: 120, default: false, apiKey: '', clearKey: false }

/** チーム共通の AI 接続先 */
export function LlmSettings() {
  const llms = useLLMs()
  const [editing, setEditing] = useState<string | null>(null) // id | 'new'
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string } | 'running'>>({})

  const test = async (id: string) => {
    setTests(t => ({ ...t, [id]: 'running' }))
    const r = await fetch(`/api/llm/${id}/test`, { method: 'POST' })
    const b = await r.json().catch(() => ({}))
    setTests(t => ({ ...t, [id]: r.ok ? { ok: true, text: `接続できました(${b.ms}ms)` } : { ok: false, text: b.error || `HTTP ${r.status}` } }))
  }

  return (
    <>
      <p className="hint">タスクの分解や完了条件の提案に使います。APIキーはサーバーにだけ保存され、画面には表示されません。</p>
      {llms?.map(c => editing === c.id
        ? <LlmForm key={c.id} conn={c} onDone={() => setEditing(null)} />
        : (
          <div key={c.id} className="llm-row">
            <div className="llm-main">
              <div className="llm-name">
                {c.name}
                {c.default && <span className="llm-default"><Star size={11} />既定</span>}
              </div>
              <div className="llm-sub">{TYPE_NAME[c.type]}・{c.model}{c.hasKey ? '' : '・キーなし'}</div>
              {tests[c.id] && tests[c.id] !== 'running' && (
                <div className={clsx('llm-test', (tests[c.id] as { ok: boolean }).ok ? 'is-ok' : 'is-ng')}>{(tests[c.id] as { text: string }).text}</div>
              )}
            </div>
            <button className="btn btn-sm btn-quiet" onClick={() => test(c.id)} disabled={tests[c.id] === 'running'}>
              <Zap size={14} />{tests[c.id] === 'running' ? 'テスト中…' : '接続テスト'}
            </button>
            {!c.default && <button className="btn btn-sm btn-quiet" onClick={() => api('PATCH', `/api/llm/${c.id}`, { default: true }).then(refreshLLMs)}>既定にする</button>}
            <button className="icon-btn" onClick={() => setEditing(c.id)} aria-label="編集"><Pencil size={14} /></button>
            <DeleteLLM id={c.id} />
          </div>
        ))}
      {editing === 'new'
        ? <LlmForm onDone={() => setEditing(null)} />
        : <button className="btn btn-sm btn-quiet llm-add" onClick={() => setEditing('new')}><Plus size={15} />接続先を追加</button>}
    </>
  )
}

function DeleteLLM({ id }: { id: string }) {
  const [armed, setArmed] = useState(false)
  return (
    <button className={clsx('btn btn-sm btn-ghost-danger', armed && 'is-armed')} onBlur={() => setArmed(false)} aria-label="削除"
      onClick={() => (armed ? api('DELETE', `/api/llm/${id}`).then(refreshLLMs) : setArmed(true))}>
      <Trash2 size={14} />{armed && '削除する'}
    </button>
  )
}

function LlmForm({ conn, onDone }: { conn?: LLMConn; onDone: () => void }) {
  const [f, setF] = useState<Form>(() => (conn ? { ...empty, ...conn, apiVersion: conn.apiVersion ?? '', apiKey: '', clearKey: false } : empty))
  const [err, setErr] = useState('')
  const set = (p: Partial<Form>) => setF(v => ({ ...v, ...p }))
  const save = async () => {
    setErr('')
    const r = await fetch(conn ? `/api/llm/${conn.id}` : '/api/llm', {
      method: conn ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f),
    })
    if (!r.ok) { const b = await r.json().catch(() => ({})); setErr(b.error || `HTTP ${r.status}`); return }
    await refreshLLMs(); onDone()
  }
  return (
    <form className="llm-form" onSubmit={e => { e.preventDefault(); save() }}>
      <label className="input"><span className="select-label">表示名</span>
        <input value={f.name} onChange={e => set({ name: e.target.value })} placeholder="例: 社内vLLM(Qwen3)" autoFocus /></label>
      <div className="field"><span className="field-label">種類</span>
        <Segmented size="sm" value={f.type} onChange={v => set({ type: v })} label="種類"
          options={(['openai', 'azure', 'anthropic'] as const).map(t => ({ value: t, label: TYPE_NAME[t] }))} /></div>
      <label className="input"><span className="select-label">ベースURL</span>
        <input value={f.baseUrl} onChange={e => set({ baseUrl: e.target.value })} placeholder={URL_HINT[f.type]} /></label>
      <div className="llm-form-grid">
        <label className="input"><span className="select-label">{f.type === 'azure' ? 'デプロイ名' : 'モデル'}</span>
          <input value={f.model} onChange={e => set({ model: e.target.value })} placeholder={f.type === 'anthropic' ? 'claude-…' : '例: qwen3-32b'} /></label>
        {f.type === 'azure'
          ? <label className="input"><span className="select-label">APIバージョン</span>
            <input value={f.apiVersion} onChange={e => set({ apiVersion: e.target.value })} placeholder="2024-10-21" /></label>
          : <label className="input"><span className="select-label">タイムアウト(秒)</span>
            <input type="number" min={10} value={f.timeoutSec} onChange={e => set({ timeoutSec: parseInt(e.target.value, 10) || 120 })} /></label>}
      </div>
      <label className="input"><span className="select-label">APIキー</span>
        <input type="password" autoComplete="new-password" value={f.apiKey} onChange={e => set({ apiKey: e.target.value })}
          placeholder={conn?.hasKey ? '設定済み(変更するときだけ入力)' : '不要なら空欄'} /></label>
      <div className="llm-checks">
        {conn?.hasKey && <label><input type="checkbox" checked={f.clearKey} onChange={e => set({ clearKey: e.target.checked })} />保存済みのキーを削除</label>}
        {f.type !== 'anthropic' && (
          <label title="非対応のサーバーでは自動で外して再試行します">
            <input type="checkbox" checked={f.jsonMode} onChange={e => set({ jsonMode: e.target.checked })} />JSONモードで応答させる
          </label>
        )}
        <label><input type="checkbox" checked={f.default} onChange={e => set({ default: e.target.checked })} />チームの既定にする</label>
      </div>
      {err && <p className="ai-error">{err}</p>}
      <div className="llm-form-foot">
        <button type="button" className="btn btn-sm btn-quiet" onClick={onDone}>キャンセル</button>
        <button className="btn btn-sm btn-primary">{conn ? '保存' : '追加'}</button>
      </div>
    </form>
  )
}
