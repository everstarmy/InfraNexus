package service

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type stubDeviceLedgerRepo struct {
	lastQuery domain.DeviceFilterQuery
	called    bool
}

func (s *stubDeviceLedgerRepo) OriginalHardware(context.Context, uuid.UUID) ([]domain.HardwareGroup, error) {
	return nil, nil
}

func (s *stubDeviceLedgerRepo) Info(context.Context, []uuid.UUID) (map[uuid.UUID]domain.DeviceLedgerInfo, error) {
	return nil, nil
}

func (s *stubDeviceLedgerRepo) FilterOptions(_ context.Context, q domain.DeviceFilterQuery) (domain.AssetRows[domain.DeviceFilterOption], error) {
	s.called = true
	s.lastQuery = q
	return domain.AssetRows[domain.DeviceFilterOption]{}, nil
}

func TestDeviceFilterOptionsRoomCascadeValidation(t *testing.T) {
	roomID := uuid.New()
	repo := &stubDeviceLedgerRepo{}

	_, err := deviceFilterOptions(context.Background(), repo, domain.ReceivingCall{
		Query: map[string]string{"kind": "rack", "room_id": roomID.String()},
	})
	if err != nil {
		t.Fatalf("unexpected error for kind=rack&room_id: %v", err)
	}
	if !repo.called || repo.lastQuery.RoomID == nil || *repo.lastQuery.RoomID != roomID {
		t.Fatalf("expected repo to receive room_id %s, got %+v (called=%v)", roomID, repo.lastQuery.RoomID, repo.called)
	}

	for _, tc := range []struct {
		name  string
		query map[string]string
		want  string
	}{
		{
			name:  "reject room_id for non-rack kind",
			query: map[string]string{"kind": "room", "room_id": roomID.String()},
			want:  "机房范围仅适用于机柜选项",
		},
		{
			name:  "reject malformed room_id",
			query: map[string]string{"kind": "rack", "room_id": "not-a-uuid"},
			want:  "机房 ID 无效",
		},
		{
			name:  "reject nil uuid room_id",
			query: map[string]string{"kind": "rack", "room_id": uuid.Nil.String()},
			want:  "机房 ID 无效",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := &stubDeviceLedgerRepo{}
			_, err := deviceFilterOptions(context.Background(), repo, domain.ReceivingCall{Query: tc.query})
			if err == nil {
				t.Fatalf("expected validation error, got nil")
			}
			var re *domain.ReceivingError
			if !errors.As(err, &re) || re.Reason != "VALIDATION_FAILED" || re.Message != tc.want {
				t.Fatalf("got error %+v, want VALIDATION_FAILED/%q", err, tc.want)
			}
			if repo.called {
				t.Fatalf("repository should not be queried on validation failure")
			}
		})
	}
}
