package repository

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infranexus/internal/domain"
)

type platformRepo struct{ db *gorm.DB }

func NewPlatformRepository(db *gorm.DB) domain.PlatformRepository { return &platformRepo{db} }

func (r *platformRepo) Apply(ctx context.Context, b domain.PlatformSignals) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Recheck registration after the read-only snapshot. A revoked node
		// cannot reopen an episode using measurements from its old generation.
		if err := tx.Exec("SELECT pg_advisory_xact_lock_shared(72721)").Error; err != nil {
			return err
		}
		var revision int64
		if err := tx.Raw("SELECT coalesce(max(revision),0) FROM mon_alert_policy").Scan(&revision).Error; err != nil || revision != b.PolicyRevision {
			return err
		}
		var valid bool
		if err := tx.Raw(`SELECT true FROM mon_executor n WHERE n.id=? AND registration_status='approved'
   AND ((kind='center' AND ?=0) OR (kind='satellite' AND EXISTS(SELECT FROM mon_enrollment e WHERE e.node_id=n.id AND e.state='approved' AND e.generation=?)))
   FOR SHARE OF n`, b.NodeID, b.Generation, b.Generation).Scan(&valid).Error; err != nil || !valid {
			return err
		}
		if err := lockIncidentDevice(tx, b.NodeID); err != nil {
			return err
		}
		var previous []domain.PlatformCheck
		if err := tx.Where("node_id=?", b.NodeID).Find(&previous).Error; err != nil {
			return err
		}
		checks := map[string]domain.PlatformCheck{}
		for _, v := range previous {
			if !v.Evaluated.Before(b.At) {
				return nil
			}
			checks[v.Code] = v
		}
		var active []domain.Incident
		if err := tx.Where("node_id=? AND ended_at IS NULL", b.NodeID).Find(&active).Error; err != nil {
			return err
		}
		episodes := map[string]domain.Incident{}
		for _, a := range active {
			episodes[a.Code] = a
		}
		var next []domain.PlatformCheck
		for _, s := range b.Checks {
			c := checks[s.Code]
			if c.ID == uuid.Nil {
				c = domain.PlatformCheck{ID: uuid.New(), NodeID: b.NodeID, Code: s.Code}
			}
			a := episodes[s.Code]
			a.NodeID = &b.NodeID
			pending := a.Pending
			if c.PolicyRevision != revision {
				c.PolicyRevision = revision
				if s.Persistent {
					c.Evidence = nil
				}
				c.BadSince = nil
				a.Pending = 0
			}
			previous := c.Evaluated
			action := c.Advance(&a, s, b.At)
			if action == "opened" {
				c.ElapsedSec, c.ReminderSec, c.Reminders = 0, 0, 0
			}
			if action == "escalated" {
				c.ReminderSec = c.ElapsedSec
			}
			if action == "repeated" && a.State == "open" && (b.Rules.Repeat > 0 || b.Rules.Escalate > 0) {
				var muted bool
				if err := tx.Raw("SELECT EXISTS(SELECT FROM mon_incident_suppression WHERE incident_id=?)", a.ID).Scan(&muted).Error; err != nil {
					return err
				}
				if !muted {
					action = c.Schedule(&a, b.Rules, b.At.Sub(previous))
					if action == "escalated" {
						s.Note = "持续未确认，自动升级为严重。" + s.Note
					}
					if action == "reminder" {
						s.Note = "持续未确认，重复提醒。" + s.Note
					}
				}
			}
			next = append(next, c)
			if a.ID == uuid.Nil || action == "" && pending == a.Pending {
				continue
			}
			if err := tx.Omit("DeviceID").Save(&a).Error; err != nil {
				return err
			}
			if action == "opened" {
				if err := tx.Exec(`INSERT INTO mon_incident_hold(id,subject_id,rule,code,reason,note,starts,until_at,origin,resource)
     SELECT gen_random_uuid(),node_id,rule,code,'flapping','5 分钟内至少 3 次触发',first_at,first_at+interval '10 minutes',id,resource
     FROM mon_incident i WHERE id=? AND (SELECT count(*) FROM mon_incident p WHERE p.node_id=i.node_id AND p.code=i.code AND p.first_at>=i.first_at-interval '5 minutes')>=3`, a.ID).Error; err != nil {
					return err
				}
			}
			if action == "" || action == "repeated" {
				continue
			}
			note := s.Note
			if action == "offline_hold" {
				note = "卫星离线，保留异常并暂停通知"
			}
			if err := traceIncident(tx, a, domain.IncidentStep{At: b.At, Source: "platform", Level: a.Level, Note: note, Action: action}); err != nil {
				return err
			}
		}
		if len(next) == 0 {
			return nil
		}
		return tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "id"}}, UpdateAll: true}).Create(&next).Error
	})
}

func retirePlatform(tx *gorm.DB, id uuid.UUID, now time.Time) error {
	if err := lockIncidentDevice(tx, id); err != nil {
		return err
	}
	var active []domain.Incident
	if err := tx.Where("node_id=? AND ended_at IS NULL", id).Find(&active).Error; err != nil {
		return err
	}
	for _, a := range active {
		if err := tx.Model(&a).Updates(map[string]any{"state": "closed", "ended_at": now, "auto_muted": false}).Error; err != nil {
			return err
		}
		if err := traceIncident(tx, a, domain.IncidentStep{At: now, Source: "platform", Level: a.Level, Note: "节点已吊销，停止监控", Action: "closed"}); err != nil {
			return err
		}
	}
	if err := tx.Exec("UPDATE mon_incident_hold SET released=? WHERE subject_id=? AND released IS NULL AND origin IN (SELECT id FROM mon_incident WHERE node_id=?)", now, id, id).Error; err != nil {
		return err
	}
	return tx.Where("node_id=?", id).Delete(&domain.PlatformCheck{}).Error
}
