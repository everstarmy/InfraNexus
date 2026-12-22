package repository

import (
	"context"
	"github.com/google/uuid"
	"gorm.io/datatypes"
	"infranexus/internal/domain"
)

func (r cablingRepository) LockWork(ctx context.Context) error {
	return r.db.WithContext(ctx).Exec("SELECT pg_advisory_xact_lock(738401,2)").Error
}
func (r cablingRepository) Claims(ctx context.Context, ids []uuid.UUID) ([]domain.CabClaim, error) {
	var rows []domain.CabClaim
	err := r.db.WithContext(ctx).Table("cab_work_claim").Where("resource_id IN ?", ids).Find(&rows).Error
	return rows, err
}
func (r cablingRepository) MappingHeld(ctx context.Context, id uuid.UUID, port bool) (bool, error) {
	var held bool
	src := "SELECT id FROM cab_cable_end WHERE cable_id=?"
	if port {
		src = "SELECT id FROM cab_termination WHERE odf_port_id=?"
	}
	err := r.db.WithContext(ctx).Raw("SELECT EXISTS(SELECT 1 FROM cab_work_claim WHERE resource_id IN ("+src+"))", id).Scan(&held).Error
	return held, err
}
func (r cablingRepository) ReserveWork(ctx context.Context, task uuid.UUID, claims []domain.CabClaim, release uuid.UUID) error {
	db := r.db.WithContext(ctx).Table("cab_work_claim")
	if release != uuid.Nil {
		return db.Where("task_id=?", release).Update("release_task_id", task).Error
	}
	return db.Create(&claims).Error
}
func (r cablingRepository) FinishWork(ctx context.Context, task uuid.UUID, op string, paths []domain.CabTrace) error {
	db := r.db.WithContext(ctx)
	if op != "" {
		if err := db.Exec("INSERT INTO cab_work_snapshot(task_id,paths,accepted_at) VALUES (?,?,clock_timestamp())", task, datatypes.NewJSONType(paths)).Error; err != nil {
			return err
		}
	}
	switch op {
	case "activate":
		return db.Exec("UPDATE cab_work_claim SET active=true WHERE task_id=?", task).Error
	case "release":
		return db.Exec("DELETE FROM cab_work_claim WHERE release_task_id=?", task).Error
	default:
		if err := db.Exec("UPDATE cab_work_claim SET release_task_id=NULL WHERE release_task_id=?", task).Error; err != nil {
			return err
		}
		return db.Exec("DELETE FROM cab_work_claim WHERE task_id=? AND NOT active", task).Error
	}
}

func (r cablingRepository) Snapshots(ctx context.Context, id uuid.UUID) (map[uuid.UUID][]domain.CabTrace, error) {
	var rows []struct {
		TaskID uuid.UUID
		Paths  datatypes.JSONType[[]domain.CabTrace]
	}
	err := r.db.WithContext(ctx).Table("cab_work_snapshot s").Select("s.*").Joins("JOIN ast_ticket_task t ON t.id=s.task_id").Where("t.order_id=?", id).Find(&rows).Error
	out := map[uuid.UUID][]domain.CabTrace{}
	for _, row := range rows {
		out[row.TaskID] = row.Paths.Data()
	}
	return out, err
}
