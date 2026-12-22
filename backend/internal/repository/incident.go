package repository

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type incidentRepo struct{ db *gorm.DB }

func NewIncidentRepository(db *gorm.DB) domain.IncidentRepository { return &incidentRepo{db} }
func lockIncidentDevice(tx *gorm.DB, id uuid.UUID) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 11))", id.String()).Error
}

func traceIncident(tx *gorm.DB, a domain.Incident, step domain.IncidentStep) error {
	var instance *uuid.UUID
	if a.ID != uuid.Nil {
		instance = &a.ID
	}
	id := uuid.New()
	if err := tx.Exec(`INSERT INTO mon_incident_history(id,incident_id,subject_id,at,source,evidence,action,note,actor,request_id,level,resource,code,rule)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, instance, a.SubjectID(), step.At, step.Source, step.Evidence, step.Action, step.Note, step.Actor, requestmeta.RequestID(tx.Statement.Context), step.Level, a.Resource, a.Code, a.Rule).Error; err != nil {
		return err
	}
	switch step.Action {
	case "opened", "escalated", "recovered", "closed", "reminder":
		return enqueueIncident(tx, id, a.ID, step.Action, step.At)
	}
	return nil
}

func signalIncident(tx *gorm.DB, device, evidence uuid.UUID, source string, at time.Time, uptime uint32, e domain.PassiveOutput) error {
	if e.Resource == "" || e.Key == "" || strings.Contains(e.Resource, "[已脱敏]") || strings.Contains(e.Key, "[已脱敏]") || (!e.Recovery && e.Level != "warning" && e.Level != "critical") {
		return nil
	}
	if e.Rule == "" {
		e.Rule = "standard"
	}
	if err := lockIncidentDevice(tx, device); err != nil {
		return err
	}
	var c struct {
		ID, Instance uuid.UUID
		Watermark    time.Time
		Uptime       uint32
	}
	if err := tx.Raw("SELECT * FROM mon_incident_cursor WHERE device_id=? AND resource=? AND code=? AND rule=?", device, e.Resource, e.Key, e.Rule).Scan(&c).Error; err != nil {
		return err
	}
	a := domain.Incident{DeviceID: device, Resource: e.Resource, Code: e.Key, Rule: e.Rule}
	if c.Instance != uuid.Nil {
		if err := tx.First(&a, "id=?", c.Instance).Error; err != nil {
			return err
		}
	}
	at = at.UTC().Truncate(time.Microsecond)
	if source == "snmp" && e.Recovery && (c.Uptime == 0 || uptime <= c.Uptime) {
		return traceIncident(tx, a, domain.IncidentStep{At: at, Source: source, Evidence: evidence, Action: "unverified", Note: e.Text, Level: e.Level})
	}
	if e.Rule == "standard" && e.Resource == "device" && e.Key == "device.health" && source == "health" && e.Recovery && a.Required < 2 {
		a.Required = 2
	}
	action := a.Advance(e, at, c.Watermark)
	if action != "late" {
		var instance *uuid.UUID
		if a.ID != uuid.Nil {
			instance = &a.ID
			if action != "clear" {
				if err := tx.Save(&a).Error; err != nil {
					return err
				}
			}
		}
		if err := tx.Exec(`INSERT INTO mon_incident_cursor(id,device_id,resource,code,rule,watermark,instance,uptime) VALUES(?,?,?,?,?,?,?,?)
 ON CONFLICT(device_id,resource,code,rule) DO UPDATE SET watermark=excluded.watermark,instance=excluded.instance,uptime=excluded.uptime`, uuid.New(), device, e.Resource, e.Key, e.Rule, at, instance, uptime).Error; err != nil {
			return err
		}
		if action == "opened" {
			if err := tx.Exec(`INSERT INTO mon_incident_hold(id,subject_id,rule,code,reason,note,starts,until_at,origin,resource)
 SELECT ?,device_id,rule,code,'flapping','5 分钟内至少 3 次触发',?,?::timestamptz+interval '10 minutes',id,resource FROM mon_incident a WHERE id=? AND
 (SELECT count(*) FROM mon_incident b WHERE (b.device_id,b.resource,b.code,b.rule)=(a.device_id,a.resource,a.code,a.rule) AND b.first_at>=a.first_at-interval '5 minutes')>=3`, uuid.New(), at, at, a.ID).Error; err != nil {
				return err
			}
		}
	}
	return traceIncident(tx, a, domain.IncidentStep{At: at, Source: source, Evidence: evidence, Action: action, Note: e.Text, Level: e.Level})
}

func (r *incidentRepo) Query(ctx context.Context, q domain.IncidentQuery) (domain.IncidentPage, error) {
	var page domain.IncidentPage
	db := r.db.WithContext(ctx)
	list := db.Table("mon_incident a").Select("a.*,EXISTS(SELECT FROM mon_alert_target t WHERE t.node_id=a.node_id AND t.maintenance) AS calendar_muted,coalesce(d.asset_code,n.name) AS asset_code,EXISTS(SELECT FROM mon_incident_suppression s WHERE s.incident_id=a.id) AS suppressed").Joins("LEFT JOIN ast_device d ON d.id=a.device_id LEFT JOIN mon_executor n ON n.id=a.node_id")
	if q.Scope == "platform" {
		if q.ID == uuid.Nil && q.Device == uuid.Nil {
			page.Platform = &domain.PlatformTotals{}
			if err := db.Raw(`SELECT count(*) AS active,count(*) FILTER(WHERE level='critical') AS critical,
 count(*) FILTER(WHERE EXISTS(SELECT FROM mon_incident_suppression s WHERE s.incident_id=a.id)) AS muted
 FROM mon_incident a WHERE a.node_id IS NOT NULL AND a.ended_at IS NULL`).Scan(page.Platform).Error; err != nil {
				return page, err
			}
		}
		list = list.Where("a.node_id IS NOT NULL")
	} else if q.Scope == "device" {
		list = list.Where("a.device_id IS NOT NULL")
	}
	if q.Device != uuid.Nil {
		list = list.Where("a.device_id=?", q.Device)
	}
	if q.ID != uuid.Nil {
		list = list.Where("a.id=?", q.ID)
	} else {
		if !q.History {
			list = list.Where("a.ended_at IS NULL")
		}
		list = list.Offset(q.Offset)
	}
	if err := list.Order("a.last_at DESC,a.id DESC").Limit(101).Scan(&page.Items).Error; err != nil {
		return page, err
	}
	if q.ID == uuid.Nil {
		if len(page.Items) > 100 {
			page.More = true
			page.Items = page.Items[:100]
		}
		return page, nil
	}
	if len(page.Items) == 0 {
		return page, domain.ErrManagedNotFound
	}
	if err := db.Table("mon_incident_history").Where("incident_id=?", q.ID).Order("recorded DESC,id DESC").Offset(q.Offset).Limit(101).Scan(&page.Steps).Error; err != nil {
		return page, err
	}
	if len(page.Steps) > 100 {
		page.More = true
		page.Steps = page.Steps[:100]
	}
	return page, db.Table("mon_incident_hold h").Where(`subject_id=? AND EXISTS(SELECT FROM mon_incident src WHERE src.id=h.origin AND (src.node_id IS NOT NULL)=?) AND (resource='' OR resource=?) AND (code='' OR (code=? AND rule=?)) AND released IS NULL AND until_at>now()
 AND (parent IS NULL OR EXISTS(SELECT FROM mon_incident p WHERE p.id=h.parent AND p.ended_at IS NULL))`, page.Items[0].SubjectID(), page.Items[0].NodeID != nil, page.Items[0].Resource, page.Items[0].Code, page.Items[0].Rule).Order("starts").Scan(&page.Holds).Error
}

func (r *incidentRepo) Act(ctx context.Context, id, actor uuid.UUID, in domain.IncidentAction) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var device uuid.UUID
		var a domain.Incident
		if err := tx.Model(&a).Select("coalesce(node_id,device_id)").Where("id=?", id).Row().Scan(&device); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return domain.ErrManagedNotFound
			}
			return err
		}
		if err := lockIncidentDevice(tx, device); err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&a, "id=?", id).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		if a.EndedAt != nil && in.Action != "release" {
			return apperr.ErrResourceConflict
		}
		ref := in.Reference
		switch in.Action {
		case "acknowledged":
			if a.State != "open" {
				return apperr.ErrResourceConflict
			}
			a.State = in.Action
		case "closed":
			a.State = in.Action
			a.EndedAt = &now
			a.AutoMuted = false
			a.ExpiresAt = nil
			if err := tx.Exec("UPDATE mon_incident_cursor SET watermark=greatest(watermark,?) WHERE instance=?", now, id).Error; err != nil {
				return err
			}
		case "repair":
			if a.NodeID != nil {
				return apperr.ErrResourceConflict
			}
			var valid bool
			if err := tx.Raw("SELECT EXISTS(SELECT FROM ast_warranty_repair WHERE id=? AND device_id=? AND created_at>=?)", ref, a.DeviceID, a.FirstAt).Row().Scan(&valid); err != nil {
				return err
			}
			if !valid || a.RepairID != nil {
				return apperr.ErrResourceConflict
			}
			a.RepairID = &ref
			a.Pending = 0
			if err := tx.Exec("UPDATE mon_incident_cursor SET watermark=greatest(watermark,?) WHERE instance=?", now, id).Error; err != nil {
				return err
			}
		case "maintenance", "rule", "dependency":
			var parent *uuid.UUID
			code := a.Code
			if in.Action == "maintenance" {
				code = ""
			}
			if in.Action == "dependency" {
				var valid bool
				if err := tx.Raw("SELECT EXISTS(SELECT FROM mon_incident WHERE id=? AND ended_at IS NULL AND coalesce(node_id,device_id)<>?)", ref, device).Row().Scan(&valid); err != nil {
					return err
				}
				if !valid {
					return apperr.ErrResourceConflict
				}
				parent = &in.Reference
			}
			ref = uuid.New()
			if err := tx.Exec("INSERT INTO mon_incident_hold(id,subject_id,rule,code,reason,note,starts,until_at,parent,origin) VALUES(?,?,?,?,?,?,?,?,?,?)", ref, device, a.Rule, code, in.Action, in.Note, in.Starts, in.Until, parent, id).Error; err != nil {
				return err
			}
		case "release":
			res := tx.Exec("UPDATE mon_incident_hold SET released=? WHERE id=? AND subject_id=? AND EXISTS (SELECT FROM mon_incident src WHERE src.id=mon_incident_hold.origin AND (src.node_id IS NOT NULL)=?) AND (resource='' OR resource=?) AND (code='' OR (rule=? AND code=?)) AND released IS NULL", now, ref, device, a.NodeID != nil, a.Resource, a.Rule, a.Code)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected != 1 {
				return apperr.ErrResourceConflict
			}
		default:
			return apperr.ErrParamInvalid
		}
		if err := tx.Omit("DeviceID", "NodeID").Save(&a).Error; err != nil {
			return err
		}
		return traceIncident(tx, a, domain.IncidentStep{At: now, Actor: &actor, Action: in.Action, Source: "manual", Note: in.Note, Evidence: ref, Level: a.Level})
	})
}

func (r *incidentRepo) Sweep(ctx context.Context) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var expired []domain.Incident
		if err := tx.Raw("SELECT * FROM mon_incident WHERE ended_at IS NULL AND expires_at<=now() ORDER BY expires_at LIMIT 100").Scan(&expired).Error; err != nil {
			return err
		}
		for _, a := range expired {
			var locked bool
			if err := tx.Raw("SELECT pg_try_advisory_xact_lock(hashtextextended(?, 11))", a.DeviceID.String()).Row().Scan(&locked); err != nil {
				return err
			}
			if !locked {
				continue
			}
			at := *a.ExpiresAt
			res := tx.Exec("UPDATE mon_incident SET ended_at=?,state='recovered',expires_at=NULL WHERE id=? AND expires_at=? AND ended_at IS NULL", at, a.ID, at)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				continue
			}
			if err := tx.Exec("UPDATE mon_incident_cursor SET watermark=greatest(watermark,?) WHERE instance=?", at, a.ID).Error; err != nil {
				return err
			}
			if err := traceIncident(tx, a, domain.IncidentStep{At: at, Source: "transient", Action: "recovered", Note: "瞬时事件到期", Level: a.Level}); err != nil {
				return err
			}
		}
		return nil
	})
}

// Only a complete list can prove absence, and only within its own rule.
func healthIncidents(tx *gorm.DB, t domain.PollRecord, r domain.PollResult) error {
	obs := r.Observation
	send := func(e domain.PassiveOutput) error {
		return signalIncident(tx, t.DeviceID, t.ID, "health", obs.ObservedAt, 0, e)
	}
	if obs.Health == "degraded" || obs.Health == "critical" || obs.Health == "healthy" && r.Hardware != nil {
		e := domain.PassiveOutput{Key: "device.health", Resource: "device", Text: obs.Health, Level: "warning", Required: 2}
		if obs.Health == "healthy" {
			e.Level = "info"
			e.Recovery = true
		} else if obs.Health == "critical" {
			e.Level = "critical"
		}
		if err := send(e); err != nil {
			return err
		}
	}
	if obs.Alerts == nil {
		return nil
	}
	type key struct{ resource, code string }
	seen := map[key]bool{}
	complete := r.CompleteAlerts
	for _, item := range *obs.Alerts {
		if item.Subject == "" || item.Code == "" || len(item.Subject) > 256 || len(item.Code) > 128 {
			complete = false
			continue
		}
		seen[key{item.Subject, item.Code}] = true
		if err := send(domain.PassiveOutput{Resource: item.Subject, Key: item.Code, Rule: "active-list", Level: item.Level, Text: item.Message}); err != nil {
			return err
		}
	}
	if !complete {
		return nil
	}
	if err := lockIncidentDevice(tx, t.DeviceID); err != nil {
		return err
	}
	var active []domain.Incident
	if err := tx.Where("device_id=? AND rule='active-list' AND ended_at IS NULL", t.DeviceID).Find(&active).Error; err != nil {
		return err
	}
	for _, a := range active {
		if !seen[key{a.Resource, a.Code}] {
			if err := send(domain.PassiveOutput{Resource: a.Resource, Key: a.Code, Rule: a.Rule, Level: "info", Text: "完整活动列表复核已消失", Recovery: true}); err != nil {
				return err
			}
		}
	}
	return nil
}

func passiveIncident(tx *gorm.DB, row domain.PassiveRecord, id uuid.UUID, e domain.PassiveOutput) error {
	if row.Device == nil || row.Status != "matched" {
		return nil
	}
	at := row.Received
	if row.Protocol == "syslog" {
		trusted := false
		for _, v := range row.Sample.Data().Variables {
			if v.OID == "timestamp" {
				if ts, err := time.Parse(time.RFC3339Nano, v.Value); err == nil && !ts.After(at) {
					at = ts
					trusted = true
				}
				break
			}
		}
		if e.Recovery && !trusted {
			return nil
		}
	}
	return signalIncident(tx, *row.Device, id, row.Protocol, at, row.Sample.Data().Uptime, e)
}
