package repository

import (
	"context"

	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type fosPaths struct{ db *gorm.DB }

func NewFOSPaths(db *gorm.DB) domain.FOSPathRepository { return &fosPaths{db} }

func (r *fosPaths) Paths(ctx context.Context, d domain.CollectionDevice) ([]domain.FOSPath, error) {
	var rows []domain.FOSPath
	err := r.db.WithContext(ctx).Raw(`SELECT ip.id,host('0.0.0.0'::inet+ip.ip_integer) address,a.port,
 c.id credential_id,c.version credential_version,c.kind,c.encrypted_payload,
 coalesce(ip.id=(SELECT t.address_id FROM mon_poll_task t WHERE t.endpoint_id=e.id AND t.version=e.version
 AND t.state='succeeded' AND t.address_id IS NOT NULL ORDER BY t.finished_at DESC LIMIT 1),false) AS current
 FROM mon_endpoint e JOIN mon_endpoint_address a ON e.id=a.endpoint_id AND a.valid_until IS NULL
 JOIN ipam_ip_address ip ON ip.id=a.ip_address_id AND ip.allocation_state='in_use' AND ip.deleted_at IS NULL
 JOIN ipam_allocation l ON l.address_id=ip.id AND l.device_id=? AND l.role IN ('primary_management','backup_management')
 JOIN mon_credential c ON c.id=coalesce(a.credential_id,e.credential_id) AND c.revoked_at IS NULL
 WHERE e.id=? AND e.version=? AND NOT EXISTS(SELECT 1 FROM ipam_conflict x WHERE x.address_id=ip.id AND x.resolved_at IS NULL AND x.deleted_at IS NULL)
 ORDER BY a.priority`, d.DeviceID, d.EndpointID, d.Version).Scan(&rows).Error
	return rows, err
}
