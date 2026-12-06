import { Send } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Index } from './model'
import { assignNotifyStore, notifyStore, toast, useAssignNotify, usePrefs } from './store'
import { Avatar, Sheet } from './ui'

const QUICK = ['レビューお願いします', '引き継ぎをお願いします', '確認をお願いします']

/** 担当が変わったときに Teams へ投稿するか確認するダイアログ(コメントを添えられる) */
export function AssignNotify({ x }: { x: Index }) {
  const req = useAssignNotify()
  const prefs = usePrefs()
  const [comment, setComment] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { setComment(''); setErr(''); setSending(false) }, [req])
  if (!req) return null

  const t = x.task.get(req.taskId)
  const close = () => assignNotifyStore.set(null)
  if (!t) return null
  const added = req.added.map(id => x.mem.get(id)).filter(Boolean) as NonNullable<ReturnType<typeof x.mem.get>>[]
  const removed = req.removed.map(id => x.mem.get(id)).filter(Boolean) as typeof added
  const noAddr = added.filter(m => !m.teamsId)
  const conf = notifyStore.get()
  const prj = x.prj.get(t.projectId)
  const where = prj && conf?.projects.includes(prj.id) ? `プロジェクト「${prj.name}」のチャネル` : 'チームの既定のチャネル'

  const send = async () => {
    setSending(true); setErr('')
    try {
      const r = await fetch(`/api/tasks/${t.id}/notify-assign`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          added: req.added, removed: req.removed, comment: comment.trim(), actorId: prefs.me,
          origin: location.origin + location.pathname,
        }),
      })
      const b = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(b.error || `HTTP ${r.status}`); return }
      toast('Teams に投稿しました')
      close()
    } catch (e) {
      setErr(`送信できませんでした: ${(e as Error).message}`)
    } finally { setSending(false) }
  }

  return (
    <Sheet open onClose={close} variant="center" id="assign-notify" title={<><Send size={15} />Teams に担当変更を知らせますか?</>}
      footer={<>
        <span className="grow" />
        <button className="btn btn-quiet" onClick={close}>送らない</button>
        <button className="btn btn-primary" onClick={send} disabled={sending}><Send size={15} />{sending ? '送信中…' : 'Teams に投稿'}</button>
      </>}>
      <div className="anotify" onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send() }}>
        <p className="anotify-title">{t.title}</p>
        <dl className="anotify-dl">
          <dt>新しい担当</dt>
          <dd className="anotify-people">{added.map(m => <span key={m.id} className="person is-on"><Avatar m={m} size={20} />{m.name}</span>)}</dd>
          {removed.length > 0 && <><dt>外れた人</dt><dd className="anotify-people">{removed.map(m => <span key={m.id} className="person"><Avatar m={m} size={20} />{m.name}</span>)}</dd></>}
          <dt>投稿先</dt><dd>{where}</dd>
        </dl>
        {noAddr.length > 0 && (
          <p className="anotify-warn" role="note">
            ⚠ {noAddr.map(m => m.name).join('、')} さんは Teams のアドレスが未登録のため、メンションされず名前だけが載ります(設定 → メンバー で登録できます)。
          </p>
        )}
        <label className="input"><span className="select-label">ひとこと(任意)</span>
          <textarea rows={3} value={comment} maxLength={2000} autoFocus onChange={e => setComment(e.target.value)}
            placeholder="例: レビューお願いします。観点は○○です" /></label>
        <div className="anotify-quick">
          {QUICK.map(q => <button key={q} type="button" className="btn btn-sm btn-quiet" onClick={() => setComment(q)}>{q}</button>)}
        </div>
        <p className="hint">チケットへのリンク・概要・担当の変更内容が自動で載ります。Ctrl+Enter でも投稿できます。</p>
        {err && <p className="ai-error" role="alert">{err}</p>}
      </div>
    </Sheet>
  )
}
