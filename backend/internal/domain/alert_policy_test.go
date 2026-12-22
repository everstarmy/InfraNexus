package domain

import (
	"testing"
	"time"
)

func TestAlertPolicyReminders(t *testing.T) {
	r := DefaultAlertRules()
	r.Repeat, r.Limit, r.Escalate = 1, 2, 1
	a := Incident{State: "open", Level: "warning"}
	c := PlatformCheck{}
	check := func(elapsed time.Duration, want string) {
		t.Helper()
		if got := c.Schedule(&a, r, elapsed); got != want {
			t.Fatalf("want %s got %s", want, got)
		}
	}
	check(10*time.Minute, "repeated")
	check(time.Minute, "escalated")
	check(time.Minute, "reminder")
	a.Pending = 1
	check(time.Minute, "repeated")
	a.Pending = 0
	check(time.Minute, "reminder")
	check(time.Minute, "repeated")
	if c.Reminders != 2 || a.Level != "critical" {
		t.Fatal("limit or escalation")
	}
	a.State = "acknowledged"
	a.Level = "warning"
	check(time.Minute, "repeated")
}
