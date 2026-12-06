package server

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"

	"time"
)

const dateFmt = "2006-01-02"

// ---- 日次バックアップ ----

const backupKeep = 30

// backupDailyLocked は、その日最初の保存の直前に、保存前の data.json を backups/ に複製する。
func (s *Store) backupDailyLocked() {
	dir := filepath.Join(filepath.Dir(s.path), "backups")
	name := filepath.Join(dir, "data-"+time.Now().Format("20060102")+".json")
	if _, err := os.Stat(name); err == nil {
		return
	}
	b, err := os.ReadFile(s.path)
	if err != nil {
		return // 初回など、まだ元ファイルがない
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Printf("warn: バックアップに失敗しました: %v", err)
		return
	}
	if err := os.WriteFile(name, b, 0o644); err != nil {
		log.Printf("warn: バックアップに失敗しました: %v", err)
		return
	}
	files, _ := filepath.Glob(filepath.Join(dir, "data-*.json"))
	sort.Strings(files)
	for len(files) > backupKeep {
		_ = os.Remove(files[0])
		files = files[1:]
	}
}

// ---- スプリント操作 ----

var trailingNum = regexp.MustCompile(`^(.*?)(\d+)\s*$`)

func parseDate(s string) (time.Time, bool) {
	t, err := time.ParseInLocation(dateFmt, s, time.Local)
	return t, err == nil
}

// latestSprint は開始日が最も遅いスプリント(なければ最後に追加したもの)
func latestSprint(d *Data) *Sprint {
	var best *Sprint
	for i := range d.Sprints {
		sp := &d.Sprints[i]
		if best == nil || sp.Start >= best.Start {
			best = sp
		}
	}
	return best
}

// newNextSprintLocked は直近のスプリントの名前と期間から次のスプリントを作る。
func newNextSprintLocked(s *Store, d *Data) Sprint {
	today := time.Now()
	name, start, length := "Sprint 1", today, 14
	if last := latestSprint(d); last != nil {
		if m := trailingNum.FindStringSubmatch(last.Name); m != nil {
			n, _ := strconv.Atoi(m[2])
			name = m[1] + strconv.Itoa(n+1)
		} else {
			name = fmt.Sprintf("%s の次", last.Name)
		}
		ls, ok1 := parseDate(last.Start)
		le, ok2 := parseDate(last.End)
		if ok1 && ok2 && le.After(ls) {
			length = int(le.Sub(ls).Hours()/24+0.5) + 1
		}
		if ok2 {
			start = le.AddDate(0, 0, 1)
		}
	} else {
		name = "Sprint 1"
	}
	return Sprint{
		ID: s.newIDLocked("s"), Name: name,
		Start: start.Format(dateFmt), End: start.AddDate(0, 0, length-1).Format(dateFmt),
	}
}

func isDoneStatus(d *Data, status string) bool {
	for _, c := range d.Columns {
		if c.ID == status {
			return c.Done
		}
	}
	return false
}

func registerSprintOps(mux *http.ServeMux, s *Store) {
	// 次のスプリントを自動作成
	mux.HandleFunc("POST /api/sprints/next", func(w http.ResponseWriter, r *http.Request) {
		var out Sprint
		err := s.mutate(func(d *Data) error {
			out = newNextSprintLocked(s, d)
			if !hasActive(d) {
				out.Active = true
			}
			d.Sprints = append(d.Sprints, out)
			return nil
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, out)
	})

	// スプリントを締める: 未完了タスクを次のスプリントへ移し、次を「現在」にする
	mux.HandleFunc("POST /api/sprints/{id}/close", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var body struct {
			NextID string `json:"nextId"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		var res struct {
			Next  Sprint `json:"next"`
			Moved int    `json:"moved"`
		}
		err := s.mutate(func(d *Data) error {
			var cur *Sprint
			for i := range d.Sprints {
				if d.Sprints[i].ID == id {
					cur = &d.Sprints[i]
				}
			}
			if cur == nil {
				return notFound()
			}
			curID, curStart := cur.ID, cur.Start
			// 次のスプリント: 指定があればそれ、なければ開始日が後の未終了スプリントで最も早いもの、なければ作る
			nextID := body.NextID
			if nextID == "" {
				today := time.Now().Format(dateFmt)
				var cands []Sprint
				for _, sp := range d.Sprints {
					if sp.ID != curID && sp.Start > curStart && (sp.End == "" || sp.End >= today) {
						cands = append(cands, sp)
					}
				}
				sort.Slice(cands, func(i, j int) bool { return cands[i].Start < cands[j].Start })
				if len(cands) > 0 {
					nextID = cands[0].ID
				} else {
					n := newNextSprintLocked(s, d)
					d.Sprints = append(d.Sprints, n) // ここで cur のポインタは無効になる
					nextID = n.ID
				}
			}
			found := false
			for i := range d.Sprints {
				sp := &d.Sprints[i]
				sp.Active = sp.ID == nextID
				if sp.ID == nextID {
					res.Next, found = *sp, true
				}
			}
			if !found || nextID == curID {
				return badReq("次のスプリントの指定が不正です")
			}
			now := time.Now()
			for i := range d.Tasks {
				t := &d.Tasks[i]
				if t.SprintID == curID && t.Type != "epic" && !isDoneStatus(d, t.Status) {
					t.SprintID = nextID
					t.UpdatedAt = now
					res.Moved++
				}
			}
			return nil
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	})
}

func hasActive(d *Data) bool {
	for _, sp := range d.Sprints {
		if sp.Active {
			return true
		}
	}
	return false
}
