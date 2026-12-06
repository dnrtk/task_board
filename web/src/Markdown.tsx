import clsx from 'clsx'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { useMemo, useState } from 'react'

marked.setOptions({ gfm: true, breaks: true }) // 改行はそのまま改行として扱う

// リンクは別タブで開く(看板から離れないように)
DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer') }
})

/** Markdown を安全な HTML にする(スクリプト等は除去) */
export function renderMarkdown(src: string) {
  return DOMPurify.sanitize(marked.parse(src, { async: false }) as string, { FORBID_TAGS: ['style', 'form'], FORBID_ATTR: ['style'] })
}

export function Markdown({ src, className }: { src: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(src), [src])
  return <div className={clsx('md', className)} dangerouslySetInnerHTML={{ __html: html }} />
}

/**
 * 編集/プレビューを切り替えられる Markdown 入力欄。
 * 開いたときは、内容があればプレビュー、空なら編集から始める。プレビューのダブルクリックで編集へ。
 */
export function MarkdownField({ label, value, onChange, placeholder, rows = 5 }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number
}) {
  const [mode, setMode] = useState<'edit' | 'preview'>(() => (value.trim() ? 'preview' : 'edit'))
  const [focusEdit, setFocusEdit] = useState(false)
  return (
    <div className="mdf">
      <div className="mdf-head">
        <span className="select-label">{label}</span>
        <div className="mdf-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'edit'} className={clsx(mode === 'edit' && 'is-on')} onClick={() => setMode('edit')}>編集</button>
          <button type="button" role="tab" aria-selected={mode === 'preview'} className={clsx(mode === 'preview' && 'is-on')} onClick={() => setMode('preview')}>プレビュー</button>
        </div>
        {mode === 'edit' && <span className="mdf-hint">Markdown が使えます</span>}
      </div>
      {mode === 'edit'
        ? <textarea className="mdf-input" rows={rows} value={value} placeholder={placeholder} autoFocus={focusEdit}
          onChange={e => onChange(e.target.value)} />
        : (
          <div className="mdf-preview" onDoubleClick={() => { setFocusEdit(true); setMode('edit') }} title="ダブルクリックで編集">
            {value.trim() ? <Markdown src={value} /> : <p className="muted">まだ何も書かれていません。ダブルクリックで編集できます。</p>}
          </div>
        )}
    </div>
  )
}
