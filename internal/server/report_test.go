package server

import (
	"strings"
	"testing"
	"time"
)

func reportFixture(now time.Time) *Data {
	at := func(day int) time.Time { return time.Date(2026, 12, day, 10, 0, 0, 0, time.Local) }
	d := &Data{
		Members:  []Member{{ID: "m1", Name: "佐藤"}, {ID: "m2", Name: "鈴木"}},
		Projects: []Project{{ID: "p1", Name: "基盤"}},
		Columns: []Column{
			{ID: "backlog", Name: "Backlog", Order: 0}, {ID: "todo", Name: "Todo", Order: 1},
			{ID: "doing", Name: "Doing", Order: 2}, {ID: "done", Name: "Done", Done: true, Order: 3},
		},
		Tasks: []Task{
			{ID: "e1", Type: "epic", Title: "冗長化", ProjectID: "p1", Status: "doing", CreatedAt: at(1)},
			// 期間内に完了(履歴あり)
			{ID: "t1", ParentID: "e1", Type: "task", Title: "nginx 設定", Status: "done", Assignees: []string{"m1"}, Points: 2,
				CreatedAt: at(1), History: []StatusEvent{{At: at(1), To: "todo"}, {At: at(8), From: "todo", To: "doing"}, {At: at(15), From: "doing", To: "done"}}},
			// 期間内に進んだが未完了
			{ID: "t2", ParentID: "e1", Type: "task", Title: "負荷試験", Status: "doing", Assignees: []string{"m2"}, Due: "2026-12-10",
				CreatedAt: at(1), History: []StatusEvent{{At: at(1), To: "todo"}, {At: at(16), From: "todo", To: "doing"}}},
			// 期間前に完了(対象外)
			{ID: "t3", Type: "task", Title: "古い作業", Status: "done", Assignees: []string{"m1"},
				CreatedAt: at(1), History: []StatusEvent{{At: at(1), To: "todo"}, {At: at(3), From: "todo", To: "done"}}},
			// 期間内に作成と同時に完了
			{ID: "t4", Type: "task", Title: "その場で完了", Status: "done", Assignees: []string{"m1"},
				CreatedAt: at(17), History: []StatusEvent{{At: at(17), To: "done"}}},
			// 履歴のない古いデータ: 最後の変更日時で代用
			{ID: "t5", Type: "task", Title: "旧データ", Status: "done", Assignees: []string{"m2"}, CreatedAt: at(1), StatusChangedAt: at(18)},
			// 着手待ち(今後の予定)
			{ID: "t6", Type: "task", Title: "来週やる", Status: "todo", Assignees: []string{"m1"}, CreatedAt: at(15)},
		},
	}
	return d
}

func TestBuildReportData(t *testing.T) {
	now := time.Date(2026, 12, 21, 9, 0, 0, 0, time.Local)
	d := reportFixture(now)
	rd, err := buildReportData(d, &reportReq{From: "2026-12-14", To: "2026-12-20", Unit: "week"}, now)
	if err != nil {
		t.Fatal(err)
	}
	c := rd.Counts
	if c.Done != 3 || c.DonePoints != 2 {
		t.Errorf("完了 = %d件 %gpt, want 3件 2pt", c.Done, c.DonePoints)
	}
	if c.Progressed != 1 || c.Created != 2 || c.Overdue != 1 || c.Ongoing != 1 || c.Upcoming != 1 {
		t.Errorf("counts = %+v", c)
	}
	for _, want := range []string{"[基盤] 冗長化 > nginx 設定", "Todo→Doing 12/16", "その場で完了", "旧データ", "冗長化(配下 2件中 1件完了(うち期間中 1件)"} {
		if !strings.Contains(rd.Text, want) {
			t.Errorf("text に %q がありません\n%s", want, rd.Text)
		}
	}
	if strings.Contains(rd.Text, "古い作業") {
		t.Errorf("期間外の完了が含まれています")
	}

	// メンバーで絞り込み
	rd, err = buildReportData(d, &reportReq{From: "2026-12-14", To: "2026-12-20", MemberID: "m1"}, now)
	if err != nil {
		t.Fatal(err)
	}
	if rd.Counts.Done != 2 || rd.Counts.Progressed != 0 {
		t.Errorf("m1 counts = %+v", rd.Counts)
	}
}

func TestBuildReportDataValidation(t *testing.T) {
	d := reportFixture(time.Now())
	for _, r := range []reportReq{
		{From: "2026-12-20", To: "2026-12-14"},
		{From: "x", To: "2026-12-14"},
		{From: "2024-01-01", To: "2026-12-14"},
		{From: "2026-12-14", To: "2026-12-20", MemberID: "nobody"},
	} {
		if _, err := buildReportData(d, &r, time.Now()); err == nil {
			t.Errorf("%+v: エラーになるはず", r)
		}
	}
}

func TestStatusHistoryRecorded(t *testing.T) {
	tc := taskCollection()
	d := &Data{Columns: []Column{{ID: "todo", Order: 0}, {ID: "done", Done: true, Order: 1}}}
	task := Task{ID: "t1", Title: "x", Status: "todo"}
	if err := tc.onCreate(d, &task); err != nil {
		t.Fatal(err)
	}
	d.Tasks = []Task{task}
	old := task
	upd := task
	upd.Status = "done"
	upd.History = nil // クライアントが送ってきた値は無視される
	if err := tc.onUpdate(d, &old, &upd); err != nil {
		t.Fatal(err)
	}
	if len(upd.History) != 2 || upd.History[1].From != "todo" || upd.History[1].To != "done" {
		t.Errorf("history = %+v", upd.History)
	}
}

func TestStripFence(t *testing.T) {
	if got := stripFence("```markdown\n## a\n- b\n```"); got != "## a\n- b" {
		t.Errorf("got %q", got)
	}
	if got := stripFence("## a"); got != "## a" {
		t.Errorf("got %q", got)
	}
}
