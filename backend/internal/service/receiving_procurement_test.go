package service

import (
	"testing"
	"time"

	"infranexus/internal/domain"
)

func TestWarrantyCalendarMonths(t *testing.T) {
	for _, tc := range []struct {
		accepted   string
		months     int
		start, end string
	}{
		{"2028-01-31T20:00:00Z", 1, "2028-01-31", "2028-02-29"},
		{"2028-02-29T00:00:00Z", 12, "2028-02-29", "2029-02-28"},
		{"2026-12-01T01:00:00+08:00", 1, "2026-11-30", "2026-12-30"},
	} {
		t.Run(tc.accepted, func(t *testing.T) {
			accepted, err := time.Parse(time.RFC3339, tc.accepted)
			if err != nil {
				t.Fatal(err)
			}
			w := acceptedWarranty(domain.WarrantyTerms{Months: tc.months}, accepted)
			if w.StartDate == nil || w.EndDate == nil || string(*w.StartDate) != tc.start || string(*w.EndDate) != tc.end {
				t.Fatalf("unexpected dates: %+v", w)
			}
		})
	}
}
