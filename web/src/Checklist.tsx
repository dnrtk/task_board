import clsx from 'clsx'
import { IndentDecrease, IndentIncrease, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { L, type CheckItem } from './store'

const MAX_DEPTH = 4
const newId = () => Math.random().toString(36).slice(2, 10)

/** i 番目の項目の配下(直後に続く、より深い項目)の終わり(排他) */
function subtreeEnd(items: CheckItem[], i: number) {
  let j = i + 1
  while (j < items.length && items[j].depth > items[i].depth) j++
  return j
}

/** 子を持つ項目は「子がすべて完了」なら完了にそろえる(下から順に) */
function settleParents(items: CheckItem[]) {
  const out = items.map(c => ({ ...c }))
  for (let i = out.length - 1; i >= 0; i--) {
    const end = subtreeEnd(out, i)
    const kids = out.slice(i + 1, end).filter(c => c.depth === out[i].depth + 1)
    if (kids.length) out[i].done = kids.every(k => k.done)
  }
  return out
}

/** 深さの整合(直前より2段以上深くしない) */
function fixDepths(items: CheckItem[]) {
  let prev = -1
  return items.map(c => { const d = Math.max(0, Math.min(c.depth, prev + 1, MAX_DEPTH)); prev = d; return d === c.depth ? c : { ...c, depth: d } })
}

/** 末端の項目だけで数えた進捗 */
export function checklistProgress(items: CheckItem[] | undefined) {
  if (!items?.length) return null
  const leaves = items.filter((c, i) => !(items[i + 1] && items[i + 1].depth > c.depth))
  return { done: leaves.filter(c => c.done).length, total: leaves.length }
}

export function Checklist({ items, onChange }: { items: CheckItem[]; onChange: (items: CheckItem[]) => void }) {
  const refs = useRef(new Map<string, HTMLInputElement>())
  const [focusId, setFocusId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const addRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!focusId) return
    const el = refs.current.get(focusId)
    if (el) { el.focus(); const n = el.value.length; el.setSelectionRange(n, n) }
    setFocusId(null)
  }, [focusId, items])

  const commit = (next: CheckItem[]) => onChange(settleParents(fixDepths(next)))

  const toggle = (i: number) => {
    const v = !items[i].done, end = subtreeEnd(items, i)
    commit(items.map((c, j) => (j >= i && j < end ? { ...c, done: v } : c))) // 配下もまとめて
  }
  const setText = (i: number, text: string) => onChange(items.map((c, j) => (j === i ? { ...c, text } : c)))
  const shift = (i: number, delta: number) => {
    const end = subtreeEnd(items, i)
    if (delta > 0 && (i === 0 || items[i].depth >= Math.min(items[i - 1].depth + 1, MAX_DEPTH))) return
    if (delta < 0 && items[i].depth === 0) return
    commit(items.map((c, j) => (j >= i && j < end ? { ...c, depth: c.depth + delta } : c)))
    setFocusId(items[i].id)
  }
  const remove = (i: number) => {
    const next = items.filter((_, j) => j !== i)
    commit(next)
    const f = next[i - 1] ?? next[i]; if (f) setFocusId(f.id)
  }
  const insertAfter = (i: number) => {
    const hasKids = !!items[i + 1] && items[i + 1].depth > items[i].depth
    const item = { id: newId(), text: '', done: false, depth: items[i].depth + (hasKids ? 1 : 0) } // 子がいれば先頭の子として
    const next = [...items.slice(0, i + 1), item, ...items.slice(i + 1)]
    onChange(next); setFocusId(item.id)
  }
  const add = () => {
    const t = draft.trim(); if (!t) return
    commit([...items, { id: newId(), text: t, done: false, depth: 0 }]); setDraft('')
  }

  const onKey = (i: number) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    const c = items[i]
    if (e.key === 'Enter') { e.preventDefault(); if (c.text.trim()) insertAfter(i); else addRef.current?.focus() }
    else if (e.key === 'Tab') { e.preventDefault(); shift(i, e.shiftKey ? -1 : 1) }
    else if (e.key === 'Backspace' && c.text === '') { e.preventDefault(); remove(i) }
    else if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); setFocusId(items[i - 1].id) }
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (items[i + 1]) setFocusId(items[i + 1].id); else addRef.current?.focus() }
  }

  return (
    <div className="checklist">
      <ul>
        {items.map((c, i) => {
          const hasKids = !!items[i + 1] && items[i + 1].depth > c.depth
          return (
            <li key={c.id} className={clsx('ck', c.done && 'is-done', hasKids && 'has-kids')} style={{ '--d': c.depth } as React.CSSProperties}>
              <input type="checkbox" checked={c.done} onChange={() => toggle(i)} aria-label={`${c.text} を完了にする`} />
              <input className="ck-text" value={c.text} ref={el => { if (el) refs.current.set(c.id, el); else refs.current.delete(c.id) }}
                onChange={e => setText(i, e.target.value)} onKeyDown={onKey(i)}
                onBlur={() => { if (!c.text.trim()) remove(i) }} />
              <span className="ck-tools">
                <button type="button" className="icon-btn" title="1段上げる(Shift+Tab)" disabled={c.depth === 0} onClick={() => shift(i, -1)}><IndentDecrease size={14} /></button>
                <button type="button" className="icon-btn" title="1段下げる(Tab)" disabled={i === 0 || c.depth > items[i - 1].depth} onClick={() => shift(i, 1)}><IndentIncrease size={14} /></button>
                <button type="button" className="icon-btn" title="削除" onClick={() => remove(i)}><X size={14} /></button>
              </span>
            </li>
          )
        })}
      </ul>
      <div className="ck-add">
        <Plus size={15} className="muted" />
        <input ref={addRef} value={draft} onChange={e => setDraft(e.target.value)} placeholder={`${L.acceptance}を追加して Enter`}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') { e.preventDefault(); add() }
            if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); setFocusId(items[items.length - 1].id) }
          }} />
      </div>
      {items.length > 1 && <p className="ck-hint">Tab / Shift+Tab で入れ子、Enter で次の行。親にチェックすると中の項目もまとめてチェックされます。</p>}
    </div>
  )
}
