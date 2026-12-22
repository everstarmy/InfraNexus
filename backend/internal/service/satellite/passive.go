package satellite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"google.golang.org/grpc"
	"infranexus/internal/domain"
	"infranexus/internal/service/passive"
)

func (w *worker) receive(ctx context.Context, conn *grpc.ClientConn) {
	fetch := func(c context.Context) ([]domain.PassiveGrant, error) {
		rows, err := call[[]domain.PassiveGrant](c, conn, "PassiveGrants", empty{})
		if disconnected(err) {
			var sealed string
			err = w.queue.db.QueryRowContext(c, "SELECT v FROM cache WHERE k='passive'").Scan(&sealed)
			if errors.Is(err, sql.ErrNoRows) {
				return nil, nil
			}
			if err != nil {
				return nil, err
			}
			raw, err := w.queue.cipher.Decrypt(sealed)
			if err != nil || json.Unmarshal([]byte(raw), &rows) != nil {
				return nil, invalid
			}
		} else if err != nil {
			// A definitive authentication rejection must withdraw cached access.
			if _, dbErr := w.queue.db.ExecContext(c, "DELETE FROM cache WHERE k='passive'"); dbErr != nil {
				return nil, dbErr
			}
			return nil, nil
		} else if len(rows) == 0 {
			_, err = w.queue.db.ExecContext(c, "DELETE FROM cache WHERE k='passive'")
			return nil, err
		} else {
			raw, err := json.Marshal(rows)
			if err != nil {
				return nil, err
			}
			payload, err := w.queue.cipher.Encrypt(string(raw))
			if err != nil {
				return nil, err
			}
			if _, err = w.queue.db.ExecContext(c, "INSERT OR REPLACE INTO cache VALUES('passive',?)", payload); err != nil {
				return nil, err
			}
		}
		for _, g := range rows {
			if g.Revision.Node != w.nodeID || g.Until.After(w.notAfter) || g.Issued.After(time.Now().Add(30*time.Second)) || g.Token == "" {
				return nil, invalid
			}
		}
		return rows, nil
	}
	passive.RunNode(ctx, w.Log, fetch, func(c context.Context, u domain.SatelliteUpload) error {
		kind := domain.Alerts
		if u.Passive.Sample.Version == "syslog" {
			kind = domain.Performance
		}
		return w.queue.put(c, u, kind)
	}, passive.TLSFiles{Cert: w.SyslogCert, Key: w.SyslogKey})
}
