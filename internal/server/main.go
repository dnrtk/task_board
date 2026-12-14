// Package server はタスク看板のサーバー本体(API・保存・リアルタイム通知・LLM 連携・ログ)。
// データは JSON ファイルに保存し、変更は SSE で全クライアントへ通知する。Go 標準ライブラリのみ。
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	webassets "taskboard/web"
)

// ---- データモデル ----

type Member struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived bool   `json:"archived"` // 異動・退職など。過去タスクの担当名は残す
	TeamsID  string `json:"teamsId"`  // Teams のメンション先(UPN / メールアドレス)。空ならメンションしない
}

type Project struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived bool   `json:"archived"` // 終了したプロジェクト
}

type Sprint struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Start  string `json:"start"` // YYYY-MM-DD
	End    string `json:"end"`
	Active bool   `json:"active"`
}

type Column struct {
	ID    string `json:"id"` // = Task.Status
	Name  string `json:"name"`
	WIP   int    `json:"wip"` // 0 = 制限なし
	Done  bool   `json:"done"`
	Order int    `json:"order"`
}

type Task struct {
	ID              string        `json:"id"`
	ParentID        string        `json:"parentId"`
	Type            string        `json:"type"` // epic | story | task
	Title           string        `json:"title"`
	Note            string        `json:"note"`
	ProjectID       string        `json:"projectId"`
	SprintID        string        `json:"sprintId"`
	Status          string        `json:"status"`
	Assignees       []string      `json:"assignees"`
	Points          float64       `json:"points"`
	Start           string        `json:"start"`
	Due             string        `json:"due"`
	Order           float64       `json:"order"`
	StatusChangedAt time.Time     `json:"statusChangedAt"`
	CreatedAt       time.Time     `json:"createdAt"`
	UpdatedAt       time.Time     `json:"updatedAt"`
	Checklist       []CheckItem   `json:"checklist"`
	Attachments     []Attachment  `json:"attachments"`
	History         []StatusEvent `json:"history,omitempty"` // 状態(列)の移り変わり。活動報告の集計に使う
}

// StatusEvent は状態の変更 1 回分。From が空なら作成時。
type StatusEvent struct {
	At   time.Time `json:"at"`
	From string    `json:"from"`
	To   string    `json:"to"`
}

// 1 タスクに残す状態履歴の上限(古いものから捨てる)
const maxHistory = 50

type Data struct {
	Version  int               `json:"version"`
	NextID   int               `json:"nextId"`
	Members  []Member          `json:"members"`
	Projects []Project         `json:"projects"`
	Sprints  []Sprint          `json:"sprints"`
	Columns  []Column          `json:"columns"`
	Tasks    []Task            `json:"tasks"`
	Labels   map[string]string `json:"labels"` // 画面上の用語の置き換え(例 {"epic":"契約"})。空なら既定の表記
	// 活動報告のプロンプト(チーム共通)。nil(項目なし)のときは初期のテンプレートを入れる
	ReportPrompts []ReportPrompt `json:"reportPrompts"`
}

// ---- ストア ----

type Store struct {
	mu   sync.Mutex
	path string
	d    Data
	subs map[chan int]struct{}
}

func openStore(path string) (*Store, error) {
	s := &Store{path: path, subs: map[chan int]struct{}{}}
	b, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		s.d = seed()
		return s, s.saveLocked()
	case err != nil:
		return nil, err
	}
	if err := json.Unmarshal(b, &s.d); err != nil {
		return nil, fmt.Errorf("%s の読み込みに失敗: %w", path, err)
	}
	if s.d.ReportPrompts == nil { // この項目がない古い data.json(空配列なら利用者が消したのでそのまま)
		s.d.ReportPrompts = defaultReportPrompts()
	}
	return s, nil
}

func (s *Store) saveLocked() error {
	s.backupDailyLocked()
	b, err := json.MarshalIndent(s.d, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(s.path, b, 0o644)
}

func (s *Store) newIDLocked(prefix string) string {
	s.d.NextID++
	return prefix + strconv.Itoa(s.d.NextID)
}

// mutate は変更を適用し、保存して購読者へ通知する。
func (s *Store) mutate(fn func(d *Data) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	backup, _ := json.Marshal(s.d)
	if err := fn(&s.d); err != nil {
		_ = json.Unmarshal(backup, &s.d)
		return err
	}
	s.d.Version++
	if err := s.saveLocked(); err != nil {
		// 保存できなかった変更はメモリにも残さない(画面とファイルの食い違いを防ぐ)
		s.d = Data{}
		_ = json.Unmarshal(backup, &s.d)
		log.Printf("error: 保存に失敗したため変更を取り消しました: %v", err)
		return err
	}
	for ch := range s.subs {
		select {
		case ch <- s.d.Version:
		default:
		}
	}
	return nil
}

func (s *Store) snapshot() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, _ := json.Marshal(s.d)
	return b
}

func (s *Store) subscribe() chan int {
	s.mu.Lock()
	defer s.mu.Unlock()
	ch := make(chan int, 1)
	s.subs[ch] = struct{}{}
	return ch
}

func (s *Store) unsubscribe(ch chan int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.subs, ch)
}

// ---- 汎用 CRUD ----

type httpErr struct {
	code int
	msg  string
}

func (e httpErr) Error() string { return e.msg }

func badReq(msg string) error { return httpErr{http.StatusBadRequest, msg} }
func notFound() error         { return httpErr{http.StatusNotFound, "見つかりません"} }

// merge は JSON の部分更新を既存値に重ねる。
func merge[T any](dst *T, patch map[string]any) error {
	cur, _ := json.Marshal(dst)
	m := map[string]any{}
	_ = json.Unmarshal(cur, &m)
	for k, v := range patch {
		if k == "id" {
			continue
		}
		m[k] = v
	}
	b, _ := json.Marshal(m)
	var out T
	if err := json.Unmarshal(b, &out); err != nil {
		return badReq("入力が不正です: " + err.Error())
	}
	*dst = out
	return nil
}

type collection[T any] struct {
	name   string
	prefix string
	list   func(d *Data) *[]T
	id     func(t *T) *string
	// hooks
	onCreate func(d *Data, t *T) error
	onUpdate func(d *Data, old, t *T) error
	onDelete func(d *Data, id string) error
}

func (c collection[T]) register(mux *http.ServeMux, s *Store) {
	base := "/api/" + c.name
	mux.HandleFunc("POST "+base, func(w http.ResponseWriter, r *http.Request) {
		var t T
		if err := json.NewDecoder(r.Body).Decode(&t); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		err := s.mutate(func(d *Data) error {
			*c.id(&t) = s.newIDLocked(c.prefix)
			if c.onCreate != nil {
				if err := c.onCreate(d, &t); err != nil {
					return err
				}
			}
			*c.list(d) = append(*c.list(d), t)
			return nil
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, t)
	})
	mux.HandleFunc("PATCH "+base+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		patch := map[string]any{}
		if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		var out T
		err := s.mutate(func(d *Data) error {
			l := *c.list(d)
			for i := range l {
				if *c.id(&l[i]) != id {
					continue
				}
				old := l[i]
				if err := merge(&l[i], patch); err != nil {
					return err
				}
				*c.id(&l[i]) = id
				if c.onUpdate != nil {
					if err := c.onUpdate(d, &old, &l[i]); err != nil {
						return err
					}
				}
				out = l[i]
				return nil
			}
			return notFound()
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("DELETE "+base+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		err := s.mutate(func(d *Data) error {
			l := *c.list(d)
			for i := range l {
				if *c.id(&l[i]) == id {
					*c.list(d) = append(l[:i:i], l[i+1:]...)
					if c.onDelete != nil {
						return c.onDelete(d, id)
					}
					return nil
				}
			}
			return notFound()
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	var he httpErr
	if errors.As(err, &he) {
		writeJSON(w, he.code, map[string]string{"error": he.msg})
		return
	}
	log.Printf("error: %v", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "サーバーエラー"})
}

// ---- タスク固有のルール ----

func findTask(d *Data, id string) *Task {
	for i := range d.Tasks {
		if d.Tasks[i].ID == id {
			return &d.Tasks[i]
		}
	}
	return nil
}

func isDescendant(d *Data, id, ancestor string) bool {
	for seen := 0; id != "" && seen < 1000; seen++ {
		if id == ancestor {
			return true
		}
		t := findTask(d, id)
		if t == nil {
			return false
		}
		id = t.ParentID
	}
	return false
}

func validateTask(d *Data, t *Task) error {
	if t.Title == "" {
		return badReq("タイトルは必須です")
	}
	switch t.Type {
	case "epic", "story", "task":
	case "":
		t.Type = "task"
	default:
		return badReq("type は epic/story/task のいずれかです")
	}
	if t.Status == "" && len(d.Columns) > 0 {
		t.Status = d.Columns[0].ID
	}
	if t.Assignees == nil {
		t.Assignees = []string{}
	}
	t.Checklist = normalizeChecklist(t.Checklist)
	if t.Attachments == nil {
		t.Attachments = []Attachment{}
	}
	if t.ParentID != "" {
		if t.ParentID == t.ID || findTask(d, t.ParentID) == nil || isDescendant(d, t.ParentID, t.ID) {
			return badReq("親タスクの指定が不正です(循環または存在しない)")
		}
	}
	return nil
}

func taskCollection() collection[Task] {
	return collection[Task]{
		name: "tasks", prefix: "t",
		list: func(d *Data) *[]Task { return &d.Tasks },
		id:   func(t *Task) *string { return &t.ID },
		onCreate: func(d *Data, t *Task) error {
			if err := validateTask(d, t); err != nil {
				return err
			}
			t.Attachments = []Attachment{} // 添付は専用 API からのみ
			now := time.Now()
			t.CreatedAt, t.UpdatedAt, t.StatusChangedAt = now, now, now
			t.History = []StatusEvent{{At: now, To: t.Status}}
			if t.Order == 0 {
				for _, o := range d.Tasks {
					if o.Order >= t.Order {
						t.Order = o.Order + 1
					}
				}
			}
			return nil
		},
		onUpdate: func(d *Data, old, t *Task) error {
			if err := validateTask(d, t); err != nil {
				return err
			}
			t.CreatedAt = old.CreatedAt
			t.Attachments = old.Attachments // 添付は専用 API からのみ変更
			t.UpdatedAt = time.Now()
			t.History = old.History // 履歴はサーバーだけが書く
			if old.Status != t.Status {
				t.StatusChangedAt = t.UpdatedAt
				t.History = append(t.History, StatusEvent{At: t.UpdatedAt, From: old.Status, To: t.Status})
				if n := len(t.History); n > maxHistory {
					t.History = append([]StatusEvent(nil), t.History[n-maxHistory:]...)
				}
			} else {
				t.StatusChangedAt = old.StatusChangedAt
			}
			return nil
		},
		onDelete: func(d *Data, id string) error {
			// 子孫もまとめて削除
			keep := make([]Task, 0, len(d.Tasks))
			removeTaskFiles(id)
			for _, t := range d.Tasks {
				if !isDescendant(d, t.ParentID, id) {
					keep = append(keep, t)
				} else {
					removeTaskFiles(t.ID)
				}
			}
			d.Tasks = keep
			return nil
		},
	}
}

// ---- シードデータ ----

func seed() Data {
	now := time.Now()
	day := func(n int) string { return now.AddDate(0, 0, n).Format("2006-01-02") }
	ago := func(n int) time.Time { return now.AddDate(0, 0, -n) }
	d := Data{
		Members: []Member{
			{ID: "m1", Name: "佐藤", Color: "#2563eb"}, {ID: "m2", Name: "鈴木", Color: "#db2777"}, {ID: "m3", Name: "高橋", Color: "#059669"},
		},
		Projects: []Project{
			{"p1", "LLM基盤", "#7c3aed", false}, {"p2", "社内ポータル", "#ea580c", false},
		},
		Sprints: []Sprint{
			{"s1", "Sprint 1", day(-7), day(6), true},
			{"s2", "Sprint 2", day(7), day(20), false},
		},
		Columns: []Column{
			{"backlog", "Backlog", 0, false, 0},
			{"todo", "Todo", 0, false, 1},
			{"doing", "Doing", 3, false, 2},
			{"review", "Review", 2, false, 3},
			{"done", "Done", 0, true, 4},
		},
	}
	add := func(id, parent, typ, title, proj, sprint, status string, who []string, pts float64, due string, changed int) {
		d.Tasks = append(d.Tasks, Task{
			ID: id, ParentID: parent, Type: typ, Title: title, ProjectID: proj, SprintID: sprint,
			Status: status, Assignees: who, Points: pts, Due: due, Order: float64(len(d.Tasks) + 1),
			StatusChangedAt: ago(changed), CreatedAt: ago(10), UpdatedAt: ago(changed),
		})
	}
	add("t1", "", "epic", "推論サーバー冗長化", "p1", "", "doing", nil, 0, day(30), 5)
	add("t2", "t1", "story", "ロードバランサ導入", "p1", "s1", "doing", []string{"m1"}, 5, day(4), 3)
	add("t3", "t2", "task", "nginx 設定作成", "p1", "s1", "done", []string{"m1"}, 0, day(1), 2)
	add("t4", "t2", "task", "ヘルスチェック実装", "p1", "s1", "doing", []string{"m1", "m3"}, 0, day(3), 4)
	add("t5", "t2", "task", "負荷試験", "p1", "s1", "todo", []string{"m3"}, 0, day(5), 1)
	add("t6", "t1", "story", "モデル配布の自動化", "p1", "s1", "review", []string{"m3"}, 3, day(-1), 2)
	add("t7", "", "epic", "ポータル刷新", "p2", "", "todo", nil, 0, day(45), 6)
	add("t8", "t7", "story", "ログイン画面リニューアル", "p2", "s1", "doing", []string{"m2"}, 3, day(2), 6)
	add("t9", "t8", "task", "デザイン案作成", "p2", "s1", "done", []string{"m2"}, 0, day(-2), 3)
	add("t10", "t8", "task", "SSO 対応", "p2", "s1", "doing", []string{"m2"}, 0, day(2), 1)
	add("t11", "t7", "story", "お知らせ欄の検索", "p2", "s2", "backlog", nil, 2, "", 6)
	add("t12", "", "task", "週次レポートのテンプレ整備", "p2", "s1", "todo", []string{"m1"}, 1, day(3), 2)
	d.ReportPrompts = defaultReportPrompts()
	d.NextID = 100
	return d
}

// ---- main ----

// Run は設定を読み込んでサーバーを起動する(戻らない)。
func Run() {
	cfg, notes, err := loadConfig(os.Args[1:])
	if err != nil {
		fatal(err)
	}
	addr, dataPath, maxUpload := &cfg.Addr, &cfg.Data, &cfg.MaxUploadMB
	logDir := cfg.LogDir
	if logDir == "" {
		logDir = filepath.Join(filepath.Dir(cfg.Data), "logs")
	}
	if _, err := setupLogging(logDir); err != nil {
		log.Printf("error: %v(ログは画面にだけ出します)", err)
	}
	for _, n := range notes {
		log.Printf("config: %s", n)
	}
	log.Printf("config: ログの出力先 %s", logDir)

	if dir := filepath.Dir(*dataPath); dir != "." {
		_ = os.MkdirAll(dir, 0o755)
	}
	s, err := openStore(*dataPath)
	if err != nil {
		fatal(err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(s.snapshot())
	})
	mux.HandleFunc("GET /api/events", func(w http.ResponseWriter, r *http.Request) {
		fl, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no") // nginx 配下でもバッファさせない
		ch := s.subscribe()
		defer s.unsubscribe(ch)
		fmt.Fprint(w, ": connected\n\n")
		fl.Flush()
		tick := time.NewTicker(25 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case v := <-ch:
				fmt.Fprintf(w, "event: changed\ndata: %d\n\n", v)
				fl.Flush()
			case <-tick.C:
				fmt.Fprint(w, ": ping\n\n")
				fl.Flush()
			}
		}
	})

	filesDir = filepath.Join(filepath.Dir(*dataPath), "files")
	taskCollection().register(mux, s)
	registerAttachments(mux, s, *maxUpload)
	registerMove(mux, s)
	registerBulk(mux, s)
	ls, err := openLLMStore(filepath.Join(filepath.Dir(*dataPath), "llm.json"))
	if err != nil {
		fatal(err)
	}
	registerLLM(mux, ls, s)
	ns, err := openNotifyStore(filepath.Join(filepath.Dir(*dataPath), "notify.json"))
	if err != nil {
		fatal(err)
	}
	registerNotify(mux, ns, s)
	collection[Member]{name: "members", prefix: "m",
		list: func(d *Data) *[]Member { return &d.Members }, id: func(t *Member) *string { return &t.ID },
		onCreate: func(d *Data, m *Member) error { return validateMember(m) },
		onUpdate: func(d *Data, old, m *Member) error { return validateMember(m) },
		onDelete: func(d *Data, id string) error {
			for i := range d.Tasks {
				a := d.Tasks[i].Assignees[:0]
				for _, m := range d.Tasks[i].Assignees {
					if m != id {
						a = append(a, m)
					}
				}
				d.Tasks[i].Assignees = a
			}
			return nil
		},
	}.register(mux, s)
	collection[Project]{name: "projects", prefix: "p",
		list: func(d *Data) *[]Project { return &d.Projects }, id: func(t *Project) *string { return &t.ID },
		onDelete: func(d *Data, id string) error {
			for i := range d.Tasks {
				if d.Tasks[i].ProjectID == id {
					d.Tasks[i].ProjectID = ""
				}
			}
			return nil
		},
	}.register(mux, s)
	registerSprintOps(mux, s)
	registerLabels(mux, s)
	reportPromptCollection().register(mux, s)
	registerReport(mux, ls, s)
	collection[Sprint]{name: "sprints", prefix: "s",
		list: func(d *Data) *[]Sprint { return &d.Sprints }, id: func(t *Sprint) *string { return &t.ID },
		onUpdate: func(d *Data, old, t *Sprint) error {
			if t.Active { // アクティブなスプリントは1つだけ
				for i := range d.Sprints {
					if d.Sprints[i].ID != t.ID {
						d.Sprints[i].Active = false
					}
				}
			}
			return nil
		},
		onDelete: func(d *Data, id string) error {
			for i := range d.Tasks {
				if d.Tasks[i].SprintID == id {
					d.Tasks[i].SprintID = ""
				}
			}
			return nil
		},
	}.register(mux, s)
	// 列は WIP 上限・名前の変更のみ(ID=ステータスは固定)
	mux.HandleFunc("PATCH /api/columns/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var p struct {
			Name *string `json:"name"`
			WIP  *int    `json:"wip"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		err := s.mutate(func(d *Data) error {
			for i := range d.Columns {
				if d.Columns[i].ID == id {
					if p.Name != nil && *p.Name != "" {
						d.Columns[i].Name = *p.Name
					}
					if p.WIP != nil && *p.WIP >= 0 {
						d.Columns[i].WIP = *p.WIP
					}
					return nil
				}
			}
			return notFound()
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	sub := webassets.FS()
	if _, err := fs.Stat(sub, "index.html"); err != nil {
		log.Printf("warn: 画面(web/dist)が埋め込まれていません。scripts/build.sh(Windows は scripts\\build.ps1)でビルドしてください")
	}
	static := http.FileServer(http.FS(sub))
	mux.Handle("GET /", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		static.ServeHTTP(w, r)
	}))

	log.Printf("taskboard listening on %s (data: %s, 添付上限 %dMB)", *addr, *dataPath, *maxUpload)
	fatal(http.ListenAndServe(*addr, logReq(mux)))
}

// fatal はエラーログに残してから終了する
func fatal(err error) {
	log.Printf("error: 起動できません: %v", err)
	os.Exit(1)
}
