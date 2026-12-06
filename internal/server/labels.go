package server

import (
	"encoding/json"
	"net/http"
	"strings"
)

// 置き換えできる用語
var labelKeys = map[string]bool{
	"epic": true, "story": true, "task": true, "sprint": true, "points": true, "wip": true, "acceptance": true,
}

// PUT /api/labels  {"epic":"契約", "story":"", ...}  空文字の項目は既定の表記に戻す。送らなかった項目はそのまま。
func registerLabels(mux *http.ServeMux, s *Store) {
	mux.HandleFunc("PUT /api/labels", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		for k, v := range body {
			if !labelKeys[k] {
				writeErr(w, badReq("不明な項目です: "+k))
				return
			}
			if len([]rune(strings.TrimSpace(v))) > 16 {
				writeErr(w, badReq("表示名は16文字以内にしてください"))
				return
			}
		}
		err := s.mutate(func(d *Data) error {
			if d.Labels == nil {
				d.Labels = map[string]string{}
			}
			for k, v := range body {
				if v = strings.TrimSpace(v); v == "" {
					delete(d.Labels, k)
				} else {
					d.Labels[k] = v
				}
			}
			return nil
		})
		if err != nil {
			writeErr(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
