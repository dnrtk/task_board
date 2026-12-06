package server

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ---- チェックリスト ----

type CheckItem struct {
	ID    string `json:"id"`
	Text  string `json:"text"`
	Done  bool   `json:"done"`
	Depth int    `json:"depth"` // 入れ子の深さ(0〜4)。直前の項目より2段以上深くはできない
}

func randID(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func normalizeChecklist(in []CheckItem) []CheckItem {
	out := make([]CheckItem, 0, len(in))
	prev := -1
	for _, c := range in {
		c.Text = strings.TrimSpace(c.Text)
		if c.Text == "" {
			continue
		}
		if c.ID == "" {
			c.ID = randID(6)
		}
		if c.Depth < 0 {
			c.Depth = 0
		}
		if c.Depth > 4 {
			c.Depth = 4
		}
		if c.Depth > prev+1 {
			c.Depth = prev + 1
		}
		prev = c.Depth
		out = append(out, c)
	}
	return out
}

// ---- 添付ファイル ----

type Attachment struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	Size       int64     `json:"size"`
	Type       string    `json:"type"`
	UploadedAt time.Time `json:"uploadedAt"`
}

var filesDir = "files"

func taskDir(taskID string) string { return filepath.Join(filesDir, filepath.Base(taskID)) }

func removeTaskFiles(taskID string) {
	if taskID == "" || strings.ContainsAny(taskID, `/\.`) {
		return
	}
	_ = os.RemoveAll(taskDir(taskID))
}

// ブラウザ内で表示してよい種類(それ以外はダウンロードさせる。HTML/SVG によるスクリプト実行を防ぐ)
var inlineTypes = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "application/pdf": true,
	"text/plain": true,
}

func cleanName(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, `\`, "/"))
	name = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, name)
	if name == "" || name == "." {
		name = "file"
	}
	if r := []rune(name); len(r) > 120 {
		name = string(r[:120])
	}
	return name
}

func registerAttachments(mux *http.ServeMux, s *Store, maxMB int64) {
	maxBytes := maxMB << 20

	mux.HandleFunc("POST /api/tasks/{id}/attachments", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		r.Body = http.MaxBytesReader(w, r.Body, maxBytes*10+(1<<20))
		mr, err := r.MultipartReader()
		if err != nil {
			writeErr(w, badReq("multipart/form-data で送ってください"))
			return
		}
		s.mu.Lock()
		exists := findTask(&s.d, id) != nil
		s.mu.Unlock()
		if !exists {
			writeErr(w, notFound())
			return
		}
		dir := taskDir(id)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			writeErr(w, err)
			return
		}
		var added []Attachment
		cleanup := func() {
			for _, a := range added {
				_ = os.Remove(filepath.Join(dir, a.ID))
			}
		}
		for {
			part, err := mr.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				cleanup()
				writeErr(w, badReq("アップロードに失敗しました(合計サイズが大きすぎる可能性があります)"))
				return
			}
			if part.FormName() != "file" || part.FileName() == "" {
				continue
			}
			a := Attachment{ID: randID(8), Name: cleanName(part.FileName()), UploadedAt: time.Now()}
			a.Type = part.Header.Get("Content-Type")
			if a.Type == "" || a.Type == "application/octet-stream" {
				if t := mime.TypeByExtension(strings.ToLower(filepath.Ext(a.Name))); t != "" {
					a.Type = t
				}
			}
			f, err := os.OpenFile(filepath.Join(dir, a.ID), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
			if err != nil {
				cleanup()
				writeErr(w, err)
				return
			}
			n, err := io.Copy(f, io.LimitReader(part, maxBytes+1))
			f.Close()
			if err != nil || n > maxBytes {
				_ = os.Remove(filepath.Join(dir, a.ID))
				cleanup()
				if n > maxBytes {
					writeErr(w, badReq(fmt.Sprintf("「%s」が大きすぎます(上限 %dMB)", a.Name, maxMB)))
				} else {
					writeErr(w, badReq("アップロードが途中で切れました"))
				}
				return
			}
			a.Size = n
			added = append(added, a)
		}
		if len(added) == 0 {
			writeErr(w, badReq("ファイルがありません"))
			return
		}
		err = s.mutate(func(d *Data) error {
			t := findTask(d, id)
			if t == nil {
				return notFound()
			}
			t.Attachments = append(t.Attachments, added...)
			t.UpdatedAt = time.Now()
			return nil
		})
		if err != nil {
			cleanup()
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, added)
	})

	mux.HandleFunc("DELETE /api/tasks/{id}/attachments/{aid}", func(w http.ResponseWriter, r *http.Request) {
		id, aid := r.PathValue("id"), r.PathValue("aid")
		err := s.mutate(func(d *Data) error {
			t := findTask(d, id)
			if t == nil {
				return notFound()
			}
			for i, a := range t.Attachments {
				if a.ID == aid {
					t.Attachments = append(t.Attachments[:i:i], t.Attachments[i+1:]...)
					_ = os.Remove(filepath.Join(taskDir(id), filepath.Base(aid)))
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

	mux.HandleFunc("GET /files/{id}/{aid}", func(w http.ResponseWriter, r *http.Request) {
		id, aid := r.PathValue("id"), r.PathValue("aid")
		s.mu.Lock()
		var att *Attachment
		if t := findTask(&s.d, id); t != nil {
			for _, a := range t.Attachments {
				if a.ID == aid {
					a := a
					att = &a
				}
			}
		}
		s.mu.Unlock()
		if att == nil {
			http.NotFound(w, r)
			return
		}
		f, err := os.Open(filepath.Join(taskDir(id), filepath.Base(aid)))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		disp := "attachment"
		ctype := att.Type
		if inlineTypes[ctype] {
			disp = "inline"
		} else {
			ctype = "application/octet-stream"
		}
		w.Header().Set("Content-Type", ctype)
		w.Header().Set("Content-Disposition", fmt.Sprintf(`%s; filename*=UTF-8''%s`, disp, url.PathEscape(att.Name)))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if ctype != "application/pdf" { // PDF は sandbox を付けると Chrome のビューアが開けない
			w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
		}
		w.Header().Set("Cache-Control", "private, max-age=86400")
		http.ServeContent(w, r, "", att.UploadedAt, f)
	})
}
