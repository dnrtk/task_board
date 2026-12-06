package server

// 動作ログ: logs/yyyymmdd.log(全部)と logs/yyyymmdd_error.log(WARN と ERROR だけ)。
// 月が変わったら前月までの分を logs/archive/yyyymm.zip にまとめて元ファイルは消す。

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"time"
)

type dailyLog struct {
	mu   sync.Mutex
	dir  string
	day  string
	all  *os.File
	errf *os.File
	arch sync.Mutex
}

// 行の種類は log.Printf の先頭の語で判定する("error: …" / "warn: …")
func isProblem(line []byte) bool {
	s := string(line)
	if i := strings.Index(s, " "); i >= 0 { // 日付
		s = s[i+1:]
		if j := strings.Index(s, " "); j >= 0 { // 時刻
			s = s[j+1:]
		}
	}
	s = strings.ToLower(s)
	return strings.HasPrefix(s, "error") || strings.HasPrefix(s, "warn") || strings.HasPrefix(s, "panic")
}

func setupLogging(dir string) (*dailyLog, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("ログフォルダ %s を作れません: %w", dir, err)
	}
	l := &dailyLog{dir: dir}
	log.SetFlags(log.Ldate | log.Ltime)
	log.SetOutput(l)
	go l.archive(time.Now().Format("200601"))
	return l, nil
}

func (l *dailyLog) Write(p []byte) (int, error) {
	_, _ = os.Stdout.Write(p)
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	day := now.Format("20060102")
	if day != l.day {
		prevMonth := ""
		if l.day != "" {
			prevMonth = l.day[:6]
		}
		l.closeLocked()
		l.day = day
		if prevMonth != "" && prevMonth != day[:6] {
			go l.archive(day[:6]) // 月が変わった
		}
	}
	if l.all == nil {
		l.all, _ = os.OpenFile(filepath.Join(l.dir, day+".log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	}
	if l.all != nil {
		_, _ = l.all.Write(p)
	}
	if isProblem(p) {
		if l.errf == nil { // エラーが出た日だけ作る
			l.errf, _ = os.OpenFile(filepath.Join(l.dir, day+"_error.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
		}
		if l.errf != nil {
			_, _ = l.errf.Write(p)
		}
	}
	return len(p), nil
}

func (l *dailyLog) closeLocked() {
	if l.all != nil {
		l.all.Close()
		l.all = nil
	}
	if l.errf != nil {
		l.errf.Close()
		l.errf = nil
	}
}

var logName = regexp.MustCompile(`^(\d{6})\d{2}(_error)?\.log$`)

// archive は curMonth より前の月のログを月ごとに zip にまとめ、元ファイルを消す。
// すでに zip がある月は中身を引き継いで追記する。
func (l *dailyLog) archive(curMonth string) {
	l.arch.Lock()
	defer l.arch.Unlock()
	entries, err := os.ReadDir(l.dir)
	if err != nil {
		return
	}
	byMonth := map[string][]string{}
	for _, e := range entries {
		if m := logName.FindStringSubmatch(e.Name()); m != nil && !e.IsDir() && m[1] < curMonth {
			byMonth[m[1]] = append(byMonth[m[1]], e.Name())
		}
	}
	if len(byMonth) == 0 {
		return
	}
	adir := filepath.Join(l.dir, "archive")
	if err := os.MkdirAll(adir, 0o755); err != nil {
		log.Printf("error: ログのアーカイブ先を作れません: %v", err)
		return
	}
	months := make([]string, 0, len(byMonth))
	for m := range byMonth {
		months = append(months, m)
	}
	sort.Strings(months)
	for _, m := range months {
		files := byMonth[m]
		sort.Strings(files)
		if err := zipLogs(filepath.Join(adir, m+".zip"), l.dir, files); err != nil {
			log.Printf("error: %s のログをまとめられませんでした: %v", m, err)
			continue
		}
		for _, f := range files {
			_ = os.Remove(filepath.Join(l.dir, f))
		}
		log.Printf("logs: %s 分のログ %d 件を archive/%s.zip にまとめました", m, len(files), m)
	}
}

func zipLogs(dst, dir string, files []string) error {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	have := map[string]bool{}
	// 既存の zip の中身を引き継ぐ
	if zr, err := zip.OpenReader(dst); err == nil {
		for _, f := range zr.File {
			have[f.Name] = true
			r, err := f.Open()
			if err != nil {
				zr.Close()
				return err
			}
			w, err := zw.CreateHeader(&f.FileHeader)
			if err == nil {
				_, err = io.Copy(w, r)
			}
			r.Close()
			if err != nil {
				zr.Close()
				return err
			}
		}
		zr.Close()
	}
	for _, name := range files {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return err
		}
		entry := name
		for i := 2; have[entry]; i++ { // 同名がすでにあれば別名で
			entry = strings.TrimSuffix(name, ".log") + fmt.Sprintf("-%d.log", i)
		}
		have[entry] = true
		h := &zip.FileHeader{Name: entry, Method: zip.Deflate, Modified: time.Now()}
		w, err := zw.CreateHeader(h)
		if err != nil {
			return err
		}
		if _, err := w.Write(b); err != nil {
			return err
		}
	}
	if err := zw.Close(); err != nil {
		return err
	}
	return writeFileAtomic(dst, buf.Bytes(), 0o644)
}

// ---- リクエストログ ----

type statusRec struct {
	http.ResponseWriter
	code int
}

func (s *statusRec) WriteHeader(c int) { s.code = c; s.ResponseWriter.WriteHeader(c) }
func (s *statusRec) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}
func (s *statusRec) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// 変更系のリクエストとエラーになったリクエストを記録する(画面の再読込などの GET は量が多いので記録しない)。
// 想定外の panic は 500 を返してエラーログに残す。
func logReq(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRec{ResponseWriter: w, code: 200}
		defer func() {
			if v := recover(); v != nil {
				log.Printf("panic: %s %s: %v\n%s", r.Method, r.URL.Path, v, debug.Stack())
				http.Error(rec, "サーバーエラー", http.StatusInternalServerError)
				rec.code = 500
			}
			ms := time.Since(start).Milliseconds()
			ip := r.Header.Get("X-Forwarded-For")
			if ip == "" {
				ip = r.RemoteAddr
			}
			switch {
			case rec.code >= 500:
				log.Printf("error: %s %s %d %dms %s", r.Method, r.URL.Path, rec.code, ms, ip)
			case rec.code >= 400:
				log.Printf("warn: %s %s %d %dms %s", r.Method, r.URL.Path, rec.code, ms, ip)
			case r.Method != http.MethodGet:
				log.Printf("%s %s %d %dms %s", r.Method, r.URL.Path, rec.code, ms, ip)
			}
		}()
		h.ServeHTTP(rec, r)
	})
}
