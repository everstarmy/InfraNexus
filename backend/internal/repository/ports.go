package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type portRepository struct{ db *gorm.DB }

func (r portRepository) Hosts(ctx context.Context, id uuid.UUID) ([]domain.PortHost, error) {
	var hosts []domain.PortHost
	err := r.db.WithContext(ctx).Raw(`
 SELECT m.id model_id,v.id revision_id,NULL::uuid part_item_id,NULL::uuid allocation_id,
 '' slot_key,m.model_name AS name,m.category AS kind,m.brocade_model panel,d.configuration_version AS version
 FROM ast_device d JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id
 JOIN ast_device_model m ON m.id=v.model_id WHERE d.id=?
 UNION ALL
 SELECT m.id,v.id,p.id,a.id,coalesce(a.slot_key,''),m.name,m.kind,'',a.version
 FROM part_slot_allocation a JOIN part_item p ON p.id=a.part_item_id
 JOIN part_model_revision v ON v.id=p.part_model_revision_id JOIN part_model m ON m.id=v.model_id
 JOIN part_current_placement cp ON cp.part_item_id=p.id AND cp.allocation_id=a.id AND cp.kind='installed'
 WHERE a.device_id=? AND a.ended_recorded_at IS NULL AND m.kind IN ('hba','nic','controller','other')
 ORDER BY part_item_id NULLS FIRST`, id, id).Scan(&hosts).Error
	return hosts, err
}

func (r portRepository) Options(ctx context.Context, models []uuid.UUID, part bool) ([]domain.PortOption, error) {
	if len(models) == 0 {
		return nil, nil
	}
	table := "ast_device_model_revision"
	if part {
		table = "part_model_revision"
	}
	var rows []domain.PortOption
	err := r.db.WithContext(ctx).Table(table).Select("model_id,id,revision_no,name,version,jsonb_array_length(port_templates) AS count").
		Where("model_id IN ? AND state='published' AND status=1 AND jsonb_array_length(port_templates)>0", models).
		Order("model_id,revision_no DESC").Find(&rows).Error
	return rows, err
}

func (r portRepository) Active(ctx context.Context, id uuid.UUID) ([]domain.DevicePort, error) {
	db := r.db.WithContext(ctx)
	ports := []domain.DevicePort{}
	if err := db.Where("device_id=? AND valid_until IS NULL", id).Order("id").Find(&ports).Error; err != nil || len(ports) == 0 {
		return ports, err
	}
	var ends []domain.PortTermination
	err := db.Table("cab_termination AS t").Select("t.*").Joins("JOIN cab_device_port p ON p.id=t.device_port_id").
		Where("p.device_id=? AND p.valid_until IS NULL", id).Order("t.device_port_id,t.channel").Find(&ends).Error
	if err != nil {
		return nil, err
	}
	byID := make(map[uuid.UUID]*domain.DevicePort, len(ports))
	for i := range ports {
		ports[i].Terminations = []domain.PortTermination{}
		byID[ports[i].ID] = &ports[i]
	}
	for _, end := range ends {
		if p := byID[end.DevicePortID]; p != nil {
			p.Terminations = append(p.Terminations, end)
		}
	}
	return ports, nil
}

func (r portRepository) Create(ctx context.Context, ports []domain.DevicePort) error {
	if len(ports) == 0 {
		return nil
	}
	db := r.db.WithContext(ctx)
	if err := db.CreateInBatches(&ports, 256).Error; err != nil {
		return err
	}
	var ends []domain.PortTermination
	for _, p := range ports {
		ends = append(ends, p.Terminations...)
	}
	return db.CreateInBatches(&ends, 512).Error
}
