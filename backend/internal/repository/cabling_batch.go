package repository

import (
	"context"
	"github.com/google/uuid"
	"infranexus/internal/domain"
)

func (r cablingRepository) CodeExists(ctx context.Context, code string, frame bool) (bool, error) {
	table := "cab_cable"
	if frame {
		table = "cab_odf_frame"
	}
	var n int64
	err := r.db.WithContext(ctx).Table(table).Where("lower(code)=lower(?)", code).Count(&n).Error
	return n > 0, err
}
func (r cablingRepository) LabelIDs(ctx context.Context, key string, end bool) ([]uuid.UUID, error) {
	db := r.db.WithContext(ctx).Table("cab_end_view")
	if !end {
		db = r.db.WithContext(ctx).Table("cab_face_view").Where("active")
	}
	var ids []uuid.UUID
	if id, err := uuid.Parse(key); err == nil {
		db = db.Where("id=?", id)
	} else {
		db = db.Where("lower(label)=lower(?)", key)
	}
	err := db.Limit(2).Pluck("id", &ids).Error
	return ids, err
}

const cabPortBlocked = `EXISTS(SELECT 1 FROM cab_termination t JOIN LATERAL (SELECT * FROM cab_port_record pr WHERE pr.termination_id=t.id ORDER BY version DESC LIMIT 1) rec ON true
 WHERE t.device_port_id=v.device_port_id AND (rec.link_state='down' OR rec.license_state='unlicensed' OR rec.occupancy='occupied' OR rec.reservation='reserved'))`

const cabPlaces = ` LEFT JOIN cab_odf_frame panel ON panel.id=v.frame_id
 LEFT JOIN LATERAL (SELECT u.rack_id FROM dc_rack_unit_allocation u WHERE u.subject_id=v.device_id AND u.state='in_use' AND u.deleted_at IS NULL LIMIT 1) pos ON true
 LEFT JOIN dc_location rack ON rack.uid=coalesce(panel.rack_id,pos.rack_id)
 LEFT JOIN dc_location room ON room.uid=coalesce(panel.room_id,rack.parent) `

func (r cablingRepository) PathInfo(ctx context.Context, ids []uuid.UUID) ([]domain.CabPathInfo, error) {
	var info []domain.CabPathInfo
	err := r.db.WithContext(ctx).Raw(`SELECT v.id,'' media,v.connector,concat_ws(' / ',room.name,rack.name,v.label) location,
 `+cabPortBlocked+` blocked
 FROM cab_face_view v `+cabPlaces+` WHERE v.id IN ? AND v.active
 UNION ALL SELECT id,media,connector,label,false FROM cab_end_view WHERE id IN ?`, ids, ids).Scan(&info).Error
	return info, err
}

func (r cablingRepository) DeviceWiring(ctx context.Context, devices []uuid.UUID) ([]domain.CabWiring, error) {
	var rows []domain.CabWiring
	err := r.db.WithContext(ctx).Raw(`SELECT v.device_id,e.id end_id,concat_ws(' → ',v.label,e.label) label,
 EXISTS(SELECT 1 FROM cab_work_claim w WHERE w.resource_id=v.id) held
 FROM cab_face_view v JOIN cab_connection x ON x.termination_id=v.id AND x.disconnected_at IS NULL JOIN cab_end_view e ON e.id=x.end_id
 WHERE v.device_id IN ? AND v.active ORDER BY v.label,e.label`, devices).Scan(&rows).Error
	return rows, err
}
