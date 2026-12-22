package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type policyRepo struct{ db *gorm.DB }

func NewAlertPolicyRepository(db *gorm.DB) domain.AlertPolicyRepository { return &policyRepo{db} }

type policyRow struct {
	ID, Actor uuid.UUID
	Revision  int64
	Config    datatypes.JSONType[domain.AlertConfig]
	RequestID string
}

func currentPolicy(tx *gorm.DB) (domain.AlertPolicy, error) {
	var row policyRow
	res := tx.Table("mon_alert_policy").Order("revision desc").Limit(1).Find(&row)
	if res.Error != nil {
		return domain.AlertPolicy{}, res.Error
	}
	c := row.Config.Data()
	if res.RowsAffected == 0 {
		c = domain.AlertConfig{Global: domain.DefaultAlertRules(), Groups: map[string]domain.AlertRules{}, Windows: []domain.AlertWindow{}}
	}
	if c.Storage == (domain.StorageRules{}) {
		c.Storage = domain.DefaultStorageRules()
	}
	return domain.AlertPolicy{Revision: row.Revision, Config: c}, nil
}

func policyNodes(tx *gorm.DB) (map[string]int, error) {
	var rows []struct {
		Name string
		N    int
	}
	err := tx.Raw("SELECT coalesce(group_name,'') AS name,count(*) AS n FROM mon_enrollment WHERE state='approved' GROUP BY 1").Scan(&rows).Error
	nodes := map[string]int{"": 1}
	for _, r := range rows {
		nodes[r.Name] += r.N
	}
	return nodes, err
}

func (r *policyRepo) Read(ctx context.Context) (p domain.PolicyPage, err error) {
	tx := r.db.WithContext(ctx)
	if p.AlertPolicy, err = currentPolicy(tx); err != nil {
		return
	}
	if p.Nodes, err = policyNodes(tx); err != nil {
		return
	}
	err = tx.Table("mon_alert_policy").Select("revision,actor,at").Order("revision desc").Limit(20).Find(&p.History).Error
	return
}

func (r *policyRepo) Publish(ctx context.Context, actor uuid.UUID, p domain.AlertPolicy) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(72721)").Error; err != nil {
			return err
		}
		old, err := currentPolicy(tx)
		if err != nil {
			return err
		}
		if old.Revision != p.Revision {
			return apperr.ErrResourceConflict
		}
		nodes, err := policyNodes(tx)
		if err != nil {
			return err
		}
		for k := range old.Config.Groups {
			nodes[k] += 0
		}
		for _, w := range old.Config.Windows {
			nodes[w.Group] += 0
		}
		for k := range p.Config.Groups {
			if _, ok := nodes[k]; !ok {
				return apperr.ErrParamInvalid
			}
		}
		for _, w := range p.Config.Windows {
			if _, ok := nodes[w.Group]; !ok {
				return apperr.ErrParamInvalid
			}
		}
		return tx.Table("mon_alert_policy").Create(&policyRow{ID: uuid.New(), Actor: actor, Revision: p.Revision + 1, Config: datatypes.NewJSONType(p.Config), RequestID: requestmeta.RequestID(ctx)}).Error
	})
}
