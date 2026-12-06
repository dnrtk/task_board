import clsx from 'clsx'
import { Pencil, Trash2, Zap } from 'lucide-react'
import { useState } from 'react'
import type { Index } from './model'
import { notifyStore, refreshNotify, toast, useNotify, type NotifyConf } from './store'

const DEFAULT = '_default'
type TestState = { ok: boolean; text: string } | 'running'

async function call(method: string, path: string, body?: unknown): Promise<string | null> {
  const r = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const b = await r.json().catch(() => ({}))
  if (!r.ok) return b.error || `HTTP ${r.status}`
  notifyStore.set(b as NotifyConf)
  return null
}

/** チーム共通の Teams 通知の設定(投稿先の Webhook URL と看板の URL) */
export function NotifySettings({ x }: { x: Index }) {
  const conf = useNotify()
  const [tests, setTests] = useState<Record<string, TestState>>({})
  if (!conf) return <p className="hint">読み込み中…</p>

  const test = async (target: string) => {
    setTests(t => ({ ...t, [target]: 'running' }))
    const r = await fetch(`/api/notify/webhooks/${target}/test`, { method: 'POST' })
    const b = await r.json().catch(() => ({}))
    setTests(t => ({ ...t, [target]: r.ok ? { ok: true, text: `投稿しました(${b.ms}ms)。チャネルを確認してください` } : { ok: false, text: b.error || `HTTP ${r.status}` } }))
  }
  const projects = x.d.projects.filter(p => !p.archived || conf.projects.includes(p.id))

  return (
    <>
      <p className="hint">
        担当を変えて保存したときに、Teams のチャネルへ新しい担当者をメンションして知らせます。
        投稿先は Teams の「ワークフロー」で「Webhook 要求を受信したらチャネルに投稿する」を作成し、表示された URL を貼り付けてください。
        URL はサーバーにだけ保存され、画面には表示されません。
      </p>
      <HookRow label="チームの既定" sub="プロジェクトに投稿先がないときはここへ投稿します" target={DEFAULT}
        set={conf.hasDefault} test={tests[DEFAULT]} onTest={() => test(DEFAULT)} />
      {projects.map(p => (
        <HookRow key={p.id} label={p.name} color={p.color} target={p.id} set={conf.projects.includes(p.id)}
          sub={conf.projects.includes(p.id) ? 'このプロジェクト専用のチャネル' : conf.hasDefault ? 'チームの既定へ投稿' : '投稿先なし(通知しません)'}
          test={tests[p.id]} onTest={() => test(p.id)} />
      ))}
      <BaseUrl value={conf.baseUrl} />
    </>
  )
}

function HookRow({ label, sub, color, target, set, test, onTest }: {
  label: string; sub: string; color?: string; target: string; set: boolean; test?: TestState; onTest: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [url, setUrl] = useState('')
  const [err, setErr] = useState('')
  const [armed, setArmed] = useState(false)
  const save = async () => {
    const e = await call('PUT', `/api/notify/webhooks/${target}`, { url: url.trim() })
    if (e) { setErr(e); return }
    setEditing(false); setUrl(''); setErr(''); toast(`「${label}」の投稿先を保存しました`)
  }
  const remove = async () => {
    if (!armed) { setArmed(true); return }
    const e = await call('DELETE', `/api/notify/webhooks/${target}`)
    if (e) toast(e, 'error'); else refreshNotify()
  }
  return (
    <div className="llm-row notify-row">
      <div className="llm-main">
        <div className="llm-name">
          {color && <span className="notify-dot" style={{ background: color }} aria-hidden />}
          {label}
          <span className={clsx('notify-state', set && 'is-set')}>{set ? '設定済み' : '未設定'}</span>
        </div>
        <div className="llm-sub">{sub}</div>
        {test && test !== 'running' && <div className={clsx('llm-test', test.ok ? 'is-ok' : 'is-ng')}>{test.ok ? '✓ ' : '✕ '}{test.text}</div>}
        {editing && (
          <form className="notify-form" onSubmit={e => { e.preventDefault(); save() }}>
            <input type="password" autoComplete="off" autoFocus value={url} onChange={e => setUrl(e.target.value)}
              placeholder="https://….logic.azure.com/… または https://….powerplatform.com/…" aria-label={`${label} の Webhook URL`} />
            <button type="button" className="btn btn-sm btn-quiet" onClick={() => { setEditing(false); setUrl(''); setErr('') }}>キャンセル</button>
            <button className="btn btn-sm btn-primary" disabled={!url.trim()}>保存</button>
            {err && <p className="ai-error">{err}</p>}
          </form>
        )}
      </div>
      {!editing && <>
        {set && <button className="btn btn-sm btn-quiet" onClick={onTest} disabled={test === 'running'}><Zap size={14} />{test === 'running' ? '送信中…' : 'テスト投稿'}</button>}
        <button className="btn btn-sm btn-quiet" onClick={() => setEditing(true)}><Pencil size={14} />{set ? '変更' : '設定'}</button>
        {set && (
          <button className={clsx('btn btn-sm btn-ghost-danger', armed && 'is-armed')} onBlur={() => setArmed(false)} onClick={remove} aria-label="投稿先を削除">
            <Trash2 size={14} />{armed && '削除する'}
          </button>
        )}
      </>}
    </div>
  )
}

function BaseUrl({ value }: { value: string }) {
  const [err, setErr] = useState('')
  return (
    <label className="input notify-base">
      <span className="select-label">看板の URL(チケットへのリンクに使います)</span>
      <input defaultValue={value} key={value} placeholder={`空欄ならブラウザで開いている URL(いまは ${location.origin})`}
        onBlur={async e => {
          const v = e.target.value.trim()
          if (v === value) return
          const er = await call('PATCH', '/api/notify', { baseUrl: v })
          setErr(er ?? '')
          if (!er) toast('看板の URL を保存しました')
        }}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      <span className="hint">localhost で開く人がいる場合などは、全員が開ける URL(例 http://taskboard.example.local:8080)を指定してください。</span>
      {err && <span className="ai-error">{err}</span>}
    </label>
  )
}
