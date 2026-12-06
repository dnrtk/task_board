package server

// LLM 接続先の管理と、タスク分解などの提案(AI アシスト)。
// 接続先は data.json とは別の llm.json(パーミッション 0600)に保存し、API キーはクライアントへ返さない。
// LLM 呼び出しは必ずこのサーバー経由(キーをブラウザに渡さない・社内 LLM へ CORS なしで届く)。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type LLMConn struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Type       string `json:"type"` // openai | azure | anthropic
	BaseURL    string `json:"baseUrl"`
	Model      string `json:"model"`
	APIKey     string `json:"apiKey,omitempty"`
	APIVersion string `json:"apiVersion,omitempty"` // azure 用
	JSONMode   bool   `json:"jsonMode"`             // OpenAI 互換で response_format=json_object を送る
	TimeoutSec int    `json:"timeoutSec"`
	Default    bool   `json:"default"`
}

// クライアントに見せる形(キーは有無だけ)
type llmView struct {
	LLMConn
	APIKey string `json:"apiKey,omitempty"` // 常に空
	HasKey bool   `json:"hasKey"`
}

type llmStore struct {
	mu     sync.Mutex
	path   string
	NextID int       `json:"nextId"`
	Conns  []LLMConn `json:"conns"`
}

func openLLMStore(path string) (*llmStore, error) {
	ls := &llmStore{path: path}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return ls, nil
	}
	if err != nil {
		return nil, err
	}
	return ls, json.Unmarshal(b, ls)
}

func (ls *llmStore) saveLocked() error {
	b, _ := json.MarshalIndent(ls, "", "  ")
	return writeFileAtomic(ls.path, b, 0o600)
}

func (ls *llmStore) views() []llmView {
	out := make([]llmView, 0, len(ls.Conns))
	for _, c := range ls.Conns {
		out = append(out, llmView{LLMConn: c, HasKey: c.APIKey != ""})
	}
	return out
}

func (ls *llmStore) find(id string) (LLMConn, bool) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	for _, c := range ls.Conns {
		if c.ID == id {
			return c, true
		}
	}
	return LLMConn{}, false
}

func normalizeConn(c *LLMConn) error {
	c.Name = strings.TrimSpace(c.Name)
	c.BaseURL = strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	c.Model = strings.TrimSpace(c.Model)
	if c.Name == "" {
		return badReq("名前は必須です")
	}
	switch c.Type {
	case "openai", "azure", "anthropic":
	case "":
		c.Type = "openai"
	default:
		return badReq("種類は openai / azure / anthropic のいずれかです")
	}
	if c.Type != "anthropic" && c.BaseURL == "" {
		return badReq("ベースURLは必須です")
	}
	if c.Model == "" {
		return badReq("モデル(Azure はデプロイ名)は必須です")
	}
	if c.TimeoutSec <= 0 {
		c.TimeoutSec = 120
	}
	return nil
}

func (ls *llmStore) setDefaultLocked(id string) {
	for i := range ls.Conns {
		ls.Conns[i].Default = ls.Conns[i].ID == id
	}
}

func registerLLM(mux *http.ServeMux, ls *llmStore, s *Store) {
	mux.HandleFunc("GET /api/llm", func(w http.ResponseWriter, r *http.Request) {
		ls.mu.Lock()
		defer ls.mu.Unlock()
		writeJSON(w, http.StatusOK, ls.views())
	})
	mux.HandleFunc("POST /api/llm", func(w http.ResponseWriter, r *http.Request) {
		var c LLMConn
		if err := json.NewDecoder(r.Body).Decode(&c); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		if err := normalizeConn(&c); err != nil {
			writeErr(w, err)
			return
		}
		ls.mu.Lock()
		defer ls.mu.Unlock()
		ls.NextID++
		c.ID = "l" + strconv.Itoa(ls.NextID)
		if len(ls.Conns) == 0 {
			c.Default = true
		}
		ls.Conns = append(ls.Conns, c)
		if c.Default {
			ls.setDefaultLocked(c.ID)
		}
		if err := ls.saveLocked(); err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, llmView{LLMConn: c, HasKey: c.APIKey != ""})
	})
	mux.HandleFunc("PATCH /api/llm/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		patch := map[string]any{}
		if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		ls.mu.Lock()
		defer ls.mu.Unlock()
		for i := range ls.Conns {
			if ls.Conns[i].ID != id {
				continue
			}
			c := ls.Conns[i]
			key := c.APIKey
			// apiKey: 空文字や未指定なら据え置き、clearKey=true で削除
			if v, ok := patch["apiKey"].(string); ok && v != "" {
				key = v
			}
			if v, _ := patch["clearKey"].(bool); v {
				key = ""
			}
			delete(patch, "apiKey")
			delete(patch, "clearKey")
			if err := merge(&c, patch); err != nil {
				writeErr(w, err)
				return
			}
			c.ID, c.APIKey = id, key
			if err := normalizeConn(&c); err != nil {
				writeErr(w, err)
				return
			}
			ls.Conns[i] = c
			if c.Default {
				ls.setDefaultLocked(id)
			}
			if err := ls.saveLocked(); err != nil {
				writeErr(w, err)
				return
			}
			writeJSON(w, http.StatusOK, llmView{LLMConn: c, HasKey: c.APIKey != ""})
			return
		}
		writeErr(w, notFound())
	})
	mux.HandleFunc("DELETE /api/llm/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		ls.mu.Lock()
		defer ls.mu.Unlock()
		for i := range ls.Conns {
			if ls.Conns[i].ID == id {
				wasDefault := ls.Conns[i].Default
				ls.Conns = append(ls.Conns[:i:i], ls.Conns[i+1:]...)
				if wasDefault && len(ls.Conns) > 0 {
					ls.Conns[0].Default = true
				}
				if err := ls.saveLocked(); err != nil {
					writeErr(w, err)
					return
				}
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		writeErr(w, notFound())
	})
	mux.HandleFunc("POST /api/llm/{id}/test", func(w http.ResponseWriter, r *http.Request) {
		c, ok := ls.find(r.PathValue("id"))
		if !ok {
			writeErr(w, notFound())
			return
		}
		start := time.Now()
		out, err := callLLM(r.Context(), c, "あなたは接続テスト用の応答者です。", "「OK」とだけ返してください。", false)
		if err != nil {
			writeErr(w, httpErr{http.StatusBadGateway, err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ms": time.Since(start).Milliseconds(), "reply": truncate(stripThink(out), 200)})
	})
	mux.HandleFunc("POST /api/assist", func(w http.ResponseWriter, r *http.Request) { handleAssist(w, r, ls, s) })
}

// ---- AI アシスト ----

type assistReq struct {
	ConnectionID string `json:"connectionId"`
	TaskID       string `json:"taskId"` // 既存タスクなら(既存の子を重複回避に使う)
	Draft        struct {
		Title     string `json:"title"`
		Type      string `json:"type"`
		Note      string `json:"note"`
		ParentID  string `json:"parentId"`
		ProjectID string `json:"projectId"`
	} `json:"draft"`
	Instruction string `json:"instruction"`
}

type Suggestion struct {
	Summary    string        `json:"summary"`
	Work       []string      `json:"work"`
	Acceptance []string      `json:"acceptance"`
	Subtasks   []SubtaskSugg `json:"subtasks"`
}

type SubtaskSugg struct {
	Title      string   `json:"title"`
	Type       string   `json:"type"`
	Points     float64  `json:"points"`
	Work       []string `json:"work"`
	Acceptance []string `json:"acceptance"`
}

const assistSystem = `あなたはソフトウェア開発チームのテックリード兼スクラムマスターです。
与えられたチケットを、チームがすぐ着手できる形に整理してください。

出力は次の形の JSON オブジェクト1つだけにしてください。前置き・説明・コードフェンスは書かないこと。
{
  "summary": "チケットの狙いを1文で",
  "work": ["このチケット自体で行う作業内容(具体的な手順)"],
  "acceptance": ["このチケットの完了条件(第三者が検証できる形)"],
  "subtasks": [
    {"title": "子チケットのタイトル", "type": "story または task", "points": 1,
     "work": ["子チケットの作業内容"], "acceptance": ["子チケットの完了条件"]}
  ]
}

ルール:
- すべて日本語。タイトルは動詞で終える短い名詞句(例:「ヘルスチェックAPIを実装する」)。
- 子チケットは3〜7個。1つあたり1〜2日で終わる粒度にし、互いに重複させない。
- 親が Epic なら子は story、Story または Task なら子は task。
- 既存の子チケットと同じ内容は出さない。
- points は相対見積りで 1, 2, 3, 5, 8 のいずれか。
- 完了条件は「〜できること」「〜が確認できること」の形で、曖昧な表現(適切に、など)を避ける。
- 情報が足りない部分は推測で埋めず、work に「〜を確認する」として含める。`

func handleAssist(w http.ResponseWriter, r *http.Request, ls *llmStore, s *Store) {
	var req assistReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, badReq("JSON が不正です"))
		return
	}
	if strings.TrimSpace(req.Draft.Title) == "" {
		writeErr(w, badReq("タイトルを入力してから提案を依頼してください"))
		return
	}
	c, ok := ls.find(req.ConnectionID)
	if !ok {
		writeErr(w, badReq("AI 接続先が見つかりません。設定で接続先を追加してください"))
		return
	}

	user := buildAssistPrompt(&req, s)
	raw, err := callLLM(r.Context(), c, assistSystem, user, true)
	if err != nil {
		writeErr(w, httpErr{http.StatusBadGateway, err.Error()})
		return
	}
	sg, err := parseSuggestion(raw)
	if err != nil {
		writeErr(w, httpErr{http.StatusBadGateway, "LLM の応答を解釈できませんでした: " + err.Error() + " / 応答: " + truncate(raw, 300)})
		return
	}
	childType := "task"
	if req.Draft.Type == "epic" {
		childType = "story"
	}
	for i := range sg.Subtasks {
		st := &sg.Subtasks[i]
		if st.Type != "story" && st.Type != "task" {
			st.Type = childType
		}
	}
	writeJSON(w, http.StatusOK, sg)
}

func buildAssistPrompt(req *assistReq, s *Store) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := &s.d
	var b strings.Builder
	typeName := map[string]string{"epic": "Epic", "story": "Story", "task": "Task"}[req.Draft.Type]
	if typeName == "" {
		typeName = "Task"
	}
	fmt.Fprintf(&b, "# 対象チケット\n種別: %s\nタイトル: %s\n", typeName, req.Draft.Title)
	for _, p := range d.Projects {
		if p.ID == req.Draft.ProjectID {
			fmt.Fprintf(&b, "プロジェクト: %s\n", p.Name)
		}
	}
	// 親の系譜
	var chain []string
	for id, n := req.Draft.ParentID, 0; id != "" && n < 20; n++ {
		t := findTask(d, id)
		if t == nil {
			break
		}
		chain = append([]string{fmt.Sprintf("%s「%s」", typeName2(t.Type), t.Title)}, chain...)
		id = t.ParentID
	}
	if len(chain) > 0 {
		fmt.Fprintf(&b, "上位チケット: %s\n", strings.Join(chain, " > "))
	}
	if n := strings.TrimSpace(req.Draft.Note); n != "" {
		fmt.Fprintf(&b, "\n# メモ(現在の記述)\n%s\n", truncate(n, 4000))
	}
	if req.TaskID != "" {
		var kids []string
		for _, t := range d.Tasks {
			if t.ParentID == req.TaskID {
				kids = append(kids, "- "+t.Title)
			}
		}
		if len(kids) > 0 {
			fmt.Fprintf(&b, "\n# 既存の子チケット(重複させないこと)\n%s\n", strings.Join(kids, "\n"))
		}
	}
	if in := strings.TrimSpace(req.Instruction); in != "" {
		fmt.Fprintf(&b, "\n# 依頼者からの補足指示\n%s\n", truncate(in, 2000))
	}
	return b.String()
}

func typeName2(t string) string {
	switch t {
	case "epic":
		return "Epic"
	case "story":
		return "Story"
	}
	return "Task"
}

var thinkRe = regexp.MustCompile(`(?s)<think>.*?</think>`)

// 推論モデル(Qwen 等)の <think> ブロックを除去
func stripThink(s string) string { return strings.TrimSpace(thinkRe.ReplaceAllString(s, "")) }

func parseSuggestion(raw string) (*Suggestion, error) {
	s := stripThink(raw)
	i, j := strings.Index(s, "{"), strings.LastIndex(s, "}")
	if i < 0 || j <= i {
		return nil, errors.New("JSON が含まれていません")
	}
	var sg Suggestion
	if err := json.Unmarshal([]byte(s[i:j+1]), &sg); err != nil {
		return nil, err
	}
	clean := func(l []string) []string {
		out := l[:0]
		for _, v := range l {
			if v = strings.TrimSpace(v); v != "" {
				out = append(out, v)
			}
		}
		return out
	}
	sg.Work, sg.Acceptance = clean(sg.Work), clean(sg.Acceptance)
	subs := sg.Subtasks[:0]
	for _, st := range sg.Subtasks {
		st.Title = strings.TrimSpace(st.Title)
		if st.Title == "" {
			continue
		}
		st.Work, st.Acceptance = clean(st.Work), clean(st.Acceptance)
		subs = append(subs, st)
	}
	sg.Subtasks = subs
	if sg.Work == nil {
		sg.Work = []string{}
	}
	if sg.Acceptance == nil {
		sg.Acceptance = []string{}
	}
	if sg.Subtasks == nil {
		sg.Subtasks = []SubtaskSugg{}
	}
	return &sg, nil
}

// ---- プロバイダ別の呼び出し ----

var llmHTTP = &http.Client{} // Transport はデフォルト(HTTPS_PROXY 等の環境変数を尊重)

func callLLM(ctx context.Context, c LLMConn, system, user string, wantJSON bool) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Duration(c.TimeoutSec)*time.Second)
	defer cancel()
	switch c.Type {
	case "anthropic":
		return callAnthropic(ctx, c, system, user)
	default:
		out, status, err := callOpenAI(ctx, c, system, user, wantJSON && c.JSONMode, false)
		// response_format 非対応のサーバー向けに、400 なら外して再試行
		if err != nil && status == http.StatusBadRequest && wantJSON && c.JSONMode {
			out, status, err = callOpenAI(ctx, c, system, user, false, false)
		}
		// 小さいモデルが同じ出力を繰り返して打ち切られた(Ollama の "token repeat limit" など)。
		// JSON モードを外し、繰り返しを抑える指定を付けてもう一度だけ試す
		if err != nil && isRepeatErr(err) && ctx.Err() == nil {
			log.Printf("warn: LLM(%s)が出力の繰り返しで停止したため、条件を変えて再試行します", c.Name)
			out, _, err = callOpenAI(ctx, c, system, user, false, true)
			if err != nil && isRepeatErr(err) {
				return "", errors.New("モデルが同じ内容を繰り返し出力したため、途中で止まりました(条件を変えて再試行しましたが改善しませんでした)。" +
					"小さいモデルで起きやすい現象です。より大きいモデルに切り替えるか、補足指示で「子タスクは3つまで」のように出力を短くするよう頼んでみてください")
			}
		}
		return out, err
	}
}

func isRepeatErr(err error) bool {
	m := strings.ToLower(err.Error())
	return strings.Contains(m, "repeat") || strings.Contains(m, "repetition")
}

func callOpenAI(ctx context.Context, c LLMConn, system, user string, jsonMode, antiRepeat bool) (string, int, error) {
	body := map[string]any{
		"messages": []map[string]string{
			{"role": "system", "content": system},
			{"role": "user", "content": user},
		},
		"temperature": 0.2,
	}
	if jsonMode {
		body["response_format"] = map[string]string{"type": "json_object"}
	}
	if antiRepeat {
		body["temperature"] = 0.5
		body["frequency_penalty"] = 0.5
		body["presence_penalty"] = 0.3
	}
	var url string
	hdr := http.Header{}
	if c.Type == "azure" {
		ver := c.APIVersion
		if ver == "" {
			ver = "2024-10-21"
		}
		url = fmt.Sprintf("%s/openai/deployments/%s/chat/completions?api-version=%s", c.BaseURL, c.Model, ver)
		hdr.Set("api-key", c.APIKey)
	} else {
		body["model"] = c.Model
		url = c.BaseURL + "/chat/completions"
		if c.APIKey != "" {
			hdr.Set("Authorization", "Bearer "+c.APIKey)
		}
	}
	var res struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	status, err := postJSON(ctx, url, hdr, body, &res)
	if err != nil {
		return "", status, err
	}
	if len(res.Choices) == 0 {
		return "", status, errors.New("LLM の応答が空でした")
	}
	return res.Choices[0].Message.Content, status, nil
}

func callAnthropic(ctx context.Context, c LLMConn, system, user string) (string, error) {
	base := c.BaseURL
	if base == "" {
		base = "https://api.anthropic.com"
	}
	hdr := http.Header{}
	hdr.Set("x-api-key", c.APIKey)
	hdr.Set("anthropic-version", "2023-06-01")
	body := map[string]any{
		"model": c.Model, "max_tokens": 4096, "system": system, "temperature": 0.2,
		"messages": []map[string]string{{"role": "user", "content": user}},
	}
	var res struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if _, err := postJSON(ctx, base+"/v1/messages", hdr, body, &res); err != nil {
		return "", err
	}
	var b strings.Builder
	for _, p := range res.Content {
		if p.Type == "text" {
			b.WriteString(p.Text)
		}
	}
	if b.Len() == 0 {
		return "", errors.New("LLM の応答が空でした")
	}
	return b.String(), nil
}

func postJSON(ctx context.Context, url string, hdr http.Header, body any, out any) (int, error) {
	buf, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(buf))
	if err != nil {
		return 0, fmt.Errorf("URL が不正です: %w", err)
	}
	req.Header = hdr
	req.Header.Set("Content-Type", "application/json")
	resp, err := llmHTTP.Do(req)
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return 0, errors.New("LLM の応答がタイムアウトしました")
		}
		if errors.Is(ctx.Err(), context.Canceled) {
			return 0, errors.New("キャンセルされました")
		}
		return 0, fmt.Errorf("LLM に接続できません: %v", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if resp.StatusCode/100 != 2 {
		return resp.StatusCode, fmt.Errorf("LLM がエラーを返しました(HTTP %d): %s", resp.StatusCode, truncate(string(b), 300))
	}
	if err := json.Unmarshal(b, out); err != nil {
		return resp.StatusCode, fmt.Errorf("LLM の応答形式が想定外です: %s", truncate(string(b), 200))
	}
	return resp.StatusCode, nil
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}
