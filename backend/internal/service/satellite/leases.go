package satellite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"infranexus/internal/domain"
)

type cached struct {
	Assignment domain.SatelliteAssignment
	Lease      domain.SatelliteLease
}
type snapshot map[string]cached

func (q *outbox) checkpoint(ctx context.Context, now time.Time) error {
	r, err := q.db.ExecContext(ctx, `INSERT INTO cache(k,v) VALUES('clock',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE CAST(cache.v AS INTEGER)<=CAST(excluded.v AS INTEGER)`, now.UnixNano())
	if err != nil {
		return err
	}
	n, err := r.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return invalid
	}
	return nil
}

func (q *outbox) saveLeases(ctx context.Context, rows snapshot) error {
	raw, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	sealed, err := q.cipher.Encrypt(string(raw))
	if err != nil {
		return err
	}
	_, err = q.db.ExecContext(ctx, "INSERT OR REPLACE INTO cache VALUES('leases',?)", sealed)
	return err
}

func (q *outbox) leases(ctx context.Context, now time.Time) (snapshot, error) {
	if err := q.checkpoint(ctx, now); err != nil {
		return nil, err
	}
	var data string
	rows := snapshot{}
	err := q.db.QueryRowContext(ctx, "SELECT v FROM cache WHERE k='leases'").Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return rows, nil
	}
	if err != nil {
		return nil, err
	}
	raw, err := q.cipher.Decrypt(data)
	if err != nil || json.Unmarshal([]byte(raw), &rows) != nil {
		return nil, invalid
	}
	for k, v := range rows {
		if k != v.Assignment.Fingerprint || v.Lease.Token == "" {
			return nil, invalid
		}
	}
	return rows, nil
}

func disconnected(err error) bool {
	return status.Code(err) == codes.Unavailable || status.Code(err) == codes.DeadlineExceeded
}

// An authoritative full snapshot removes obsolete bindings before any
// replacement credentials are requested. Commands never survive disconnect.
func (w *worker) sync(ctx context.Context, rows []domain.SatelliteAssignment, now time.Time) error {
	next := snapshot{}
	for _, r := range rows {
		if v, ok := w.leases[r.Fingerprint]; ok && now.Before(v.Lease.ValidUntil) && !r.ValidUntil.Before(v.Lease.ValidUntil) {
			next[r.Fingerprint] = v
		}
	}
	if len(next) != len(w.leases) {
		if err := w.queue.saveLeases(ctx, next); err != nil {
			return err
		}
	}
	w.leases = next
	changed := false
	for _, r := range rows {
		v, ok := next[r.Fingerprint]
		if ok && v.Lease.ValidUntil.Sub(now) > v.Lease.ValidUntil.Sub(v.Lease.IssuedAt)/3 {
			continue
		}
		cmd := domain.SatelliteCommand{DeviceID: r.DeviceID, Fingerprint: r.Fingerprint, Capability: r.Capability}
		lease, err := call[domain.SatelliteLease](ctx, w.conn, "Lease", cmd)
		if err != nil {
			if status.Code(err) == codes.FailedPrecondition {
				delete(next, r.Fingerprint)
				changed = true
				continue
			}
			return err
		}
		if lease.Token == "" || lease.Job.Target.Device.NodeID != w.nodeID || lease.Job.Target.Device.DeviceID != r.DeviceID || lease.Job.Target.Device.EndpointID != r.EndpointID || lease.Job.Target.Policy.Capability != r.Capability || !lease.ValidUntil.After(lease.IssuedAt) || lease.ValidUntil.After(w.notAfter) {
			return invalid
		}
		r.CommandID = uuid.Nil
		r.QueuedAt = time.Time{}
		r.ValidUntil = lease.ValidUntil
		next[r.Fingerprint] = cached{r, lease}
		changed = true
	}
	if changed {
		return w.queue.saveLeases(ctx, next)
	}
	return nil
}

func (w *worker) usable(ctx context.Context, rows []domain.SatelliteAssignment, now time.Time) ([]domain.SatelliteAssignment, *time.Time, error) {
	if err := w.queue.checkpoint(ctx, now); err != nil {
		return nil, nil, err
	}
	commands := map[string]domain.SatelliteAssignment{}
	for _, r := range rows {
		commands[r.Fingerprint] = r
	}
	var out []domain.SatelliteAssignment
	var until *time.Time
	expired := false
	for k, v := range w.leases {
		if !now.Before(v.Lease.ValidUntil) {
			delete(w.leases, k)
			expired = true
			continue
		}
		if now.Before(v.Lease.IssuedAt) {
			continue
		}
		r := v.Assignment
		r.CommandID = commands[k].CommandID
		r.QueuedAt = commands[k].QueuedAt
		if until == nil || r.ValidUntil.Before(*until) {
			until = &r.ValidUntil
		}
		out = append(out, r)
	}
	if expired {
		if err := w.queue.saveLeases(ctx, w.leases); err != nil {
			return nil, nil, err
		}
	}
	return out, until, nil
}

func (w *worker) heartbeat(ctx context.Context, boot uuid.UUID, until *time.Time) error {
	depth, err := w.queue.depth(ctx)
	if err != nil {
		return err
	}
	free, err := w.queue.free(w.queue.dir)
	if err != nil {
		return err
	}
	now := time.Now()
	h := domain.Heartbeat{Runtime: w.monitor.Sample(now, &free), QueueDepth: depth, BootID: boot, Sequence: now.UnixNano(), Time: now, Version: w.Version, FreeBytes: free, LeaseUntil: until}
	rows, err := w.queue.db.QueryContext(ctx, "SELECT id,task,capability,reason,observed FROM gaps ORDER BY observed LIMIT 64")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var g domain.CollectionGap
		var at int64
		if err = rows.Scan(&g.ID, &g.TaskID, &g.Capability, &g.Reason, &at); err != nil {
			return err
		}
		g.ObservedAt = time.Unix(0, at).UTC()
		h.Gaps = append(h.Gaps, g)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if _, err = call[empty](ctx, w.conn, "Heartbeat", h); err != nil {
		return err
	}
	for _, g := range h.Gaps {
		if _, err = w.queue.db.ExecContext(ctx, "DELETE FROM gaps WHERE id=?", g.ID.String()); err != nil {
			return err
		}
	}
	return nil
}

// A successful address is reusable by other capabilities of this endpoint
// only while the endpoint version and the authorized address list match.
func (q *outbox) remember(ctx context.Context, d domain.CollectionDevice, id uuid.UUID) error {
	key := "address/" + d.EndpointID.String()
	_, err := q.db.ExecContext(ctx, "INSERT OR REPLACE INTO cache VALUES(?,?)", key, fmt.Sprintf("%d/%s", d.Version, id))
	return err
}
func (q *outbox) preferred(ctx context.Context, job *domain.SatelliteJob) error {
	d := job.Target.Device
	var value string
	err := q.db.QueryRowContext(ctx, "SELECT v FROM cache WHERE k=?", "address/"+d.EndpointID.String()).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	for i, p := range job.Paths {
		if value == fmt.Sprintf("%d/%s", d.Version, p.ID) {
			for j := range job.Paths {
				job.Paths[j].Current = i == j
			}
			break
		}
	}
	return nil
}
