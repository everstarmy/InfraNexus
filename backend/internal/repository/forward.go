package repository

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type forwardRepo struct{ db *gorm.DB }

func NewForwardRepository(db *gorm.DB) domain.ForwardRepository { return &forwardRepo{db} }

const forwardSelect = `SELECT j.id,j.route_id,j.actor,j.state,j.attempts,j.created_at,o.incident_id,coalesce(o.event,'test') event,a.code,a.level,coalesce(a.node_id::text,'') AS node
FROM mon_forward_job j LEFT JOIN mon_incident_outbox o ON o.id=j.event_id LEFT JOIN mon_incident a ON a.id=o.incident_id `

func (r *forwardRepo) Page(ctx context.Context, routes []domain.ForwardRoute, offset int) (domain.ForwardPage, error) {
	p := domain.ForwardPage{Routes: routes}
	db := r.db.WithContext(ctx)
	var active []domain.ForwardRoute
	if err := db.Table("mon_forward_route").Select("id,revision").Where("enabled").Scan(&active).Error; err != nil {
		return p, err
	}
	for i, v := range routes {
		for _, a := range active {
			if v.ID == a.ID && v.Revision == a.Revision {
				routes[i].Enabled = true
			}
		}
	}
	err := db.Raw(forwardSelect+` UNION ALL SELECT d.id,?::uuid,d.recipient_id,d.state,CASE WHEN d.state='delivered' THEN 1 ELSE 0 END,o.created_at,o.incident_id,o.event,a.code,a.level,coalesce(a.node_id::text,'') FROM mon_incident_delivery d JOIN mon_incident_outbox o ON o.id=d.event_id JOIN mon_incident a ON a.id=o.incident_id WHERE d.channel='inbox' ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET ?`, domain.InboxRouteID, offset).Scan(&p.Jobs).Error
	return p, err
}

func (r *forwardRepo) Change(ctx context.Context, v domain.ForwardRoute, actor uuid.UUID, in domain.ForwardCommand) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var res *gorm.DB
		var job *uuid.UUID
		switch in.Action {
		case "enable", "disable":
			res = tx.Exec(`INSERT INTO mon_forward_route(id,revision,enabled,owner_id,critical,device_id) VALUES(?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,owner_id=excluded.owner_id,revision=excluded.revision,critical=excluded.critical,device_id=excluded.device_id,updated_at=now()`, v.ID, v.Revision, in.Action == "enable", actor, v.Critical, v.DeviceID)
			if res.Error != nil {
				return res.Error
			}
			if err := tx.Exec("UPDATE mon_forward_job SET state='revoked' WHERE route_id=? AND state='pending'", v.ID).Error; err != nil {
				return err
			}
			if v.Kind == "inbox" && in.Action == "disable" {
				if err := tx.Exec("UPDATE mon_incident_delivery SET state='revoked',finished_at=now() WHERE channel='inbox' AND state='pending'").Error; err != nil {
					return err
				}
			}
		case "test":
			id := uuid.New()
			job = &id
			res = tx.Exec(`INSERT INTO mon_forward_job(id,route_id,revision,actor,expires_at) SELECT ?,id,revision,?,now()+interval '5 minutes' FROM mon_forward_route WHERE id=? AND enabled AND revision=?`, id, actor, v.ID, v.Revision)
		case "confirmed", "rejected":
			job = &in.Job
			res = tx.Exec("UPDATE mon_forward_job SET state=? WHERE id=? AND route_id=? AND state='unknown'", in.Action, in.Job, v.ID)
		default:
			return apperr.ErrParamInvalid
		}
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return apperr.ErrResourceConflict
		}
		return tx.Exec("INSERT INTO mon_forward_audit(id,route_id,job_id,actor,action,note,request_id) VALUES(?,?,?,?,?,?,?)", uuid.New(), v.ID, job, actor, in.Action, in.Note, requestmeta.RequestID(ctx)).Error
	})
}

// Mark in-flight before network I/O. A crash after commit cannot safely be retried.
func (r *forwardRepo) Claim(ctx context.Context, v domain.ForwardRoute) (domain.ForwardJob, error) {
	var job domain.ForwardJob
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var enabled bool
		res := tx.Raw("SELECT enabled AND revision=? FROM mon_forward_route WHERE id=? FOR UPDATE SKIP LOCKED", v.Revision, v.ID).Scan(&enabled)
		if res.Error != nil || res.RowsAffected == 0 {
			return res.Error
		}
		if err := tx.Exec("UPDATE mon_forward_job SET state='unknown' WHERE route_id=? AND state='sending' AND attempted_at<now()-interval '1 minute'", v.ID).Error; err != nil {
			return err
		}
		if !enabled {
			return nil
		}
		var j struct {
			domain.ForwardJob
			Blocked, Expired, Allowed, Muted, Ended, Announced, Limited, Superseded bool
		}
		res = tx.Raw(`SELECT x.*,EXISTS(SELECT FROM mon_alert_delivery v WHERE v.id=q.event_id AND (NOT v.external OR v.obsolete)) blocked,q.expires_at<=now() expired,EXISTS(SELECT FROM mon_forward_operator WHERE id=q.actor) allowed,
 EXISTS(SELECT FROM mon_incident_suppression WHERE incident_id=x.incident_id) muted,
 EXISTS(SELECT FROM mon_incident WHERE id=x.incident_id AND ended_at IS NOT NULL) ended,
 EXISTS(SELECT FROM mon_incident_outbox WHERE incident_id=x.incident_id AND event='escalated') superseded,
 EXISTS(SELECT FROM mon_forward_job b JOIN mon_incident_outbox o ON b.event_id=o.id WHERE b.route_id=q.route_id AND b.revision=q.revision AND o.incident_id=x.incident_id AND b.state IN ('accepted','confirmed','sent') AND o.event IN ('opened','escalated')) announced,
 (SELECT count(*) FROM mon_forward_attempt WHERE route_id=q.route_id AND started_at>now()-interval '1 minute')>=? limited
 FROM (`+forwardSelect+` WHERE j.route_id=? AND j.revision=? AND j.state='pending' AND j.next_at<=now() ORDER BY j.next_at,j.id LIMIT 1 FOR UPDATE OF j) x
 JOIN mon_forward_job q ON q.id=x.id`, v.Rate, v.ID, v.Revision).Scan(&j)
		if res.Error != nil || res.RowsAffected == 0 {
			return res.Error
		}
		state := "sending"
		switch {
		case j.Expired:
			state = "expired"
		case !j.Allowed:
			state = "revoked"
		case j.Blocked || j.Event == "reminder" && !j.Announced:
			state = "obsolete"
		case j.Ended && (j.Event == "opened" || j.Event == "escalated" || !j.Announced) || j.Event == "opened" && j.Superseded:
			state = "obsolete"
		case j.Muted || j.Limited:
			return tx.Exec("UPDATE mon_forward_job SET next_at=now()+interval '10 seconds' WHERE id=?", j.ID).Error
		}
		if state != "sending" {
			return tx.Exec("UPDATE mon_forward_job SET state=? WHERE id=?", state, j.ID).Error
		}
		job = j.ForwardJob
		job.Attempts++
		if err := tx.Exec("INSERT INTO mon_forward_attempt(id,route_id,job_id) VALUES(?,?,?)", uuid.New(), v.ID, j.ID).Error; err != nil {
			return err
		}
		return tx.Exec("UPDATE mon_forward_job SET state='sending',attempts=attempts+1,attempted_at=now() WHERE id=?", j.ID).Error
	})
	return job, err
}

func (r *forwardRepo) Finish(ctx context.Context, j domain.ForwardJob, state string) error {
	if state == "retry" {
		state = "pending"
		if j.Attempts >= 4 {
			state = "failed"
		}
	}
	return requireSingleChange(r.db.WithContext(ctx).Exec(`UPDATE mon_forward_job SET state=CASE WHEN ?='pending' AND NOT EXISTS(SELECT FROM mon_forward_route WHERE id=? AND enabled AND revision=mon_forward_job.revision AND updated_at<=mon_forward_job.created_at) THEN 'revoked' ELSE ? END,next_at=? WHERE id=? AND state='sending' AND attempts=?`, state, j.RouteID, state, time.Now().Add(time.Second*10<<min(j.Attempts, 6)), j.ID, j.Attempts))
}

// The center configuration is the allowlist. Removing or rotating a target
// invalidates both its grant and any jobs that were queued under that grant.
func (r *forwardRepo) Reconcile(ctx context.Context, routes []domain.ForwardRoute) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var active []domain.ForwardRoute
		if err := tx.Raw("SELECT id,revision FROM mon_forward_route WHERE enabled ORDER BY id FOR UPDATE").Scan(&active).Error; err != nil {
			return err
		}
		allowed := map[uuid.UUID]string{uuid.MustParse(domain.InboxRouteID): "inbox"}
		for _, v := range routes {
			allowed[v.ID] = v.Revision
		}
		for _, v := range active {
			if allowed[v.ID] == v.Revision {
				continue
			}
			if err := tx.Exec("UPDATE mon_forward_route SET enabled=false WHERE id=?", v.ID).Error; err != nil {
				return err
			}
		}
		if err := tx.Exec(`UPDATE mon_forward_job j SET state='revoked' FROM mon_forward_route r WHERE j.route_id=r.id AND (NOT r.enabled OR r.revision<>j.revision) AND j.state='pending'`).Error; err != nil {
			return err
		}
		return tx.Exec("UPDATE mon_forward_job SET state='unknown' WHERE state='sending' AND attempted_at<now()-interval '1 minute'").Error
	})
}

// Keep unresolved receipts and the independent operator audit trail.
func (r *forwardRepo) Prune(ctx context.Context) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`DELETE FROM mon_forward_job WHERE id IN
 (SELECT id FROM mon_forward_job WHERE created_at<now()-interval '180 days'
 AND state NOT IN ('sending','pending','unknown') ORDER BY created_at LIMIT 5000)`).Error; err != nil {
			return err
		}
		return tx.Exec(`DELETE FROM mon_incident_delivery WHERE id IN
 (SELECT id FROM mon_incident_delivery WHERE finished_at<now()-interval '180 days' AND state<>'pending'
 ORDER BY finished_at LIMIT 5000)`).Error
	})
}
