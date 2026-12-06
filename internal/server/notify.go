package server

// Teams への通知(担当変更のお知らせ)。
// 投稿先は Power Automate の Workflows「Webhook 要求を受信したらチャネルに投稿する」で発行した URL。
// URL には署名が含まれるため data.json とは別の notify.json(パーミッション 0600)に保存し、クライアントへは返さない。
// 投稿先はプロジェクトごとに指定でき、未指定のプロジェクトやプロジェクトなしのタスクはチームの既定へ投稿する。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const defaultTarget = "_default"

type notifyStore struct {
	mu       sync.Mutex
	path     string
	BaseURL  string            `json:"baseUrl"`  // 通知に載せる看板の URL。空ならブラウザで開いている URL
	Default  string            `json:"default"`  // チーム既定の Webhook URL
	Projects map[string]string `json:"projects"` // プロジェクト ID → Webhook URL
}

// クライアントに見せる形(URL は有無だけ)
type notifyView struct {
	BaseURL    string   `json:"baseUrl"`
	HasDefault bool     `json:"hasDefault"`
	Projects   []string `json:"projects"` // 投稿先を設定済みのプロジェクト ID
}

func openNotifyStore(path string) (*notifyStore, error) {
	ns := &notifyStore{path: path, Projects: map[string]string{}}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return ns, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, ns); err != nil {
		return nil, fmt.Errorf("%s の読み込みに失敗: %w", path, err)
	}
	if ns.Projects == nil {
		ns.Projects = map[string]string{}
	}
	return ns, nil
}

func (ns *notifyStore) saveLocked() error {
	b, err := json.MarshalIndent(ns, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(ns.path, b, 0o600)
}

func (ns *notifyStore) view() notifyView {
	ns.mu.Lock()
	defer ns.mu.Unlock()
	v := notifyView{BaseURL: ns.BaseURL, HasDefault: ns.Default != "", Projects: []string{}}
	for id, u := range ns.Projects {
		if u != "" {
			v.Projects = append(v.Projects, id)
		}
	}
	return v
}

// webhookFor はプロジェクトの投稿先を返す。なければ既定。どちらもなければ空。
func (ns *notifyStore) webhookFor(projectID string) string {
	ns.mu.Lock()
	defer ns.mu.Unlock()
	if u := ns.Projects[projectID]; projectID != "" && u != "" {
		return u
	}
	return ns.Default
}

func validWebhookURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return badReq("Webhook URL は https:// で始まる URL を指定してください")
	}
	return nil
}

func validBaseURL(raw string) error {
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return badReq("看板の URL は http:// または https:// で始まる URL を指定してください")
	}
	return nil
}

func registerNotify(mux *http.ServeMux, ns *notifyStore, s *Store) {
	mux.HandleFunc("GET /api/notify", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, ns.view())
	})
	mux.HandleFunc("PATCH /api/notify", func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			BaseURL *string `json:"baseUrl"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		if p.BaseURL != nil {
			v := strings.TrimRight(strings.TrimSpace(*p.BaseURL), "/")
			if err := validBaseURL(v); err != nil {
				writeErr(w, err)
				return
			}
			ns.mu.Lock()
			ns.BaseURL = v
			err := ns.saveLocked()
			ns.mu.Unlock()
			if err != nil {
				writeErr(w, err)
				return
			}
		}
		writeJSON(w, http.StatusOK, ns.view())
	})
	// target は "_default"(チームの既定)またはプロジェクト ID
	mux.HandleFunc("PUT /api/notify/webhooks/{target}", func(w http.ResponseWriter, r *http.Request) {
		target := r.PathValue("target")
		var p struct {
			URL string `json:"url"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		p.URL = strings.TrimSpace(p.URL)
		if err := validWebhookURL(p.URL); err != nil {
			writeErr(w, err)
			return
		}
		if target != defaultTarget && !projectExists(s, target) {
			writeErr(w, notFound())
			return
		}
		ns.mu.Lock()
		if target == defaultTarget {
			ns.Default = p.URL
		} else {
			ns.Projects[target] = p.URL
		}
		err := ns.saveLocked()
		ns.mu.Unlock()
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, ns.view())
	})
	mux.HandleFunc("DELETE /api/notify/webhooks/{target}", func(w http.ResponseWriter, r *http.Request) {
		target := r.PathValue("target")
		ns.mu.Lock()
		if target == defaultTarget {
			ns.Default = ""
		} else {
			delete(ns.Projects, target)
		}
		err := ns.saveLocked()
		ns.mu.Unlock()
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, ns.view())
	})
	mux.HandleFunc("POST /api/notify/webhooks/{target}/test", func(w http.ResponseWriter, r *http.Request) {
		target := r.PathValue("target")
		ns.mu.Lock()
		hook := ns.Default
		if target != defaultTarget {
			hook = ns.Projects[target]
		}
		ns.mu.Unlock()
		if hook == "" {
			writeErr(w, badReq("投稿先が設定されていません"))
			return
		}
		where := "チームの既定"
		if target != defaultTarget {
			where = "プロジェクト「" + projectName(s, target) + "」"
		}
		card := adaptiveCard([]any{
			textBlock("タスク看板からのテスト投稿です", map[string]any{"weight": "Bolder", "size": "Medium"}),
			textBlock(where+"の投稿先として設定されました。担当が変わったときのお知らせがこのチャネルに届きます。", nil),
		}, nil, nil)
		start := time.Now()
		if err := postWebhook(r.Context(), hook, card); err != nil {
			log.Printf("notify: テスト投稿に失敗 (%s): %v", target, err)
			writeErr(w, httpErr{http.StatusBadGateway, err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]int64{"ms": time.Since(start).Milliseconds()})
	})

	// 担当変更のお知らせ。変更自体は保存済みで、ここでは投稿だけを行う
	mux.HandleFunc("POST /api/tasks/{id}/notify-assign", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var p struct {
			Added   []string `json:"added"`   // 新しく担当になったメンバー ID(メンションする)
			Removed []string `json:"removed"` // 外れたメンバー ID
			Comment string   `json:"comment"` // 依頼者からの一言
			ActorID string   `json:"actorId"` // 変更した人(このブラウザの「自分」)
			Origin  string   `json:"origin"`  // ブラウザで開いている看板の URL(baseUrl 未設定時に使う)
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			writeErr(w, badReq("JSON が不正です"))
			return
		}
		if utf8.RuneCountInString(p.Comment) > 2000 {
			writeErr(w, badReq("コメントは 2000 文字以内にしてください"))
			return
		}
		var d Data
		if err := json.Unmarshal(s.snapshot(), &d); err != nil {
			writeErr(w, err)
			return
		}
		t := findTask(&d, id)
		if t == nil {
			writeErr(w, notFound())
			return
		}
		hook := ns.webhookFor(t.ProjectID)
		if hook == "" {
			writeErr(w, badReq("Teams の投稿先が設定されていません(設定 → Teams 通知)"))
			return
		}
		base := ns.view().BaseURL
		if base == "" {
			base = strings.TrimRight(p.Origin, "/")
		}
		if err := validBaseURL(base); err != nil || base == "" {
			writeErr(w, badReq("看板の URL がわかりません(設定 → Teams 通知 で指定してください)"))
			return
		}
		card, unmentioned := assignCard(&d, t, p.Added, p.Removed, p.ActorID, strings.TrimSpace(p.Comment), base)
		if err := postWebhook(r.Context(), hook, card); err != nil {
			log.Printf("notify: 担当変更の投稿に失敗 (task %s): %v", id, err)
			writeErr(w, httpErr{http.StatusBadGateway, err.Error()})
			return
		}
		log.Printf("notify: 担当変更を投稿しました (task %s, +%v -%v)", id, p.Added, p.Removed)
		writeJSON(w, http.StatusOK, map[string]any{"unmentioned": unmentioned})
	})
}

func projectExists(s *Store, id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.d.Projects {
		if p.ID == id {
			return true
		}
	}
	return false
}

func projectName(s *Store, id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.d.Projects {
		if p.ID == id {
			return p.Name
		}
	}
	return id
}

// ---- Adaptive Card ----

func textBlock(text string, opts map[string]any) map[string]any {
	b := map[string]any{"type": "TextBlock", "text": text, "wrap": true}
	for k, v := range opts {
		b[k] = v
	}
	return b
}

func adaptiveCard(body []any, actions []any, mentions []any) map[string]any {
	msteams := map[string]any{"width": "Full"}
	if len(mentions) > 0 {
		msteams["entities"] = mentions
	}
	content := map[string]any{
		"$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
		"type":    "AdaptiveCard",
		"version": "1.4",
		"body":    body,
		"msteams": msteams,
	}
	if len(actions) > 0 {
		content["actions"] = actions
	}
	return map[string]any{
		"type": "message",
		"attachments": []any{map[string]any{
			"contentType": "application/vnd.microsoft.card.adaptive",
			"contentUrl":  nil,
			"content":     content,
		}},
	}
}

// assignCard は担当変更のカードを組み立てる。Teams アドレス未登録でメンションできなかった人の名前も返す。
func assignCard(d *Data, t *Task, added, removed []string, actorID, comment, base string) (map[string]any, []string) {
	mem := map[string]Member{}
	for _, m := range d.Members {
		mem[m.ID] = m
	}
	name := func(id string) string {
		if m, ok := mem[id]; ok {
			return m.Name
		}
		return "(削除されたメンバー)"
	}
	names := func(ids []string) string {
		if len(ids) == 0 {
			return "なし"
		}
		out := make([]string, len(ids))
		for i, id := range ids {
			out[i] = name(id)
		}
		return strings.Join(out, "、")
	}

	var mentions []any
	var tags, unmentioned []string
	for _, id := range added {
		m, ok := mem[id]
		if !ok {
			continue
		}
		if m.TeamsID == "" {
			tags = append(tags, m.Name+" さん")
			unmentioned = append(unmentioned, m.Name)
			continue
		}
		tag := "<at>" + m.Name + "</at>"
		tags = append(tags, tag+" さん")
		mentions = append(mentions, map[string]any{
			"type": "mention", "text": tag,
			"mentioned": map[string]any{"id": m.TeamsID, "name": m.Name},
		})
	}

	actor := ""
	if m, ok := mem[actorID]; ok {
		actor = m.Name
	}
	head := "担当が変わりました"
	if actor != "" {
		head = actor + " さんが担当を変更しました"
	}

	body := []any{
		textBlock(head, map[string]any{"size": "Small", "isSubtle": true}),
		textBlock(t.Title, map[string]any{"weight": "Bolder", "size": "Large"}),
	}
	if len(tags) > 0 {
		body = append(body, textBlock(strings.Join(tags, " ")+" が新しく担当になりました。", nil))
	}
	if comment != "" {
		who := "コメント"
		if actor != "" {
			who = actor + " さんからのコメント"
		}
		body = append(body, map[string]any{
			"type": "Container", "style": "emphasis",
			"items": []any{
				textBlock(who, map[string]any{"size": "Small", "weight": "Bolder"}),
				textBlock(comment, nil),
			},
		})
	}

	// 変更内容
	before := map[string]bool{}
	for _, id := range t.Assignees {
		before[id] = true
	}
	for _, id := range added {
		delete(before, id)
	}
	for _, id := range removed {
		before[id] = true
	}
	prev := orderedIDs(d, before)
	facts := []any{
		fact("担当(変更前)", names(prev)),
		fact("担当(変更後)", names(t.Assignees)),
	}
	if len(added) > 0 {
		facts = append(facts, fact("追加", names(added)))
	}
	if len(removed) > 0 {
		facts = append(facts, fact("外れた人", names(removed)))
	}
	body = append(body, textBlock("変更内容", map[string]any{"weight": "Bolder", "spacing": "Medium"}),
		map[string]any{"type": "FactSet", "facts": facts})

	// チケット概要
	labels := d.Labels
	typeName := map[string]string{"epic": "Epic", "story": "Story", "task": "Task"}[t.Type]
	if v := labels[t.Type]; v != "" {
		typeName = v
	}
	sum := []any{fact("種別", typeName)}
	for _, c := range d.Columns {
		if c.ID == t.Status {
			sum = append(sum, fact("状態", c.Name))
		}
	}
	for _, p := range d.Projects {
		if p.ID == t.ProjectID {
			sum = append(sum, fact("プロジェクト", p.Name))
		}
	}
	if par := findTask(d, t.ParentID); par != nil {
		sum = append(sum, fact("親", par.Title))
	}
	for _, sp := range d.Sprints {
		if sp.ID == t.SprintID {
			lbl := "スプリント"
			if v := labels["sprint"]; v != "" {
				lbl = v
			}
			sum = append(sum, fact(lbl, sp.Name))
		}
	}
	switch {
	case t.Start != "" && t.Due != "":
		sum = append(sum, fact("期間", t.Start+" 〜 "+t.Due))
	case t.Due != "":
		sum = append(sum, fact("期限", t.Due))
	case t.Start != "":
		sum = append(sum, fact("開始", t.Start))
	}
	if n := len(t.Checklist); n > 0 {
		done := 0
		for _, c := range t.Checklist {
			if c.Done {
				done++
			}
		}
		lbl := "完了条件"
		if v := labels["acceptance"]; v != "" {
			lbl = v
		}
		sum = append(sum, fact(lbl, fmt.Sprintf("%d / %d 完了", done, n)))
	}
	body = append(body, textBlock("チケット概要", map[string]any{"weight": "Bolder", "spacing": "Medium"}),
		map[string]any{"type": "FactSet", "facts": sum})
	if note := excerpt(t.Note, 300); note != "" {
		body = append(body, textBlock(note, map[string]any{"isSubtle": true}))
	}

	link := base + "/#task=" + url.QueryEscape(t.ID)
	actions := []any{map[string]any{"type": "Action.OpenUrl", "title": "チケットを開く", "url": link}}
	return adaptiveCard(body, actions, mentions), unmentioned
}

func fact(title, value string) map[string]any {
	return map[string]any{"title": title, "value": value}
}

// orderedIDs はメンバー一覧の並び順で ID を返す(表示を安定させるため)
func orderedIDs(d *Data, set map[string]bool) []string {
	var out []string
	for _, m := range d.Members {
		if set[m.ID] {
			out = append(out, m.ID)
			delete(set, m.ID)
		}
	}
	for id := range set {
		out = append(out, id)
	}
	return out
}

func excerpt(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n]) + "…"
}

var notifyClient = &http.Client{Timeout: 15 * time.Second}

func postWebhook(ctx context.Context, hook string, payload any) error {
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hook, bytes.NewReader(b))
	if err != nil {
		return fmt.Errorf("投稿先の URL が不正です: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := notifyClient.Do(req)
	if err != nil {
		// url.Error は URL(署名入り)を含むので、画面へ返すエラーには中身だけを使う
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("Teams へ投稿できませんでした: %w", err)
	}
	defer res.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(res.Body, 1024))
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("Teams へ投稿できませんでした(HTTP %d): %s", res.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

func validateMember(m *Member) error {
	m.TeamsID = strings.TrimSpace(m.TeamsID)
	if m.TeamsID != "" && !strings.Contains(m.TeamsID, "@") {
		return badReq("Teams のアドレスはメールアドレス(UPN)の形式で入力してください")
	}
	return nil
}
