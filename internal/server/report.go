package server

// 活動報告(期間を指定して、完了・進捗・新規などのタスクを集め、LLM で報告書にまとめる)。
// プロンプトはチーム共通のテンプレート(data.json の reportPrompts)で、画面の設定から編集できる。
// 活動データはテンプレートの後ろ(ユーザーメッセージ)にサーバーが自動で付ける。

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

type ReportPrompt struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Unit   string `json:"unit"` // week | month | quarter | ""(指定なし)。報告画面で期間の単位に合わせて自動で選ぶのに使う
	Prompt string `json:"prompt"`
}

const maxPromptRunes = 20000

func validateReportPrompt(p *ReportPrompt) error {
	p.Name = strings.TrimSpace(p.Name)
	p.Prompt = strings.TrimSpace(p.Prompt)
	if p.Name == "" {
		return badReq("テンプレート名は必須です")
	}
	switch p.Unit {
	case "", "week", "month", "quarter":
	default:
		return badReq("unit は week / month / quarter / 空 のいずれかです")
	}
	if p.Prompt == "" {
		return badReq("プロンプトを入力してください")
	}
	if len([]rune(p.Prompt)) > maxPromptRunes {
		return badReq(fmt.Sprintf("プロンプトは%d文字以内にしてください", maxPromptRunes))
	}
	return nil
}

func reportPromptCollection() collection[ReportPrompt] {
	return collection[ReportPrompt]{
		name: "report-prompts", prefix: "r",
		list:     func(d *Data) *[]ReportPrompt { return &d.ReportPrompts },
		id:       func(p *ReportPrompt) *string { return &p.ID },
		onCreate: func(d *Data, p *ReportPrompt) error { return validateReportPrompt(p) },
		onUpdate: func(d *Data, old, p *ReportPrompt) error { return validateReportPrompt(p) },
	}
}

const reportCommonRules = `
ルール:
- 書くのは、与えられた活動データから読み取れることだけ。データにない成果・数値・理由を推測で補わない。
- タスク名をそのまま並べず、何が進んだ・何ができるようになったかが伝わる言い方にまとめる。関連するタスクは1項目にまとめてよい。
- 「作成時点の状況」は報告期間の終わりではなく作成日の状態であることに注意する。
- 出力は Markdown の本文だけ。前置き・後書き・コードフェンスは書かない。`

const weeklyPrompt = `あなたはチームの活動報告をまとめる担当者です。
与えられた期間の活動データから、上司や関係者に提出する週報を作成してください。

出力の形式:
## 今週のまとめ
主な成果と全体の状況を2〜3文で。

## 完了したこと
プロジェクトごとに箇条書き。

## 進行中のこと
進み具合と次にやることを箇条書き。

## 課題・リスク
期限を過ぎているもの、止まっているもの、判断が必要なもの。なければ「特になし」。

## 来週の予定
今後の予定のタスクから箇条書き。
` + reportCommonRules

const monthlyPrompt = `あなたはチームの活動報告をまとめる担当者です。
与えられた1か月分の活動データから、月次の活動報告を作成してください。週報より粒度を上げ、個々の作業ではなくテーマ単位で書きます。

出力の形式:
## 今月の概要
全体の成果と状況を3〜4文で。完了件数・ポイントの数字があれば添える。

## プロジェクト別の成果
プロジェクトごとに見出しを分け、主な成果を3〜5項目に絞って書く。

## 大きなまとまり(Epic)の進み具合
活動のあった Epic について、進み具合(完了数/全体)と今月の変化を1行ずつ。

## 課題・リスク
期限超過や停滞の傾向、来月に持ち越す懸念。なければ「特になし」。

## 来月の重点
今後の予定と進行中のタスクから、来月に力を入れることを3項目程度。
` + reportCommonRules

const quarterlyPrompt = `あなたはチームの活動報告をまとめる担当者です。
与えられた四半期(3か月)分の活動データから、四半期の振り返り報告を作成してください。経営層や他部署にも伝わるよう、細かな作業ではなく成果と方向性を中心に書きます。

出力の形式:
## この四半期の総括
成果・状況・数字(完了件数・ポイント)を4〜5文で。

## 主な成果
プロジェクト・Epic 単位で、達成したことを5項目程度。それぞれ1〜2文で、何ができるようになったかを書く。

## 進行中の取り組み
継続中の Epic・テーマと進み具合。

## 課題と学び
期限超過や停滞から読み取れる課題。なければ「特になし」。

## 次の四半期に向けて
今後の予定から、重点にすべきことを3項目程度。
` + reportCommonRules

func defaultReportPrompts() []ReportPrompt {
	return []ReportPrompt{
		{ID: "r-week", Name: "週報", Unit: "week", Prompt: weeklyPrompt},
		{ID: "r-month", Name: "月次報告", Unit: "month", Prompt: monthlyPrompt},
		{ID: "r-quarter", Name: "四半期の振り返り", Unit: "quarter", Prompt: quarterlyPrompt},
	}
}

// ---- 活動の集計 ----

type reportReq struct {
	From         string `json:"from"` // YYYY-MM-DD(この日を含む)
	To           string `json:"to"`   // YYYY-MM-DD(この日を含む)
	Unit         string `json:"unit"` // week | month | quarter | custom(表示用)
	MemberID     string `json:"memberId"`
	ProjectID    string `json:"projectId"`
	ConnectionID string `json:"connectionId"`
	PromptID     string `json:"promptId"`
	Instruction  string `json:"instruction"`
}

type reportCounts struct {
	Done       int     `json:"done"`
	DonePoints float64 `json:"donePoints"`
	Progressed int     `json:"progressed"`
	Created    int     `json:"created"`
	Ongoing    int     `json:"ongoing"`
	Overdue    int     `json:"overdue"`
	Upcoming   int     `json:"upcoming"`
}

type reportData struct {
	Counts reportCounts `json:"counts"`
	Text   string       `json:"text"` // LLM に渡す活動データ(Markdown)
}

// 1 区分に載せる件数と、全体の文字数の上限(大きなモデルでも入るように)
const (
	maxReportItems = 150
	maxReportRunes = 60000
)

var weekdayJa = [...]string{"日", "月", "火", "水", "木", "金", "土"}

func parseRange(from, to string) (time.Time, time.Time, error) {
	f, err1 := time.ParseInLocation(dateFmt, from, time.Local)
	t, err2 := time.ParseInLocation(dateFmt, to, time.Local)
	if err1 != nil || err2 != nil {
		return time.Time{}, time.Time{}, badReq("期間の日付が不正です(YYYY-MM-DD)")
	}
	if t.Before(f) {
		return time.Time{}, time.Time{}, badReq("期間の終わりが始まりより前になっています")
	}
	if t.Sub(f) > 400*24*time.Hour {
		return time.Time{}, time.Time{}, badReq("期間は1年以内にしてください")
	}
	return f, t.AddDate(0, 0, 1), nil // 終わりは翌日 0 時(この時刻は含まない)
}

func dayJa(t time.Time) string {
	return fmt.Sprintf("%d/%d(%s)", t.Month(), t.Day(), weekdayJa[t.Weekday()])
}

// buildReportData は期間内の活動を区分ごとに集め、LLM に渡す Markdown にする。now は「作成時点」。
func buildReportData(d *Data, req *reportReq, now time.Time) (*reportData, error) {
	from, end, err := parseRange(req.From, req.To)
	if err != nil {
		return nil, err
	}
	in := func(t time.Time) bool { return !t.IsZero() && !t.Before(from) && t.Before(end) }

	cols := append([]Column(nil), d.Columns...)
	sort.Slice(cols, func(i, j int) bool { return cols[i].Order < cols[j].Order })
	colIdx, colName, done := map[string]int{}, map[string]string{}, map[string]bool{}
	for i, c := range cols {
		colIdx[c.ID], colName[c.ID], done[c.ID] = i, c.Name, c.Done
	}
	// 「進行中」= 完了でなく、先頭 2 列(Backlog / Todo 相当)より後ろ。列が少ないときは先頭 1 列だけ除く
	startIdx := 2
	if len(cols) < 4 {
		startIdx = 1
	}
	todoIdx := startIdx - 1
	label := func(k, def string) string {
		if v := d.Labels[k]; v != "" {
			return v
		}
		return def
	}
	typeLabel := map[string]string{"epic": label("epic", "Epic"), "story": label("story", "Story"), "task": label("task", "Task")}
	ptLabel := label("points", "pt")

	byID := make(map[string]*Task, len(d.Tasks))
	kids := map[string][]*Task{}
	for i := range d.Tasks {
		t := &d.Tasks[i]
		byID[t.ID] = t
	}
	for i := range d.Tasks {
		t := &d.Tasks[i]
		if t.ParentID != "" && byID[t.ParentID] != nil {
			kids[t.ParentID] = append(kids[t.ParentID], t)
		}
	}
	ancestors := func(t *Task) []*Task {
		var a []*Task
		for p, n := byID[t.ParentID], 0; p != nil && n < 50; p, n = byID[p.ParentID], n+1 {
			a = append([]*Task{p}, a...)
		}
		return a
	}
	projectOf := func(t *Task) string { // 自分になければ上位から引き継ぐ
		if t.ProjectID != "" {
			return t.ProjectID
		}
		for _, a := range ancestors(t) {
			if a.ProjectID != "" {
				return a.ProjectID
			}
		}
		return ""
	}
	prjName, memName := map[string]string{}, map[string]string{}
	for _, p := range d.Projects {
		prjName[p.ID] = p.Name
	}
	for _, m := range d.Members {
		memName[m.ID] = m.Name
	}
	if req.MemberID != "" && req.MemberID != "_none" && memName[req.MemberID] == "" {
		return nil, badReq("指定したメンバーが見つかりません")
	}
	if req.ProjectID != "" && prjName[req.ProjectID] == "" {
		return nil, badReq("指定したプロジェクトが見つかりません")
	}
	match := func(t *Task) bool {
		if req.ProjectID != "" && projectOf(t) != req.ProjectID {
			return false
		}
		switch req.MemberID {
		case "":
			return true
		case "_none":
			return len(t.Assignees) == 0
		}
		for _, a := range t.Assignees {
			if a == req.MemberID {
				return true
			}
		}
		return false
	}
	// 期間内の状態変更。履歴のない古いタスクは最後の変更日時だけで代用する
	eventsIn := func(t *Task) []StatusEvent {
		var ev []StatusEvent
		if len(t.History) > 0 {
			for _, e := range t.History {
				if e.From != "" && in(e.At) {
					ev = append(ev, e)
				}
			}
			return ev
		}
		if in(t.StatusChangedAt) && !t.StatusChangedAt.Equal(t.CreatedAt) {
			ev = append(ev, StatusEvent{At: t.StatusChangedAt, To: t.Status})
		}
		return ev
	}
	completedAt := func(t *Task) (time.Time, bool) { // 期間内に完了列へ入った最後の日時
		if !done[t.Status] {
			return time.Time{}, false
		}
		var at time.Time
		for _, e := range t.History { // 作成と同時に完了にしたもの(From が空)も含める
			if done[e.To] && in(e.At) {
				at = e.At
			}
		}
		if at.IsZero() && len(t.History) == 0 && in(t.StatusChangedAt) {
			at = t.StatusChangedAt // 作成と同時に完了にしたものも含める
		}
		return at, !at.IsZero()
	}

	var cDone, cProg, cNew, cOngoing, cOver, cUp []*Task
	doneAt := map[string]time.Time{}
	upEnd := end.AddDate(0, 0, int(end.Sub(from).Hours()/24)) // 期間と同じ長さだけ先まで
	if upEnd.Sub(end) < 14*24*time.Hour {
		upEnd = end.AddDate(0, 0, 14)
	}
	todayStr := now.Format(dateFmt)
	for i := range d.Tasks {
		t := &d.Tasks[i]
		if !match(t) {
			continue
		}
		if at, ok := completedAt(t); ok {
			cDone = append(cDone, t)
			doneAt[t.ID] = at
		} else if len(eventsIn(t)) > 0 {
			cProg = append(cProg, t)
		}
		if in(t.CreatedAt) {
			cNew = append(cNew, t)
		}
		if done[t.Status] {
			continue
		}
		idx, known := colIdx[t.Status]
		if t.Type != "epic" && known && idx >= startIdx {
			cOngoing = append(cOngoing, t)
		}
		if t.Due != "" && t.Due < todayStr {
			cOver = append(cOver, t)
		} else if t.Type != "epic" && known && idx < startIdx {
			// 今後の予定: 期間の後に期限・開始日が来るもの、または着手待ち(Todo 相当)で担当のあるもの
			soon := func(s string) bool { return s != "" && s >= end.Format(dateFmt) && s < upEnd.Format(dateFmt) }
			if soon(t.Due) || soon(t.Start) || (idx == todoIdx && len(t.Assignees) > 0) {
				cUp = append(cUp, t)
			}
		}
	}

	byDate := func(l []*Task, key func(*Task) string) {
		sort.SliceStable(l, func(i, j int) bool { return key(l[i]) < key(l[j]) })
	}
	byDate(cDone, func(t *Task) string { return doneAt[t.ID].Format(time.RFC3339) })
	byDate(cProg, func(t *Task) string { return projectOf(t) + "\x00" + t.Title })
	byDate(cNew, func(t *Task) string { return t.CreatedAt.Format(time.RFC3339) })
	byDate(cOngoing, func(t *Task) string { return projectOf(t) + "\x00" + t.Title })
	byDate(cOver, func(t *Task) string { return t.Due })
	byDate(cUp, func(t *Task) string { return firstNonEmpty(t.Due, t.Start, "9999") })

	var pts float64
	for _, t := range cDone {
		pts += t.Points
	}
	counts := reportCounts{Done: len(cDone), DonePoints: pts, Progressed: len(cProg), Created: len(cNew),
		Ongoing: len(cOngoing), Overdue: len(cOver), Upcoming: len(cUp)}

	// ---- 書き出し ----
	var b strings.Builder
	unitName := map[string]string{"week": "週次", "month": "月次", "quarter": "四半期"}[req.Unit]
	last := end.AddDate(0, 0, -1)
	fmt.Fprintf(&b, "# 報告の条件\n期間: %s/%s 〜 %s/%s", from.Format("2006"), dayJa(from), last.Format("2006"), dayJa(last))
	if unitName != "" {
		fmt.Fprintf(&b, "(%s)", unitName)
	}
	who := "チーム全員"
	switch req.MemberID {
	case "":
	case "_none":
		who = "担当者なしのタスク"
	default:
		who = memName[req.MemberID]
	}
	prj := "すべて"
	if req.ProjectID != "" {
		prj = prjName[req.ProjectID]
	}
	fmt.Fprintf(&b, "\n対象: %s\nプロジェクト: %s\n作成日: %s/%s\n", who, prj, now.Format("2006"), dayJa(now))
	fmt.Fprintf(&b, "\n# 集計\n期間中に完了 %d件", counts.Done)
	if pts > 0 {
		fmt.Fprintf(&b, "(%g%s)", pts, ptLabel)
	}
	fmt.Fprintf(&b, " / 状態が進んだ(未完了) %d件 / 新規 %d件 / 作成時点で進行中 %d件 / 期限超過 %d件\n",
		counts.Progressed, counts.Created, counts.Ongoing, counts.Overdue)

	line := func(t *Task, extra string, withNote bool) string {
		var l strings.Builder
		l.WriteString("- ")
		if p := prjName[projectOf(t)]; p != "" {
			fmt.Fprintf(&l, "[%s] ", p)
		}
		for _, a := range ancestors(t) {
			l.WriteString(a.Title + " > ")
		}
		l.WriteString(t.Title)
		attrs := []string{typeLabel[t.Type]}
		if len(t.Assignees) > 0 && req.MemberID == "" {
			var ns []string
			for _, a := range t.Assignees {
				if n := memName[a]; n != "" {
					ns = append(ns, n)
				}
			}
			if len(ns) > 0 {
				attrs = append(attrs, "担当: "+strings.Join(ns, "、"))
			}
		}
		if t.Points > 0 {
			attrs = append(attrs, fmt.Sprintf("%g%s", t.Points, ptLabel))
		}
		if extra != "" {
			attrs = append(attrs, extra)
		}
		if n := len(t.Checklist); n > 0 {
			k := 0
			for _, c := range t.Checklist {
				if c.Done {
					k++
				}
			}
			attrs = append(attrs, fmt.Sprintf("%s %d/%d", label("acceptance", "完了条件"), k, n))
		}
		fmt.Fprintf(&l, "(%s)", strings.Join(attrs, "・"))
		if withNote {
			if n := oneLine(t.Note); n != "" {
				fmt.Fprintf(&l, "\n  メモ: %s", truncate(n, 200))
			}
		}
		return l.String()
	}
	section := func(title, empty string, l []*Task, f func(*Task) string) {
		fmt.Fprintf(&b, "\n# %s(%d件)\n", title, len(l))
		if len(l) == 0 {
			b.WriteString(empty + "\n")
			return
		}
		for i, t := range l {
			if i == maxReportItems {
				fmt.Fprintf(&b, "- ほか %d件(省略)\n", len(l)-i)
				break
			}
			b.WriteString(f(t) + "\n")
		}
	}
	date := func(t time.Time) string { return fmt.Sprintf("%d/%d", t.Month(), t.Day()) }
	section("期間中に完了したタスク", "なし", cDone, func(t *Task) string {
		return line(t, "完了 "+date(doneAt[t.ID]), true)
	})
	section("期間中に状態が進んだタスク(未完了)", "なし", cProg, func(t *Task) string {
		var steps []string
		for _, e := range eventsIn(t) {
			if e.From != "" {
				steps = append(steps, fmt.Sprintf("%s→%s %s", colName[e.From], colName[e.To], date(e.At)))
			} else {
				steps = append(steps, fmt.Sprintf("→%s %s", colName[e.To], date(e.At)))
			}
		}
		return line(t, strings.Join(steps, "、")+"・現在 "+colName[t.Status], true)
	})
	section("期間中に追加されたタスク", "なし", cNew, func(t *Task) string {
		return line(t, "追加 "+date(t.CreatedAt)+"・現在 "+colName[t.Status], false)
	})
	section("作成時点の状況: 進行中のタスク", "なし", cOngoing, func(t *Task) string {
		extra := colName[t.Status]
		if t.Due != "" {
			extra += "・期限 " + mdDate(t.Due)
		}
		return line(t, extra, false)
	})
	section("作成時点の状況: 期限を過ぎている未完了のタスク", "なし", cOver, func(t *Task) string {
		return line(t, fmt.Sprintf("期限 %s・現在 %s", mdDate(t.Due), colName[t.Status]), false)
	})
	section("今後の予定(着手待ち、または期間の後に期限・開始日があるもの)", "なし", cUp, func(t *Task) string {
		var ex []string
		if t.Start != "" {
			ex = append(ex, "開始 "+mdDate(t.Start))
		}
		if t.Due != "" {
			ex = append(ex, "期限 "+mdDate(t.Due))
		}
		ex = append(ex, colName[t.Status])
		return line(t, strings.Join(ex, "・"), false)
	})

	// 活動のあった Epic の進み具合
	touched := map[string]bool{}
	for _, l := range [][]*Task{cDone, cProg, cNew, cOngoing} {
		for _, t := range l {
			for _, a := range append(ancestors(t), t) {
				if a.Type == "epic" {
					touched[a.ID] = true
				}
			}
		}
	}
	if len(touched) > 0 {
		var epics []*Task
		for id := range touched {
			epics = append(epics, byID[id])
		}
		sort.Slice(epics, func(i, j int) bool { return epics[i].Order < epics[j].Order })
		fmt.Fprintf(&b, "\n# 活動のあった%sの進み具合\n", typeLabel["epic"])
		for _, e := range epics {
			var total, fin, finIn int
			var walk func(id string)
			walk = func(id string) {
				for _, k := range kids[id] {
					total++
					if done[k.Status] {
						fin++
						if _, ok := completedAt(k); ok {
							finIn++
						}
					}
					walk(k.ID)
				}
			}
			walk(e.ID)
			ex := fmt.Sprintf("配下 %d件中 %d件完了(うち期間中 %d件)・現在 %s", total, fin, finIn, colName[e.Status])
			if e.Due != "" {
				ex += "・期限 " + mdDate(e.Due)
			}
			fmt.Fprintf(&b, "- %s(%s)\n", e.Title, ex)
		}
	}

	text := b.String()
	if len([]rune(text)) > maxReportRunes {
		text = truncate(text, maxReportRunes) + "\n(データが多いため、ここから先は省略しました)\n"
	}
	return &reportData{Counts: counts, Text: text}, nil
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}

// YYYY-MM-DD → M/D
func mdDate(s string) string {
	t, err := time.Parse(dateFmt, s)
	if err != nil {
		return s
	}
	return fmt.Sprintf("%d/%d", t.Month(), t.Day())
}

// 改行や連続する空白を 1 つの空白にまとめる(メモを 1 行で渡すため)
func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

// ---- API ----

func registerReport(mux *http.ServeMux, ls *llmStore, s *Store) {
	decode := func(w http.ResponseWriter, r *http.Request) (*reportReq, bool) {
		var req reportReq
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return nil, false
		}
		return &req, true
	}
	collect := func(req *reportReq) (*reportData, ReportPrompt, error) {
		s.mu.Lock()
		defer s.mu.Unlock()
		rd, err := buildReportData(&s.d, req, time.Now())
		if err != nil {
			return nil, ReportPrompt{}, err
		}
		var p ReportPrompt
		for _, x := range s.d.ReportPrompts {
			if x.ID == req.PromptID {
				p = x
			}
		}
		return rd, p, nil
	}

	// 集計だけ(画面の件数表示と「AI に渡すデータ」の確認用)
	mux.HandleFunc("POST /api/report/preview", func(w http.ResponseWriter, r *http.Request) {
		req, ok := decode(w, r)
		if !ok {
			return
		}
		rd, _, err := collect(req)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, rd)
	})

	// 初期のテンプレート(「初期の文面に戻す」用)
	mux.HandleFunc("GET /api/report/defaults", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, defaultReportPrompts())
	})

	mux.HandleFunc("POST /api/report", func(w http.ResponseWriter, r *http.Request) {
		req, ok := decode(w, r)
		if !ok {
			return
		}
		c, ok := ls.find(req.ConnectionID)
		if !ok {
			writeErr(w, badReq("AI 接続先が見つかりません。設定で接続先を追加してください"))
			return
		}
		rd, p, err := collect(req)
		if err != nil {
			writeErr(w, err)
			return
		}
		if p.ID == "" {
			writeErr(w, badReq("プロンプトのテンプレートが見つかりません。設定の「活動報告のプロンプト」を確認してください"))
			return
		}
		user := rd.Text
		if in := strings.TrimSpace(req.Instruction); in != "" {
			user += "\n# 今回の補足指示(テンプレートより優先する)\n" + truncate(in, 2000) + "\n"
		}
		start := time.Now()
		out, err := callLLM(r.Context(), c, p.Prompt, user, false)
		if err != nil {
			writeErr(w, httpErr{http.StatusBadGateway, err.Error()})
			return
		}
		md := stripFence(stripThink(out))
		if md == "" {
			writeErr(w, httpErr{http.StatusBadGateway, "LLM の応答が空でした"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"markdown": md, "ms": time.Since(start).Milliseconds(), "counts": rd.Counts})
	})
}

// 全体が ```markdown … ``` で囲まれていたら外す
func stripFence(s string) string {
	t := strings.TrimSpace(s)
	if !strings.HasPrefix(t, "```") || !strings.HasSuffix(t, "```") || len(t) < 6 {
		return t
	}
	if i := strings.IndexByte(t, '\n'); i > 0 {
		return strings.TrimSpace(t[i+1 : len(t)-3])
	}
	return t
}
