package satellite

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"

	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type receipt struct {
	TaskID uuid.UUID
	Digest string
	Status string
}

func accept(ctx context.Context, p domain.RemotePollService, i identity, batch []domain.SatelliteUpload, receivers ...domain.PassiveService) ([]receipt, error) {
	if len(batch) == 0 || len(batch) > 32 {
		return nil, apperr.ErrParamInvalid
	}
	acks := make([]receipt, 0, len(batch))
	for _, u := range batch {
		raw, err := json.Marshal(u)
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(raw)
		a := receipt{u.TaskID, hex.EncodeToString(sum[:]), "accepted"}
		if u.Passive != nil {
			err = apperr.ErrPermissionDenied
			if len(receivers) > 0 {
				err = receivers[0].UploadPassive(ctx, i, u)
			}
		} else {
			err = p.Upload(ctx, i, u)
		}
		if err != nil {
			a.Status = "retry"
			if _, ok := errors.AsType[*apperr.DomainError](err); ok {
				a.Status = "rejected"
			}
		}
		acks = append(acks, a)
	}
	return acks, nil
}
func (q *outbox) pending(ctx context.Context) ([]message, error) {
	// Reserve the oldest slot even during a continuous stream of alarms.
	rows, err := q.db.QueryContext(ctx, `SELECT task,segment,pos,size,capability FROM messages
 WHERE state='pending' ORDER BY CASE WHEN task=(SELECT task FROM messages WHERE state='pending' ORDER BY created LIMIT 1) THEN 0
 WHEN capability='alerts' THEN 1 ELSE 2 END,created LIMIT 32`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []message
	for rows.Next() {
		var m message
		if err = rows.Scan(&m.task, &m.part, &m.pos, &m.size, &m.capability); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}
func (q *outbox) mark(ctx context.Context, m message, state string) error {
	if state != "acked" {
		if err := q.gap(ctx, m.task, m.capability, state); err != nil {
			return err
		}
	}
	_, err := q.db.ExecContext(ctx, "UPDATE messages SET state=? WHERE task=? AND state='pending'", state, m.task.String())
	return err
}
func (q *outbox) deliver(ctx context.Context, send func(context.Context, []domain.SatelliteUpload) ([]receipt, error)) (bool, error) {
	rows, err := q.pending(ctx)
	if err != nil || len(rows) == 0 {
		return false, err
	}
	var batch []domain.SatelliteUpload
	var expected []receipt
	var selected []message
	size := 0
	for _, m := range rows {
		if len(batch) > 0 && size+int(m.size) > maxFrame-1024 {
			break
		}
		u, digest, err := q.load(m)
		if err != nil {
			if !errors.Is(err, invalid) && !errors.Is(err, os.ErrNotExist) && !errors.Is(err, io.EOF) {
				return false, err
			}
			if err = q.mark(ctx, m, "corrupt"); err != nil {
				return false, err
			}
			continue
		}
		size += int(m.size)
		expected = append(expected, receipt{TaskID: m.task, Digest: digest})
		selected = append(selected, m)
		batch = append(batch, u)
	}
	if len(batch) == 0 {
		return true, nil
	}
	acks, err := send(ctx, batch)
	if err != nil {
		return false, err
	}
	if len(acks) != len(expected) {
		return false, invalid
	}
	for j, a := range acks {
		if a.TaskID != expected[j].TaskID || a.Digest != expected[j].Digest {
			return false, invalid
		}
		switch a.Status {
		case "accepted", "retry", "rejected":
		default:
			return false, invalid
		}
	}
	retry := false
	for j, a := range acks {
		state := "acked"
		switch a.Status {
		case "retry":
			retry = true
			continue
		case "rejected":
			state = "rejected"
		}
		if err = q.mark(ctx, selected[j], state); err != nil {
			return false, err
		}
	}
	if err = q.cleanup(ctx); err != nil {
		return false, err
	}
	if retry {
		return false, errors.New("batch retry")
	}
	return true, nil
}
