import clsx from 'clsx'
import { ChevronLeft, ChevronRight, ClipboardCopy, Download, FileText, Loader2, RotateCcw, WandSparkles } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { MarkdownField } from './Markdown'
import type { Index } from './model'
import { L, pickLLM, refreshLLMs, setPrefs, toast, useLLMs, usePrefs, type ReportUnit } from './store'
import { Segmented, Select, Sheet } from './ui'

type Unit = ReportUnit | 'custom'
interface Counts { done: number; donePoints: number; progressed: number; created: number; ongoing: number; overdue: number; upcoming: number }
interface Preview { counts: Counts; text: string }

// ---- 期間の計算(週は月曜はじまり、四半期は 1・4・7・10 月はじまり) ----
const pad = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parse = (s: string) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const WD = ['日', '月', '火', '水', '木', '金', '土']

function periodOf(unit: ReportUnit, base: Date): [string, string] {
  const y = base.getFullYear(), m = base.getMonth()
  switch (unit) {
    case 'week': { const s = addDays(base, -((base.getDay() + 6) % 7)); return [iso(s), iso(addDays(s, 6))] }
    case 'month': return [iso(new Date(y, m, 1)), iso(new Date(y, m + 1, 0))]
    case 'quarter': { const q = m - (m % 3); return [iso(new Date(y, q, 1)), iso(new Date(y, q + 3, 0))] }
  }
}
function shiftPeriod(unit: ReportUnit, from: string, n: number): [string, string] {
  const d = parse(from)
  if (unit === 'week') return periodOf(unit, addDays(d, 7 * n))
  return periodOf(unit, new Date(d.getFullYear(), d.getMonth() + (unit === 'month' ? n : 3 * n), 1))
}
/** 今の期間を 0 として、何期間ずれているか */
function offsetOf(unit: ReportUnit, from: string) {
  const [cur] = periodOf(unit, new Date())
  const a = parse(from), b = parse(cur)
  if (unit === 'week') return Math.round((a.getTime() - b.getTime()) / (7 * 86400000))
  const months = (a.getFullYear() - b.getFullYear()) * 12 + a.getMonth() - b.getMonth()
  return unit === 'month' ? months : Math.round(months / 3)
}
const REL: Record<ReportUnit, { cur: string; prev: string; next: string; ago: (n: number) => string }> = {
  week: { cur: '今週', prev: '先週', next: '来週', ago: n => `${n}週前` },
  month: { cur: '今月', prev: '先月', next: '来月', ago: n => `${n}か月前` },
  quarter: { cur: '今の四半期', prev: '前の四半期', next: '次の四半期', ago: n => `${n}四半期前` },
}
function relName(unit: ReportUnit, n: number) {
  const r = REL[unit]
  return n === 0 ? r.cur : n === -1 ? r.prev : n === 1 ? r.next : n < 0 ? r.ago(-n) : ''
}
function rangeLabel(unit: Unit, from: string, to: string) {
  const a = parse(from), b = parse(to), thisYear = new Date().getFullYear()
  const day = (d: Date, withYear: boolean) => `${withYear ? `${d.getFullYear()}/` : ''}${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`
  switch (unit) {
    case 'month': return `${a.getFullYear()}年${a.getMonth() + 1}月`
    case 'quarter': return `${a.getFullYear()}年${a.getMonth() + 1}〜${b.getMonth() + 1}月`
    default: {
      const y = a.getFullYear() !== thisYear || b.getFullYear() !== thisYear
      return `${day(a, y)} 〜 ${day(b, y && a.getFullYear() !== b.getFullYear())}`
    }
  }
}
const daysOf = (from: string, to: string) => Math.round((parse(to).getTime() - parse(from).getTime()) / 86400000) + 1

/** http(社内サーバー)では navigator.clipboard が使えないため、選択してコピーする方法にも対応する */
async function copyText(text: string) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true }
  } catch { /* 下の方法で試す */ }
  const ta = document.createElement('textarea')
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
  document.body.appendChild(ta); ta.select()
  const ok = document.execCommand('copy')
  ta.remove()
  return ok
}
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ReportSheet({ open, onClose, x, onOpenSettings }: { open: boolean; onClose: () => void; x: Index; onOpenSettings: (section: string) => void }) {
  if (!open) return null
  return <ReportBody onClose={onClose} x={x} onOpenSettings={onOpenSettings} />
}

function ReportBody({ onClose, x, onOpenSettings }: { onClose: () => void; x: Index; onOpenSettings: (section: string) => void }) {
  const prefs = usePrefs()
  const llms = useLLMs()
  const prompts = x.d.reportPrompts ?? []

  // 期間(開くたびに「今」の期間から始める)
  const unit: Unit = prefs.reportUnit ?? 'week'
  const [range, setRange] = useState<[string, string]>(() => periodOf(unit === 'custom' ? 'week' : unit, new Date()))
  const [from, to] = range
  const setUnit = (u: Unit) => {
    setPrefs({ reportUnit: u })
    // 表示中の期間の始まりを含む期間に切り替える(週→月なら、その週の月)
    if (u !== 'custom') setRange(periodOf(u, u === unit ? new Date() : parse(from)))
  }
  const offset = unit === 'custom' ? null : offsetOf(unit, from)

  // 対象(未設定なら自分、自分も未設定なら全員)
  const meOk = !!x.mem.get(prefs.me) && !x.mem.get(prefs.me)?.archived
  const memberRaw = prefs.reportMember ?? (meOk ? prefs.me : '')
  const member = memberRaw === '' || memberRaw === '_none' || x.mem.has(memberRaw) ? memberRaw : ''
  const project = prefs.reportProject && x.prj.has(prefs.reportProject) ? prefs.reportProject : ''
  const memberOpts: [string, string][] = [['', '全員'],
    ...x.d.members.filter(m => !m.archived || m.id === member).map(m => [m.id, m.id === prefs.me ? `${m.name}(自分)` : m.name] as [string, string]),
    ['_none', '担当なし']]
  const projectOpts: [string, string][] = [['', 'すべて'],
    ...x.d.projects.filter(p => !p.archived || p.id === project).map(p => [p.id, p.name] as [string, string])]

  // テンプレート: この単位で最後に使ったもの → 単位が合うもの → 先頭
  const remembered = prefs.reportPrompt?.[unit]
  const promptId = prompts.find(p => p.id === remembered)?.id ?? prompts.find(p => p.unit === unit)?.id ?? prompts[0]?.id ?? ''
  const setPromptId = (id: string) => setPrefs({ reportPrompt: { ...prefs.reportPrompt, [unit]: id } })

  // AI 接続先
  const [connId, setConnId] = useState('')
  useEffect(() => { refreshLLMs() }, [])
  useEffect(() => {
    if (llms?.length && !llms.some(c => c.id === connId)) setConnId(pickLLM(llms, prefs.llmId)?.id ?? '')
  }, [llms, prefs.llmId, connId])

  // 集計のプレビュー(条件を変えるたびに取り直す)
  const params = useMemo(() => ({ from, to, unit, memberId: member, projectId: project }), [from, to, unit, member, project])
  const paramsKey = JSON.stringify(params)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewErr, setPreviewErr] = useState('')
  useEffect(() => {
    if (!from || !to) return
    const ac = new AbortController()
    const t = setTimeout(async () => {
      try {
        const r = await fetch('/api/report/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: paramsKey, signal: ac.signal })
        const b = await r.json().catch(() => ({}))
        if (!r.ok) { setPreview(null); setPreviewErr(b.error || `HTTP ${r.status}`); return }
        setPreview(b as Preview); setPreviewErr('')
      } catch (e) { if ((e as Error).name !== 'AbortError') setPreviewErr((e as Error).message) }
    }, 200)
    return () => { clearTimeout(t); ac.abort() }
  }, [paramsKey, from, to, x.d.version])

  // 生成
  const [instr, setInstr] = useState('')
  const [showInstr, setShowInstr] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ n: number; key: string; label: string } | null>(null)
  const [text, setText] = useState('')
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  const label = rangeLabel(unit, from, to)
  const run = async () => {
    if (loading) { abort.current?.abort(); return }
    setError(''); setLoading(true)
    const ac = new AbortController(); abort.current = ac
    try {
      const r = await fetch('/api/report', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
        body: JSON.stringify({ ...params, connectionId: connId, promptId, instruction: instr }),
      })
      const b = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`)
      setText(b.markdown)
      setResult(v => ({ n: (v?.n ?? 0) + 1, key: paramsKey + promptId, label }))
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message)
    } finally {
      setLoading(false); abort.current = null
    }
  }

  const fileName = () => {
    const who = member === '' ? '' : member === '_none' ? '_担当なし' : `_${x.mem.get(member)?.name ?? ''}`
    const tpl = prompts.find(p => p.id === promptId)?.name ?? '活動報告'
    return `${tpl}_${from}_${to}${who}.md`
  }
  const copy = async (s: string, what: string) => toast((await copyText(s)) ? `${what}をコピーしました` : 'コピーできませんでした。テキストを選択してコピーしてください', 'info')

  const c = preview?.counts
  const empty = !!c && c.done + c.progressed + c.created + c.ongoing === 0
  const stale = !!result && result.key !== paramsKey + promptId
  const noLLM = llms !== null && llms.length === 0

  return (
    <Sheet open onClose={onClose} variant="center" wide id="report"
      title={<span className="rpt-title"><FileText size={17} />活動報告</span>}>
      <div className="rpt">
        <section className="rpt-cond" aria-label="報告の条件">
          <div className="rpt-unit">
            <Segmented<Unit> value={unit} onChange={setUnit} label="期間の単位"
              options={[{ value: 'week', label: '週' }, { value: 'month', label: '月' }, { value: 'quarter', label: '四半期' }, { value: 'custom', label: '期間を指定' }]} />
          </div>

          {unit !== 'custom'
            ? (
              <div className="rpt-period">
                <button className="icon-btn icon-btn-lg" onClick={() => setRange(shiftPeriod(unit, from, -1))} aria-label="前の期間" title="前の期間"><ChevronLeft size={18} /></button>
                <div className="rpt-range">
                  <span className="rpt-range-main">{label}</span>
                  <span className="rpt-range-sub">
                    {offset !== null && relName(unit, offset) && <span className={clsx('tag', offset === 0 && 'tag-me')}>{relName(unit, offset)}</span>}
                    {unit !== 'week' && <span className="muted">{rangeLabel('custom', from, to)}</span>}
                  </span>
                </div>
                <button className="icon-btn icon-btn-lg" onClick={() => setRange(shiftPeriod(unit, from, 1))} aria-label="次の期間" title="次の期間"
                  disabled={offset !== null && offset >= 0}><ChevronRight size={18} /></button>
                <div className="rpt-quick">
                  {[0, -1].map(n => (
                    <button key={n} className={clsx('btn btn-sm btn-quiet', offset === n && 'is-on')} aria-pressed={offset === n}
                      onClick={() => setRange(shiftPeriod(unit, periodOf(unit, new Date())[0], n))}>
                      {relName(unit, n)}
                    </button>
                  ))}
                </div>
              </div>
            )
            : (
              <div className="rpt-period rpt-custom">
                <input type="date" value={from} max={to} onChange={e => e.target.value && setRange([e.target.value, to < e.target.value ? e.target.value : to])} aria-label="開始日" />
                <span>〜</span>
                <input type="date" value={to} min={from} onChange={e => e.target.value && setRange([from > e.target.value ? e.target.value : from, e.target.value])} aria-label="終了日" />
                <span className="muted">{daysOf(from, to)}日間</span>
              </div>
            )}

          <div className="rpt-filters">
            <Select label="対象" value={member} onChange={v => setPrefs({ reportMember: v })} options={memberOpts} />
            <Select label="プロジェクト" value={project} onChange={v => setPrefs({ reportProject: v })} options={projectOpts} />
            {prompts.length > 0 && (
              <Select label="テンプレート" value={promptId} onChange={setPromptId}
                options={prompts.map(p => [p.id, p.name] as [string, string])} />
            )}
          </div>

          <div className="rpt-stats" aria-live="polite">
            {previewErr
              ? <span className="ai-error">{previewErr}</span>
              : c
                ? <>
                  <Stat n={c.done} label="完了" sub={c.donePoints ? `${c.donePoints}${L.points}` : ''} strong />
                  <Stat n={c.progressed} label="状態が進んだ" />
                  <Stat n={c.created} label="新規" />
                  <Stat n={c.ongoing} label="進行中" />
                  <Stat n={c.overdue} label="期限超過" warn={c.overdue > 0} />
                </>
                : <span className="muted">集計しています…</span>}
          </div>
          {empty && <p className="rpt-note">この期間・条件では活動が見つかりませんでした。期間や対象を変えてみてください。</p>}
          {preview && (
            <details className="rpt-data">
              <summary>AIに渡すデータを見る</summary>
              <div className="rpt-data-tools">
                <span className="muted">タスクのタイトル・メモの一部・担当者名・プロジェクト名が含まれます。</span>
                <button className="btn btn-sm btn-quiet" onClick={() => copy(preview.text, '集計データ')}><ClipboardCopy size={14} />コピー</button>
              </div>
              <pre>{preview.text}</pre>
            </details>
          )}
        </section>

        {noLLM
          ? (
            <section className="ai ai-empty">
              <WandSparkles size={16} />
              <span>報告書の作成には AI の接続先が必要です。上の「AIに渡すデータを見る」からデータをコピーして使うこともできます。</span>
              <button type="button" className="btn btn-sm btn-quiet" onClick={() => onOpenSettings('ai')}>設定を開く</button>
            </section>
          )
          : prompts.length === 0
            ? (
              <section className="ai ai-empty">
                <WandSparkles size={16} />
                <span>プロンプトのテンプレートがありません。設定の「活動報告のプロンプト」で追加してください。</span>
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => onOpenSettings('reportPrompts')}>設定を開く</button>
              </section>
            )
            : (
              <section className={clsx('ai', result && 'has-result')}>
                <div className="ai-bar">
                  <span className="ai-title"><WandSparkles size={16} />報告書を作成</span>
                  {llms && llms.length > 1 && (
                    <Select value={connId} onChange={setConnId} className="ai-conn"
                      options={llms.map(l => [l.id, l.name + (l.default ? '(既定)' : '')] as [string, string])} />
                  )}
                  {llms && llms.length === 1 && <span className="ai-conn-name">{llms[0].name}</span>}
                  <span className="grow" />
                  <button type="button" className={clsx('btn btn-sm btn-quiet', showInstr && 'is-on')} onClick={() => setShowInstr(v => !v)}>補足指示</button>
                  <button type="button" className={clsx('btn btn-sm', loading ? 'btn-quiet' : 'btn-ai')} onClick={run} disabled={!connId || !promptId || (!loading && (!preview || empty))}>
                    {loading ? <><Loader2 size={14} className="spin" />キャンセル</> : result ? <><RotateCcw size={14} />作り直す</> : '作成する'}
                  </button>
                </div>
                {showInstr && (
                  <textarea className="ai-instr" rows={2} value={instr} onChange={e => setInstr(e.target.value)}
                    placeholder="今回だけの指示。例: 部長向けに短く / 来週の休暇予定にも触れる / 基盤プロジェクトを中心に" />
                )}
                {loading && <p className="ai-status">報告書を作成しています。期間が長い・モデルが大きいと1〜2分かかることがあります。</p>}
                {error && <p className="ai-error">{error}</p>}
                {result && !loading && (
                  <div className="rpt-result">
                    {stale && <p className="rpt-note">条件を変えたため、下の報告書は「{result.label}」の内容のままです。必要なら作り直してください。</p>}
                    <MarkdownField key={result.n} label="報告書(編集できます)" value={text} onChange={setText} rows={18} />
                    <div className="rpt-actions">
                      <button className="btn btn-sm btn-quiet" onClick={() => copy(text, '報告書')}><ClipboardCopy size={14} />コピー</button>
                      <button className="btn btn-sm btn-quiet" onClick={() => download(fileName(), text)}><Download size={14} />Markdownで保存</button>
                    </div>
                  </div>
                )}
              </section>
            )}
      </div>
    </Sheet>
  )
}

function Stat({ n, label, sub, strong, warn }: { n: number; label: string; sub?: string; strong?: boolean; warn?: boolean }) {
  return (
    <span className={clsx('rpt-stat', strong && 'is-strong', warn && 'is-warn')}>
      <b>{n}</b><span>{label}{sub && <small>{sub}</small>}</span>
    </span>
  )
}
