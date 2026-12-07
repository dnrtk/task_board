import clsx from 'clsx'
import { ChevronDown, ChevronRight, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Member } from './store'
import { dismissToast, L, setPrefs, usePrefs, useToast } from './store'

export function Segmented<T extends string>({ value, options, onChange, size = 'md', label }: {
  value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; size?: 'sm' | 'md'; label?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={clsx('seg', size === 'sm' && 'seg-sm')}>
      {options.map(o => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} title={o.title}
          className={clsx('seg-item', o.value === value && 'is-on')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Select({ value, onChange, options, className, label }: {
  value: string; onChange: (v: string) => void; options: [string, string][]; className?: string; label?: string
}) {
  return (
    <label className={clsx('select', className)}>
      {label && <span className="select-label">{label}</span>}
      <span className="select-box">
        <select value={value} onChange={e => onChange(e.target.value)}>
          {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden />
      </span>
    </label>
  )
}

export function Avatar({ m, size = 22 }: { m: Member; size?: number }) {
  return (
    <span className="avatar" title={m.name} style={{ background: m.color, width: size, height: size, fontSize: size * 0.5 }}>
      {[...m.name][0]}
    </span>
  )
}

export function AvatarStack({ ms }: { ms: Member[] }) {
  if (!ms.length) return null
  return <span className="avatar-stack">{ms.map(m => <Avatar key={m.id} m={m} />)}</span>
}

/** デスクトップは右から(または中央に)、スマホは下から出るパネル。
 *  端をドラッグして幅を、中央表示では上下の端・四隅で高さも変えられる(ダブルクリックで標準に戻す) */
type Edge = { x?: 'l' | 'r'; y?: 't' | 'b' }
const EDGES: Record<string, Edge> = {
  l: { x: 'l' }, r: { x: 'r' }, t: { y: 't' }, b: { y: 'b' },
  tl: { x: 'l', y: 't' }, tr: { x: 'r', y: 't' }, bl: { x: 'l', y: 'b' }, br: { x: 'r', y: 'b' },
}
const CURSOR = { x: 'ew-resize', y: 'ns-resize', tl: 'nwse-resize', br: 'nwse-resize', tr: 'nesw-resize', bl: 'nesw-resize' } as const

export function Sheet({ open, onClose, title, children, footer, wide, variant = 'side', id }: {
  open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean
  variant?: 'side' | 'center'; id?: string
}) {
  const prefs = usePrefs()
  const key = id ? `${id}:${variant}` : ''
  const savedW = key ? prefs.sheetW?.[key] : undefined
  const savedH = key && variant === 'center' ? prefs.sheetH?.[key] : undefined
  const [live, setLive] = useState<{ w?: number; h?: number } | null>(null) // ドラッグ中の大きさ
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose])
  if (!open) return null

  const clampW = (w: number) => Math.round(Math.max(380, Math.min(w, window.innerWidth - 20)))
  const clampH = (h: number) => Math.round(Math.max(320, Math.min(h, window.innerHeight - 48)))
  const startResize = (name: string) => (e: React.PointerEvent) => {
    if (!ref.current || e.button !== 0) return
    e.preventDefault()
    const edge = EDGES[name]
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const x0 = e.clientX, y0 = e.clientY
    const r0 = ref.current.getBoundingClientRect()
    const k = variant === 'center' ? 2 : 1 // 中央表示は上下左右に対称に広がる
    let w = r0.width, h = r0.height
    document.body.classList.add('is-resizing')
    document.body.style.setProperty('--resize-cursor', CURSOR[name as keyof typeof CURSOR] ?? (edge.x ? CURSOR.x : CURSOR.y))
    const move = (ev: PointerEvent) => {
      if (edge.x) w = clampW(r0.width + (edge.x === 'l' ? x0 - ev.clientX : ev.clientX - x0) * k)
      if (edge.y) h = clampH(r0.height + (edge.y === 't' ? y0 - ev.clientY : ev.clientY - y0) * k)
      setLive({ w: edge.x ? w : undefined, h: edge.y ? h : undefined })
    }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      document.body.classList.remove('is-resizing')
      document.body.style.removeProperty('--resize-cursor')
      setLive(null)
      if (key) setPrefs({
        ...(edge.x ? { sheetW: { ...prefs.sheetW, [key]: w } } : {}),
        ...(edge.y ? { sheetH: { ...prefs.sheetH, [key]: h } } : {}),
      })
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  const reset = (name: string) => () => {
    if (!key) return
    const edge = EDGES[name], nw = { ...prefs.sheetW }, nh = { ...prefs.sheetH }
    if (edge.x) delete nw[key]
    if (edge.y) delete nh[key]
    setPrefs({ sheetW: nw, sheetH: nh })
  }
  const width = live?.w ?? savedW
  const height = live?.h ?? savedH
  const names = variant === 'center' ? Object.keys(EDGES) : ['l']
  return (
    <div className={clsx('sheet-root', variant === 'center' && 'sheet-root-center')}>
      <div className="sheet-scrim" onMouseDown={onClose} />
      <section ref={ref} className={clsx('sheet', wide && 'sheet-wide', variant === 'center' && 'sheet-center', width && 'is-sized', height && 'is-sized-h')}
        style={{ ...(width ? { width } : {}), ...(height ? { height } : {}) }} role="dialog" aria-modal="true">
        {names.map(n => (
          <div key={n} className={clsx('sheet-resize', `sheet-resize-${n}`)} onPointerDown={startResize(n)} onDoubleClick={reset(n)}
            title={`ドラッグで${n.length === 2 ? '大きさ' : EDGES[n].x ? '幅' : '高さ'}を変更(ダブルクリックで元に戻す)`} aria-hidden />
        ))}
        <header className="sheet-head">
          <div className="sheet-title">{title}</div>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる"><X size={18} /></button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer && <footer className="sheet-foot">{footer}</footer>}
      </section>
    </div>
  )
}

export function Toaster() {
  const t = useToast()
  return (
    <div className="toast-wrap" aria-live="polite">
      {t && (
        <div key={t.id} className={clsx('toast', t.tone === 'error' && 'toast-error')}>
          <span>{t.text}</span>
          {t.actions.map(a => <button key={a.label} className="toast-action" onClick={() => { a.run(); dismissToast() }}>{a.label}</button>)}
        </div>
      )}
    </div>
  )
}

/** WIP を小さなマスで表す。上限なしなら件数だけ */
export function WipMeter({ n, wip }: { n: number; wip: number }) {
  if (!wip) return <span className="wip-count">{n}</span>
  const state = n > wip ? 'over' : n === wip ? 'full' : 'ok'
  const cells = Math.max(wip, n)
  return (
    <span className={clsx('wip', `wip-${state}`)} title={`${L.wip} ${n} / ${wip}`}>
      <span className="wip-cells" aria-hidden>
        {Array.from({ length: cells }, (_, i) => <i key={i} className={clsx(i < n && 'on', i >= wip && 'extra')} />)}
      </span>
      <span className="wip-count">{n}<span className="wip-max">/{wip}</span></span>
    </span>
  )
}

/** 見出しをクリックで開閉する欄。summary は閉じているときも見出しに出す要約 */
export function Accordion({ id, title, summary, open, onToggle, extra, children }: {
  id: string; title: string; summary?: ReactNode; open: boolean; onToggle: (id: string) => void
  extra?: ReactNode; children: ReactNode
}) {
  return (
    <section className={clsx('acc', open && 'is-open')}>
      <div className="acc-head">
        <button type="button" className="acc-btn" onClick={() => onToggle(id)} aria-expanded={open} aria-controls={`acc-${id}`}>
          <ChevronRight size={15} className={clsx('lane-chev', open && 'is-open')} />
          <span className="acc-title">{title}</span>
          {summary !== undefined && <span className="acc-summary">{summary}</span>}
        </button>
        {open && extra && <div className="acc-extra">{extra}</div>}
      </div>
      {open && <div className="acc-body" id={`acc-${id}`}>{children}</div>}
    </section>
  )
}

export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  )
}
