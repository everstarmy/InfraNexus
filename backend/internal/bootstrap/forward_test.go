package bootstrap

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

func TestForwardLifecycle(t *testing.T) {
	f, _ := pollFixture(t)
	db := f.container.DB
	ctx := t.Context()
	repo := repository.NewForwardRepository(db)
	var actor uuid.UUID
	if err := db.Raw("SELECT id FROM mon_forward_operator LIMIT 1").Row().Scan(&actor); err != nil {
		t.Fatal(err)
	}
	v := domain.ForwardRoute{ID: uuid.New(), Revision: "fixture", Rate: 10}
	action := func(op string, job uuid.UUID) {
		t.Helper()
		if err := repo.Change(ctx, v, actor, domain.ForwardCommand{Route: v.ID, Action: op, Job: job, Note: "fixture"}); err != nil {
			t.Fatal(err)
		}
	}
	claim := func(want bool) domain.ForwardJob {
		t.Helper()
		j, err := repo.Claim(ctx, v)
		if err != nil || (j.ID != uuid.Nil) != want {
			t.Fatal(j, err)
		}
		return j
	}
	action("enable", uuid.Nil)
	action("test", uuid.Nil)
	j := claim(true)
	if j.Event != "test" || j.Attempts != 1 {
		t.Fatal(j)
	}
	claim(false)
	if err := repo.Finish(ctx, j, "retry"); err != nil {
		t.Fatal(err)
	}
	claim(false)
	if err := db.Exec("UPDATE mon_forward_job SET next_at=now()").Error; err != nil {
		t.Fatal(err)
	}
	retry := claim(true)
	if retry.ID != j.ID || retry.Attempts != 2 {
		t.Fatal(retry)
	}
	if err := db.Exec("UPDATE mon_forward_job SET attempted_at=now()-interval '2 minutes'").Error; err != nil {
		t.Fatal(err)
	}
	claim(false)
	if err := db.Exec("UPDATE mon_forward_job SET created_at=now()-interval '181 days' WHERE id=?", j.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.Prune(ctx); err != nil {
		t.Fatal(err)
	}
	action("confirmed", j.ID)
	action("test", uuid.Nil)
	action("disable", uuid.Nil)
	action("enable", uuid.Nil)
	claim(false)
	page := receivingOK[domain.ForwardPage](t, f.app, "GET", "/collection/forward", f.token, nil)
	if len(page.Jobs) != 2 || page.Jobs[0].State != "revoked" || page.Jobs[1].State != "confirmed" {
		t.Fatal(page)
	}
	if err := db.Exec("UPDATE mon_forward_route SET owner_id=?", uuid.New()).Error; err != nil {
		t.Fatal(err)
	}
	action("test", uuid.Nil)
	if err := db.Exec("UPDATE mon_forward_job SET actor=? WHERE state='pending'", uuid.New()).Error; err != nil {
		t.Fatal(err)
	}
	claim(false)
	p, err := repo.Page(ctx, []domain.ForwardRoute{v}, 0)
	if err != nil || !p.Routes[0].Enabled || p.Jobs[0].State != "revoked" {
		t.Fatal(p, err)
	}
	action("test", uuid.Nil)
	if err = db.Exec("UPDATE mon_forward_job SET expires_at=? WHERE state='pending'", time.Now().Add(-time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
	claim(false)

	if err := repo.Prune(ctx); err != nil || f.count(t, "mon_forward_job", "id", j.ID) != 0 {
		t.Fatal("receipt retention", err)
	}
	inboxID := uuid.MustParse(domain.InboxRouteID)
	for _, op := range []string{"disable", "enable", "test"} {
		receivingOK[bool](t, f.app, "POST", "/collection/forward", f.token, domain.ForwardCommand{Route: inboxID, Action: op})
	}
	notices := service.NewNotificationService(repository.NewNotificationRepository(db))
	worker, err := service.NewForwardService(repo, nil, notices, f.container.Logger)
	if err != nil {
		t.Fatal(err)
	}
	run, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { defer close(done); worker.Run(run) }()
	defer func() { cancel(); <-done }()
	for range 60 {
		page, err := worker.List(ctx, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(page.Jobs) > 0 && page.Jobs[0].State == "delivered" && f.count(t, "sys_notification", "id", page.Jobs[0].ID) == 1 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("inbox self test")
}
