package server

import (
	"encoding/json"
	"net/http"
	"time"
)

// POST /api/tasks/{id}/move  親・並び順・プロジェクトをまとめて変える(ツリーでの移動用)。
// プロジェクトが変わる場合は子孫にも反映する(ツリーはルートのプロジェクトでまとめるため)。
func registerMove(mux *http.ServeMux, s *Store) {
	mux.HandleFunc("POST /api/tasks/{id}/move", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var body struct {
			ParentID  string  `json:"parentId"`
			ProjectID *string `json:"projectId"`
			Order     float64 `json:"order"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		type prev struct {
			ParentID  string  `json:"parentId"`
			ProjectID string  `json:"projectId"`
			Order     float64 `json:"order"`
		}
		var out prev
		err := s.mutate(func(d *Data) error {
			t := findTask(d, id)
			if t == nil {
				return notFound()
			}
			if body.ParentID != "" {
				if body.ParentID == id || findTask(d, body.ParentID) == nil || isDescendant(d, body.ParentID, id) {
					return badReq("自分自身や自分の子孫の下には移動できません")
				}
			}
			out = prev{t.ParentID, t.ProjectID, t.Order}
			proj := t.ProjectID
			if body.ParentID != "" {
				proj = findTask(d, body.ParentID).ProjectID // 親のプロジェクトに合わせる
			} else if body.ProjectID != nil {
				proj = *body.ProjectID
			}
			now := time.Now()
			t.ParentID, t.Order, t.UpdatedAt = body.ParentID, body.Order, now
			if proj != t.ProjectID {
				t.ProjectID = proj
				for i := range d.Tasks {
					if isDescendant(d, d.Tasks[i].ParentID, id) {
						d.Tasks[i].ProjectID, d.Tasks[i].UpdatedAt = proj, now
					}
				}
			}
			return nil
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"prev": out})
	})
}

// POST /api/tasks/bulk  {updates:[{id, patch}]}  複数タスクの部分更新を1回で(子タスクへの反映・元に戻す用)
func registerBulk(mux *http.ServeMux, s *Store) {
	tc := taskCollection()
	mux.HandleFunc("POST /api/tasks/bulk", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Updates []struct {
				ID    string         `json:"id"`
				Patch map[string]any `json:"patch"`
			} `json:"updates"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		n := 0
		err := s.mutate(func(d *Data) error {
			for _, u := range body.Updates {
				t := findTask(d, u.ID)
				if t == nil {
					continue // 途中で消えたものは無視
				}
				old := *t
				if err := merge(t, u.Patch); err != nil {
					return err
				}
				t.ID = u.ID
				if err := tc.onUpdate(d, &old, t); err != nil {
					return err
				}
				n++
			}
			return nil
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]int{"updated": n})
	})
}
