package repository

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type collectionControl struct {
	db     *gorm.DB
	locked bool
}

func NewCollectionControlRepository(db *gorm.DB) domain.CollectionControlRepository {
	return &collectionControl{db: db}
}

func (r *collectionControl) Transaction(ctx context.Context, fn func(domain.CollectionControlRepository) error) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return fn(&collectionControl{tx, true}) })
}

func (r *collectionControl) Catalog(ctx context.Context) (domain.CollectionCatalog, error) {
	out := domain.CollectionCatalog{Nodes: []domain.CollectionChoice{}, Credentials: []domain.CollectionChoice{}, Adapters: []domain.CollectionAdapter{}}
	db := r.db.WithContext(ctx)
	lock := ""
	if r.locked {
		lock = " FOR SHARE"
	}
	if err := db.Raw("SELECT id,name,kind,version,(SELECT networks FROM mon_enrollment WHERE node_id=n.id AND state='approved') networks FROM mon_executor n WHERE registration_status='approved' ORDER BY kind,id" + lock).Scan(&out.Nodes).Error; err != nil {
		return out, err
	}
	if err := db.Raw("SELECT id,name,kind,version FROM mon_credential WHERE revoked_at IS NULL AND kind IN ('password','token') ORDER BY name,id" + lock).Scan(&out.Credentials).Error; err != nil {
		return out, err
	}
	err := db.Raw("SELECT id,code,category,validation_level FROM mon_adapter ORDER BY code" + lock).Scan(&out.Adapters).Error
	return out, err
}

func (r *collectionControl) Devices(ctx context.Context, ids []uuid.UUID) ([]domain.CollectionDevice, error) {
	db := r.db.WithContext(ctx)
	if r.locked {
		// Lock physical targets even when a first-time binding has no endpoint row yet.
		for _, q := range []string{
			"SELECT id FROM ast_device WHERE id IN ? ORDER BY id FOR UPDATE",
			"SELECT m.id FROM ast_device_model m JOIN ast_device_model_revision v ON v.model_id=m.id JOIN ast_device d ON d.device_model_revision_id=v.id WHERE d.id IN ? ORDER BY m.id FOR SHARE OF m",
			"SELECT e.id FROM mon_endpoint e JOIN mon_endpoint_device link ON link.endpoint_id=e.id WHERE link.device_id IN ? ORDER BY e.id FOR UPDATE OF e,link",
		} {
			if err := db.Exec(q, ids).Error; err != nil {
				return nil, err
			}
		}
	}
	var rows []domain.CollectionDevice
	err := db.Raw(`SELECT d.id device_id,d.asset_code,d.lifecycle_state lifecycle,m.id model_id,m.model_name,m.category,
 (SELECT c.order_id FROM ast_ticket_task_device_claim c
 JOIN ast_ticket_task t ON t.id=c.task_id
 JOIN ast_ticket w ON w.id=c.order_id
 WHERE c.device_id=d.id AND w.state IN ('executing','acceptance_pending')
 AND t.task_type IN ('device.offboard','device.relocate') AND t.state IN ('ready','executing','completed')
 ORDER BY c.order_id LIMIT 1) pause_order_id,
 ma.version mapping_version,a.id adapter_id,a.code adapter,a.validation_level,
 e.id endpoint_id,e.version,e.executor_id node_id,e.credential_id,e.failback,e.delay_seconds,
 n.kind node_kind,(SELECT networks FROM mon_enrollment WHERE node_id=n.id AND state='approved') satellite_networks,
 (SELECT generation FROM mon_enrollment WHERE node_id=n.id AND state='approved') satellite_generation,e.enabled AND l.managed enabled,n.name node,n.version node_version,c.name credential,c.kind credential_kind,c.version credential_version,
 (SELECT count(*) FROM mon_endpoint_device peers WHERE peers.endpoint_id=e.id) targets
 FROM ast_device d JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id
 JOIN ast_device_model m ON m.id=v.model_id AND m.deleted_at IS NULL
 LEFT JOIN mon_model_adapter ma ON ma.model_id=m.id
 LEFT JOIN mon_adapter a ON a.id=ma.adapter_id AND a.category=m.category
 LEFT JOIN mon_endpoint_device l ON l.device_id=d.id AND l.is_default
 LEFT JOIN mon_endpoint e ON e.id=l.endpoint_id
 LEFT JOIN mon_executor n ON n.id=e.executor_id AND n.registration_status='approved'
 LEFT JOIN mon_credential c ON c.id=e.credential_id AND c.revoked_at IS NULL
 WHERE d.id IN ? AND m.category IN ('server','storage','fc_switch') ORDER BY d.id`, ids).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	index := map[uuid.UUID]*domain.CollectionDevice{}
	shared := map[uuid.UUID][]string{}
	var endpoints []uuid.UUID
	for i := range rows {
		index[rows[i].DeviceID] = &rows[i]
		rows[i].Addresses = []domain.CollectionIP{}
		rows[i].AddressIDs = []uuid.UUID{}
		rows[i].SharedAssets = []string{}
		if rows[i].Targets > 1 {
			id := rows[i].EndpointID
			if _, seen := shared[id]; !seen {
				shared[id] = nil
				endpoints = append(endpoints, id)
			}
		}
	}
	if len(endpoints) > 0 {
		var members []struct {
			EndpointID uuid.UUID
			AssetCode  string
		}
		if err = db.Raw(`SELECT l.endpoint_id,d.asset_code FROM mon_endpoint_device l
 JOIN ast_device d ON d.id=l.device_id WHERE l.endpoint_id IN ?
 ORDER BY l.endpoint_id,d.asset_code,d.id`, endpoints).Scan(&members).Error; err != nil {
			return nil, err
		}
		for _, member := range members {
			shared[member.EndpointID] = append(shared[member.EndpointID], member.AssetCode)
		}
		for i := range rows {
			if rows[i].Targets > 1 {
				rows[i].SharedAssets = shared[rows[i].EndpointID]
			}
		}
	}
	lock := ""
	if r.locked {
		lock = " FOR SHARE OF a,p"
	}
	var addresses []domain.CollectionIP
	if err = db.Raw(`SELECT a.device_id,p.id,p.version,a.role,host('0.0.0.0'::inet+p.ip_integer) address
 FROM ipam_allocation a JOIN ipam_ip_address p ON p.id=a.address_id
 WHERE a.device_id IN ? AND a.role IN ('primary_management','backup_management') AND p.allocation_state='in_use' AND p.deleted_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM ipam_conflict x WHERE x.address_id=p.id AND x.resolved_at IS NULL AND x.deleted_at IS NULL)
 ORDER BY a.device_id,a.role DESC,p.ip_integer,p.id`+lock, ids).Scan(&addresses).Error; err != nil {
		return nil, err
	}
	for _, ip := range addresses {
		if d := index[ip.DeviceID]; d != nil {
			d.Addresses = append(d.Addresses, ip)
		}
	}
	var selected []struct{ DeviceID, IPID uuid.UUID }
	if err = db.Raw(`SELECT l.device_id,a.ip_address_id ip_id FROM mon_endpoint_device l JOIN mon_endpoint_address a ON a.endpoint_id=l.endpoint_id
 WHERE l.is_default AND l.device_id IN ? AND a.valid_until IS NULL ORDER BY l.device_id,a.priority`, ids).Scan(&selected).Error; err != nil {
		return nil, err
	}
	for _, ip := range selected {
		if d := index[ip.DeviceID]; d != nil {
			d.AddressIDs = append(d.AddressIDs, ip.IPID)
		}
	}
	return rows, nil
}

func recordConfig(tx *gorm.DB, actor, id uuid.UUID, operation string, version int64, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return tx.Exec("INSERT INTO mon_config_change(id,actor_id,subject_id,operation,version,snapshot) VALUES(?,?,?,?,?,?::jsonb)", uuid.New(), actor, id, operation, version, string(data)).Error
}

func (r *collectionControl) BindModel(ctx context.Context, actor uuid.UUID, b domain.ModelBinding) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var ok bool
		if err := tx.Raw(`SELECT true FROM ast_device_model m JOIN mon_adapter a ON a.category=m.category
 WHERE m.id=? AND a.id=? AND m.deleted_at IS NULL FOR UPDATE OF m`, b.ModelID, b.AdapterID).Scan(&ok).Error; err != nil {
			return err
		}
		if !ok {
			return apperr.ErrParamInvalid
		}
		var result *gorm.DB
		if b.Version == 0 {
			result = tx.Exec("INSERT INTO mon_model_adapter(id,model_id,adapter_id) VALUES(?,?,?) ON CONFLICT(model_id) DO NOTHING", uuid.New(), b.ModelID, b.AdapterID)
		} else {
			result = tx.Exec(`UPDATE mon_model_adapter SET adapter_id=?,version=version+1 WHERE model_id=? AND version=? AND NOT EXISTS (
 SELECT 1 FROM mon_endpoint_device l JOIN ast_device d ON d.id=l.device_id JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id WHERE v.model_id=?)`, b.AdapterID, b.ModelID, b.Version, b.ModelID)
		}
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return apperr.ErrResourceConflict
		}
		b.Version++
		return recordConfig(tx, actor, b.ModelID, "model", b.Version, b)
	})
}

func (r *collectionControl) Save(ctx context.Context, actor uuid.UUID, d domain.CollectionDevice, addressesChanged bool) error {
	if !r.locked {
		return errors.New("collection write outside transaction")
	}
	db := r.db.WithContext(ctx)
	if d.Targets > 1 {
		// Only change this member's opt-in. Never disable the entire shared endpoint.
		result := db.Exec("UPDATE mon_endpoint_device SET managed=?,version=version+1 WHERE endpoint_id=? AND device_id=? AND is_default", d.Enabled, d.EndpointID, d.DeviceID)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return apperr.ErrResourceConflict
		}
		if err := db.Raw("UPDATE mon_endpoint SET version=version+1 WHERE id=? RETURNING version", d.EndpointID).Scan(&d.Version).Error; err != nil {
			return err
		}
		return recordConfig(db, actor, d.EndpointID, "endpoint", d.Version, d)
	}
	if d.EndpointID == uuid.Nil {
		d.EndpointID = uuid.New()
		if err := db.Exec(`INSERT INTO mon_endpoint(id,name,executor_id,adapter_id,credential_id,enabled,failback,delay_seconds) VALUES(?,?,?,?,?,?,?,?)`, d.EndpointID, d.AssetCode, d.NodeID, d.AdapterID, d.CredentialID, d.Enabled, d.Failback, d.DelaySeconds).Error; err != nil {
			return err
		}
		if err := db.Exec("INSERT INTO mon_endpoint_device(id,endpoint_id,device_id,managed,is_default) VALUES(?,?,?,true,true)", uuid.New(), d.EndpointID, d.DeviceID).Error; err != nil {
			return err
		}
	} else {
		result := db.Exec(`UPDATE mon_endpoint SET executor_id=?,credential_id=?,enabled=?,failback=?,delay_seconds=?,version=version+1 WHERE id=? AND version=?`, d.NodeID, d.CredentialID, d.Enabled, d.Failback, d.DelaySeconds, d.EndpointID, d.Version)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return apperr.ErrResourceConflict
		}
	}
	if addressesChanged {
		// Reordering addresses preserves per-address credentials and nonstandard ports.
		var previous []struct {
			IPAddressID  uuid.UUID
			Port         int
			CredentialID *uuid.UUID
		}
		if err := db.Raw("SELECT ip_address_id,port,credential_id FROM mon_endpoint_address WHERE endpoint_id=? AND valid_until IS NULL FOR UPDATE", d.EndpointID).Scan(&previous).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		if err := db.Exec("UPDATE mon_endpoint_address SET valid_until=? WHERE endpoint_id=? AND valid_until IS NULL", now, d.EndpointID).Error; err != nil {
			return err
		}
		for i, id := range d.AddressIDs {
			port := 443
			if d.Adapter == "huawei.oceanstor" {
				port = 8088
			}
			var override *uuid.UUID
			for _, old := range previous {
				if old.IPAddressID == id {
					port = old.Port
					override = old.CredentialID
					break
				}
			}
			if err := db.Exec("INSERT INTO mon_endpoint_address(id,endpoint_id,ip_address_id,priority,valid_from,port,credential_id) VALUES(?,?,?,?,?,?,?)", uuid.New(), d.EndpointID, id, i+1, now, port, override).Error; err != nil {
				return err
			}
		}
	}
	d.Version++
	return recordConfig(db, actor, d.EndpointID, "endpoint", d.Version, d)
}
