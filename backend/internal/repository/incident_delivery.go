package repository

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

// Freeze the audience at the transition, then check grants again at delivery.
func enqueueIncident(tx *gorm.DB, id, incident uuid.UUID, action string, at time.Time) error {
	if err := tx.Exec("INSERT INTO mon_incident_outbox(id,incident_id,event,state) VALUES(?,?,?,'routed')", id, incident, action).Error; err != nil {
		return err
	}
	if err := tx.Exec(`INSERT INTO mon_forward_job(id,route_id,revision,event_id,actor,expires_at)
 SELECT gen_random_uuid(),r.id,r.revision,?,r.owner_id,least(now(),?::timestamptz)+interval '24 hours'
 FROM mon_forward_route r JOIN mon_incident a ON a.id=? WHERE EXISTS(SELECT FROM mon_alert_delivery WHERE id=? AND external) AND r.enabled AND r.revision<>'inbox' AND (NOT r.critical OR a.level='critical')
 AND (r.device_id IS NULL OR r.device_id=a.device_id)`, id, at, incident, id).Error; err != nil {
		return err
	}
	return tx.Exec(`INSERT INTO mon_incident_delivery(id,event_id,recipient_id,expires_at)
 SELECT gen_random_uuid(),?,id,least(now(),?::timestamptz)+interval '24 hours' FROM mon_incident_recipient WHERE EXISTS(SELECT FROM mon_forward_route WHERE revision='inbox' AND enabled) AND EXISTS(SELECT FROM mon_alert_delivery WHERE id=? AND inbox)`, id, at, id).Error
}

type inboxJob struct {
	Platform                              bool
	Code, Name                            string
	ID, RecipientID, IncidentID, DeviceID uuid.UUID
	Event                                 string
	Expired                               bool
}

func (r *incidentRepo) Deliver(ctx context.Context) ([]domain.Notification, error) {
	var sent []domain.Notification
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var jobs []inboxJob
		if err := tx.Raw(`SELECT d.id,d.recipient_id,o.incident_id,coalesce(a.node_id,a.device_id) AS device_id,a.node_id IS NOT NULL AS platform,a.code,(SELECT name FROM mon_executor WHERE id=a.node_id) AS name,o.event,d.expires_at<=now() AS expired
 FROM mon_incident_delivery d JOIN mon_incident_outbox o ON o.id=d.event_id JOIN mon_incident a ON a.id=o.incident_id
 WHERE d.channel='inbox' AND d.state='pending' AND d.next_at<=now()
 ORDER BY d.next_at,d.id LIMIT 100 FOR UPDATE OF d SKIP LOCKED`).Scan(&jobs).Error; err != nil {
			return err
		}
		for _, j := range jobs {
			state, err := deliverInbox(tx, j)
			if err != nil {
				return err
			}
			if state == "defer" {
				if err = tx.Exec("UPDATE mon_incident_delivery SET next_at=now()+interval '10 seconds' WHERE id=?", j.ID).Error; err != nil {
					return err
				}
				continue
			}
			if state == "delivered" {
				title := map[string]string{"opened": "新采集告警", "escalated": "采集告警升级", "recovered": "采集告警恢复", "closed": "采集告警已关闭"}[j.Event]
				n := domain.Notification{ID: j.ID, RecipientID: j.RecipientID, Category: "incident", EventType: "incident." + j.Event, Title: title, Body: "请在采集告警中查看故障详情及处置记录。", ResourceType: "incident", ResourceID: &j.IncidentID, ActionURL: "/collection/incidents?id=" + j.IncidentID.String(), Payload: []byte("{}"), CreatedAt: time.Now().UTC()}
				if j.Platform {
					n.Title = map[string]string{"reminder": "采集平台异常仍未确认", "opened": "采集平台异常", "escalated": "采集平台异常升级", "recovered": "采集平台已恢复", "closed": "采集平台告警已关闭"}[j.Event]
					n.Body = j.Name + " · " + domain.PlatformTitle(j.Code)
				}
				if err = tx.Create(&n).Error; err != nil {
					return err
				}
				sent = append(sent, n)
			}
			if err = tx.Exec("UPDATE mon_incident_delivery SET state=?,finished_at=now() WHERE id=?", state, j.ID).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return sent, nil
}

func deliverInbox(tx *gorm.DB, j inboxJob) (string, error) {
	if j.Expired {
		return "expired", nil
	}
	var locked bool
	if err := tx.Raw("SELECT pg_try_advisory_xact_lock(hashtextextended(?,11)) AND pg_try_advisory_xact_lock(hashtextextended(?,12))", j.DeviceID.String(), j.RecipientID.String()).Row().Scan(&locked); err != nil || !locked {
		return "defer", err
	}
	var s struct{ Blocked, Allowed, Ended, Muted, Superseded, Announced, Limited bool }
	err := tx.Raw(`SELECT EXISTS(SELECT FROM mon_alert_delivery v JOIN mon_incident_delivery d ON d.event_id=v.id WHERE d.id=? AND (NOT v.inbox OR v.obsolete)) blocked, EXISTS(SELECT FROM mon_incident_recipient WHERE id=?) AS allowed,
 a.ended_at IS NOT NULL AS ended, EXISTS(SELECT FROM mon_incident_suppression WHERE incident_id=a.id) AS muted,
 EXISTS(SELECT FROM mon_incident_outbox o WHERE o.incident_id=a.id AND o.event='escalated') AS superseded,
 EXISTS(SELECT FROM mon_incident_delivery d JOIN mon_incident_outbox o ON o.id=d.event_id WHERE o.incident_id=a.id AND d.recipient_id=? AND d.state='delivered' AND o.event IN ('opened','escalated')) AS announced,
 (SELECT count(*) FROM mon_incident_delivery WHERE recipient_id=? AND state='delivered' AND finished_at>now()-interval '1 minute')>=20 AS limited
 FROM mon_incident a WHERE a.id=?`, j.ID, j.RecipientID, j.RecipientID, j.RecipientID, j.IncidentID).Scan(&s).Error
	if err != nil {
		return "", err
	}
	switch {
	case !s.Allowed:
		return "revoked", nil
	case s.Blocked || j.Event == "reminder" && !s.Announced:
		return "obsolete", nil
	case !s.Ended && (j.Event == "closed" || j.Event == "recovered"):
		return "obsolete", nil
	case s.Ended && (j.Event == "opened" || j.Event == "escalated" || !s.Announced):
		return "obsolete", nil
	case j.Event == "opened" && s.Superseded:
		return "obsolete", nil
	case s.Muted || s.Limited:
		return "defer", nil
	default:
		return "delivered", nil
	}
}
