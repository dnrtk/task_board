package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAssignCard(t *testing.T) {
	d := seed()
	d.Members[1].TeamsID = "suzuki@example.com" // 鈴木はメンション可、高橋は未登録
	task := findTask(&d, "t5")                  // 負荷試験: 担当 m3 → m2, m3 に変わった想定
	task.Assignees = []string{"m2", "m3"}
	task.Note = "背景の説明"

	card, unmentioned := assignCard(&d, task, []string{"m2"}, nil, "m1", "レビューお願いします", "http://board.example:8080")
	var buf strings.Builder
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false) // <at> をそのまま比べるため
	_ = enc.Encode(card)
	s := buf.String()

	for _, want := range []string{
		`"type":"message"`,
		`"contentType":"application/vnd.microsoft.card.adaptive"`,
		"<at>鈴木</at> さん",
		`"id":"suzuki@example.com"`,
		"佐藤 さんが担当を変更しました",
		"レビューお願いします",
		"負荷試験",
		"背景の説明",
		`"url":"http://board.example:8080/#task=t5"`,
	} {
		if !strings.Contains(s, want) {
			t.Errorf("カードに %q が含まれていません: %s", want, s)
		}
	}
	if len(unmentioned) != 0 {
		t.Errorf("unmentioned = %v, want empty", unmentioned)
	}

	// Teams アドレス未登録の人はメンションせず、名前で返す
	_, unmentioned = assignCard(&d, task, []string{"m3"}, []string{"m1"}, "", "", "http://x")
	if len(unmentioned) != 1 || unmentioned[0] != "高橋" {
		t.Errorf("unmentioned = %v, want [高橋]", unmentioned)
	}
}

func TestPostWebhook(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &got)
		if r.URL.Path == "/ng" {
			http.Error(w, "bad card", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusAccepted) // Workflows は 202 を返す
	}))
	defer srv.Close()

	if err := postWebhook(context.Background(), srv.URL+"/ok", map[string]any{"type": "message"}); err != nil {
		t.Fatalf("postWebhook: %v", err)
	}
	if got["type"] != "message" {
		t.Errorf("送信内容が届いていません: %v", got)
	}
	err := postWebhook(context.Background(), srv.URL+"/ng", map[string]any{})
	if err == nil || !strings.Contains(err.Error(), "HTTP 400") {
		t.Errorf("失敗時のエラーが不正です: %v", err)
	}
}

func TestValidateMember(t *testing.T) {
	m := Member{TeamsID: "  a@example.com "}
	if err := validateMember(&m); err != nil || m.TeamsID != "a@example.com" {
		t.Errorf("validateMember = %v, %q", err, m.TeamsID)
	}
	if err := validateMember(&Member{TeamsID: "sato"}); err == nil {
		t.Error("@ のない値を受け付けています")
	}
}

func TestPostWebhookHidesURL(t *testing.T) {
	err := postWebhook(context.Background(), "https://127.0.0.1:1/secret-sig", map[string]any{})
	if err == nil || strings.Contains(err.Error(), "secret-sig") {
		t.Errorf("エラーに URL が含まれています: %v", err)
	}
}
