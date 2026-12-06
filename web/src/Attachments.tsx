import clsx from 'clsx'
import { FileText, Paperclip, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { refresh, toast, type Attachment } from './store'

export const fmtSize = (n: number) => (n < 1024 ? `${n}B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)}KB` : `${(n / (1 << 20)).toFixed(1)}MB`)
const isImage = (t: string) => /^image\/(png|jpeg|gif|webp)$/.test(t)

/** ファイルをアップロードする(複数可) */
export async function uploadFiles(taskId: string, files: File[]) {
  const fd = new FormData()
  for (const f of files) fd.append('file', f, f.name || `screenshot-${Date.now()}.png`)
  const r = await fetch(`/api/tasks/${taskId}/attachments`, { method: 'POST', body: fd })
  if (!r.ok) {
    const b = await r.json().catch(() => ({}))
    toast(b.error || `アップロードに失敗しました(HTTP ${r.status})`, 'error')
    throw new Error('upload')
  }
  await refresh()
}

/** クリップボードの画像(スクショ)に名前を付ける */
export function namePasted(f: File) {
  if (f.name && f.name !== 'image.png') return f
  const d = new Date(), p = (n: number) => String(n).padStart(2, '0')
  const ext = f.type.split('/')[1] || 'png'
  return new File([f], `スクリーンショット ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}.${ext}`, { type: f.type })
}

/**
 * 添付欄。taskId があればすぐアップロード、なければ(新規作成中)pending に溜めて作成時にまとめて送る。
 */
export function Attachments({ taskId, items, pending, setPending }: {
  taskId?: string; items: Attachment[]; pending: File[]; setPending: (f: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [armed, setArmed] = useState('')

  const addFiles = async (files: File[]) => {
    if (!files.length) return
    if (!taskId) { setPending([...pending, ...files]); return }
    setBusy(true)
    try { await uploadFiles(taskId, files) } catch { /* toast 済み */ } finally { setBusy(false) }
  }
  const del = async (a: Attachment) => {
    if (armed !== a.id) { setArmed(a.id); return }
    await fetch(`/api/tasks/${taskId}/attachments/${a.id}`, { method: 'DELETE' })
    setArmed(''); await refresh()
  }

  const list: { key: string; name: string; size: number; type: string; url?: string; att?: Attachment; file?: File }[] = [
    ...items.map(a => ({ key: a.id, name: a.name, size: a.size, type: a.type, url: `/files/${taskId}/${a.id}`, att: a })),
    ...pending.map((f, i) => ({ key: `p${i}`, name: f.name, size: f.size, type: f.type, url: isImage(f.type) ? URL.createObjectURL(f) : undefined, file: f })),
  ]

  return (
    <div className={clsx('attach', over && 'is-over')}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={e => { e.preventDefault(); setOver(false); addFiles([...e.dataTransfer.files]) }}>
      {list.length > 0 && (
        <ul className="attach-list">
          {list.map(a => (
            <li key={a.key} className={clsx('att', isImage(a.type) && 'is-image', a.file && 'is-pending')}>
              <a href={a.att ? a.url : undefined} target="_blank" rel="noreferrer" className="att-main" title={a.name}>
                {isImage(a.type) && a.url ? <img src={a.url} alt="" loading="lazy" /> : <span className="att-icon"><FileText size={20} /></span>}
                <span className="att-name">{a.name}</span>
                <span className="att-size">{a.file ? '作成時にアップロード' : fmtSize(a.size)}</span>
              </a>
              <button type="button" className={clsx('att-del', armed === a.key && 'is-armed')} title="削除" onBlur={() => setArmed('')}
                onClick={() => (a.att ? del(a.att) : setPending(pending.filter(p => p !== a.file)))}>
                <Trash2 size={13} />{armed === a.key && '削除'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="attach-drop">
        {busy ? <span>アップロード中…</span> : <>
          <Paperclip size={15} />
          <span>ここにファイルをドロップ、または <b>Ctrl+V</b> でスクショを貼り付け</span>
          <button type="button" className="btn btn-sm btn-quiet" onClick={() => input.current?.click()}><Upload size={14} />ファイルを選ぶ</button>
        </>}
        <input ref={input} type="file" multiple hidden onChange={e => { addFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
      </div>
    </div>
  )
}
