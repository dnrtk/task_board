package server

// 起動設定の読み込み。優先順位は 引数 > 環境変数 > 設定ファイル > 既定値。

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
)

type Config struct {
	Addr        string `json:"addr"`        // 待ち受けアドレス(例 ":8080"、"127.0.0.1:9000")
	Data        string `json:"data"`        // データファイル。相対パスは設定ファイルのあるフォルダ基準
	MaxUploadMB int64  `json:"maxUploadMB"` // 添付1件あたりの上限(MB)
	LogDir      string `json:"logDir"`      // ログの出力先。空ならデータファイルと同じフォルダの logs
}

var defaultConfig = Config{Addr: ":8080", Data: "data.json", MaxUploadMB: 25}

const configName = "taskboard.json"

// loadConfig は設定を組み立て、どこから来たかの説明も返す。
func loadConfig(args []string) (Config, []string, error) {
	fs := flag.NewFlagSet("taskboard", flag.ExitOnError)
	cfgPath := fs.String("config", "", "設定ファイルのパス(省略時は実行ファイルと同じフォルダ、次に作業フォルダの "+configName+")")
	addr := fs.String("addr", defaultConfig.Addr, "待ち受けアドレス")
	data := fs.String("data", defaultConfig.Data, "データファイルのパス")
	maxUp := fs.Int64("max-upload-mb", defaultConfig.MaxUploadMB, "添付ファイル1件あたりの上限(MB)")
	logDir := fs.String("log-dir", "", "ログの出力先(省略時はデータファイルと同じフォルダの logs)")
	writeCfg := fs.Bool("write-config", false, "現在の設定を "+configName+" の形で標準出力に書き出して終了")
	_ = fs.Parse(args)

	cfg := defaultConfig
	var notes []string

	// 1) 設定ファイル
	path, explicit := *cfgPath, *cfgPath != ""
	if !explicit {
		path = os.Getenv("TASKBOARD_CONFIG")
		explicit = path != ""
	}
	if !explicit {
		for _, cand := range configCandidates() {
			if _, err := os.Stat(cand); err == nil {
				path = cand
				break
			}
		}
	}
	if path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			if explicit || !errors.Is(err, os.ErrNotExist) {
				return cfg, nil, fmt.Errorf("設定ファイル %s を読めません: %w", path, err)
			}
		} else {
			var fc Config
			dec := json.NewDecoder(bytes.NewReader(b))
			dec.DisallowUnknownFields() // 項目名の打ち間違いに気づけるように
			if err := dec.Decode(&fc); err != nil {
				return cfg, nil, fmt.Errorf("設定ファイル %s の書式が不正です: %w", path, err)
			}
			if fc.Addr != "" {
				cfg.Addr = fc.Addr
			}
			if fc.Data != "" {
				cfg.Data = fc.Data
				if !filepath.IsAbs(cfg.Data) {
					cfg.Data = filepath.Join(filepath.Dir(path), cfg.Data)
				}
			}
			if fc.MaxUploadMB > 0 {
				cfg.MaxUploadMB = fc.MaxUploadMB
			}
			if fc.LogDir != "" {
				cfg.LogDir = fc.LogDir
				if !filepath.IsAbs(cfg.LogDir) {
					cfg.LogDir = filepath.Join(filepath.Dir(path), cfg.LogDir)
				}
			}
			notes = append(notes, "設定ファイル: "+path)
		}
	}

	// 2) 環境変数
	if v := os.Getenv("TASKBOARD_ADDR"); v != "" {
		cfg.Addr = v
		notes = append(notes, "環境変数 TASKBOARD_ADDR")
	}
	if v := os.Getenv("TASKBOARD_DATA"); v != "" {
		cfg.Data = v
		notes = append(notes, "環境変数 TASKBOARD_DATA")
	}
	if v := os.Getenv("TASKBOARD_LOG_DIR"); v != "" {
		cfg.LogDir = v
		notes = append(notes, "環境変数 TASKBOARD_LOG_DIR")
	}
	if v := os.Getenv("TASKBOARD_MAX_UPLOAD_MB"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n <= 0 {
			return cfg, nil, fmt.Errorf("TASKBOARD_MAX_UPLOAD_MB は正の整数で指定してください: %q", v)
		}
		cfg.MaxUploadMB = n
		notes = append(notes, "環境変数 TASKBOARD_MAX_UPLOAD_MB")
	}

	// 3) 引数(明示的に指定されたものだけ上書き)
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "addr":
			cfg.Addr = *addr
		case "data":
			cfg.Data = *data
		case "max-upload-mb":
			cfg.MaxUploadMB = *maxUp
		case "log-dir":
			cfg.LogDir = *logDir
		default:
			return
		}
		notes = append(notes, "引数 -"+f.Name)
	})
	if cfg.MaxUploadMB <= 0 {
		return cfg, nil, errors.New("max-upload-mb は正の整数で指定してください")
	}

	if *writeCfg {
		b, _ := json.MarshalIndent(cfg, "", "  ")
		fmt.Println(string(b))
		os.Exit(0)
	}
	return cfg, notes, nil
}

func configCandidates() []string {
	var out []string
	if exe, err := os.Executable(); err == nil {
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
		out = append(out, filepath.Join(filepath.Dir(exe), configName))
	}
	if wd, err := os.Getwd(); err == nil {
		out = append(out, filepath.Join(wd, configName))
	}
	return out
}
