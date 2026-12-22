package repository

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infranexus/internal/domain"
)

type cablingRepository struct{ db *gorm.DB }

func cabRows[T any](db *gorm.DB, q domain.CablingFilter, fields, search, order string) (domain.AssetRows[T], error) {
	out := domain.AssetRows[T]{Page: q.Page, PageSize: q.PageSize, Items: []T{}}
	if term := strings.TrimSpace(q.Search); term != "" {
		db = db.Where("strpos(lower(concat_ws(chr(31),"+search+")),lower(?))>0", term)
	}
	if err := db.Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := db.Select(fields).Order(order).Limit(q.PageSize).Offset((q.Page - 1) * q.PageSize).Scan(&out.Items).Error
	return out, err
}
func (r cablingRepository) Locations(ctx context.Context, q domain.CablingFilter) (domain.AssetRows[domain.CabLocation], error) {
	db := r.db.WithContext(ctx).Table("dc_location n").Joins("LEFT JOIN dc_location p ON p.uid=n.parent").Joins("LEFT JOIN dc_location g ON g.uid=p.parent").Where("n.type IN ('room','rack') AND n.status=1 AND n.deleted_at IS NULL")
	return cabRows[domain.CabLocation](db, q, "n.uid id,concat_ws(' / ',g.name,p.name,n.name) label,CASE WHEN n.type='rack' THEN n.parent END room_id", "n.name,p.name,g.name", "n.type DESC,n.name,n.uid")
}
func (r cablingRepository) ValidLocation(ctx context.Context, room uuid.UUID, rack *uuid.UUID) (bool, error) {
	db := r.db.WithContext(ctx).Table("dc_location n").Where("n.uid=? AND n.type='room' AND n.status=1 AND n.deleted_at IS NULL", room)
	if rack != nil {
		db = db.Joins("JOIN dc_location r ON r.parent=n.uid AND r.uid=? AND r.type='rack' AND r.status=1 AND r.deleted_at IS NULL", *rack)
	}
	var count int64
	err := db.Count(&count).Error
	return count == 1, err
}
func (r cablingRepository) Frames(ctx context.Context, q domain.CablingFilter) (domain.AssetRows[domain.CabFrame], error) {
	db := r.db.WithContext(ctx).Table("cab_odf_frame f").Joins("JOIN dc_location room ON room.uid=f.room_id").Joins("LEFT JOIN dc_location rack ON rack.uid=f.rack_id")
	return cabRows[domain.CabFrame](db, q, `f.*,concat_ws(' / ',room.name,rack.name) location,
 (SELECT count(*) FROM cab_face_view v WHERE v.frame_id=f.id AND v.side='front' AND v.polarity<>'unknown') mapped,
 (SELECT count(*) FROM cab_face_view v JOIN cab_connection c ON c.termination_id=v.id AND c.disconnected_at IS NULL WHERE v.frame_id=f.id) occupied`, "f.code,f.name,room.name,rack.name", "f.created_at DESC,f.id")
}
func (r cablingRepository) faceQuery(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("cab_face_view v").Joins("LEFT JOIN cab_connection x ON x.termination_id=v.id AND x.disconnected_at IS NULL").Joins("LEFT JOIN cab_end_view e ON e.id=x.end_id").Where("v.active")
}

const faceColumns = "v.*,x.id connection_id,e.label end_label"

func (r cablingRepository) Faces(ctx context.Context, q domain.CablingFilter) (domain.AssetRows[domain.CabFace], error) {
	db := r.faceQuery(ctx).Joins(cabPlaces)
	if q.FrameID != uuid.Nil {
		db = db.Where("v.frame_id=?", q.FrameID)
	}
	if q.Side != "" {
		db = db.Where("v.side=?", q.Side)
	}
	if q.Available {
		db = db.Where("x.id IS NULL AND NOT EXISTS (SELECT 1 FROM cab_work_claim w WHERE w.resource_id=v.id)").Where("NOT " + cabPortBlocked)
	}
	if q.Connector != "" {
		db = db.Where("upper(v.connector)=?", q.Connector)
	}
	return cabRows[domain.CabFace](db, q, faceColumns, "v.label,e.label,v.device_port_id::text,v.id::text,room.name,rack.name", "v.frame_id,v.tray_no,v.port_no,v.side,v.label,v.id")
}
func (r cablingRepository) Cables(ctx context.Context, q domain.CablingFilter) (domain.AssetRows[domain.CabCable], error) {
	db := r.db.WithContext(ctx).Table("cab_cable c")
	return cabRows[domain.CabCable](db, q, `c.*,(SELECT count(*) FROM cab_cable_end e JOIN cab_connection x ON x.end_id=e.id AND x.disconnected_at IS NULL WHERE e.cable_id=c.id) occupied`, "c.code,c.media,c.connector_a,c.connector_b", "c.created_at DESC,c.id")
}
func (r cablingRepository) endQuery(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("cab_end_view e").Joins("LEFT JOIN cab_connection x ON x.end_id=e.id AND x.disconnected_at IS NULL").Joins("LEFT JOIN cab_face_view v ON v.id=x.termination_id")
}

const endColumns = `e.*,x.id connection_id,x.termination_id,v.label face_label,
 (SELECT count(*) FROM cab_work_claim w WHERE w.resource_id=e.id AND NOT w.active) reserved,
 (SELECT count(*) FROM cab_work_claim w WHERE w.resource_id=e.id AND w.active) in_use,
 (SELECT count(*) FROM cab_work_claim w WHERE w.resource_id=e.id AND w.release_task_id IS NOT NULL) pending_release`

func (r cablingRepository) Ends(ctx context.Context, q domain.CablingFilter) (domain.AssetRows[domain.CabEnd], error) {
	db := r.endQuery(ctx)
	if q.CableID != uuid.Nil {
		db = db.Where("e.cable_id=?", q.CableID)
	}
	if q.Available {
		db = db.Where("x.id IS NULL AND NOT EXISTS (SELECT 1 FROM cab_work_claim w WHERE w.resource_id=e.id)")
	}
	if q.Side != "" {
		db = db.Where("e.side=?", q.Side)
	}
	return cabRows[domain.CabEnd](db, q, endColumns, "e.label,v.label,e.id::text", "e.code,e.side,e.plug_no")
}
func (r cablingRepository) Cores(ctx context.Context, q domain.CablingFilter) (domain.AssetRows[domain.CabCore], error) {
	db := r.db.WithContext(ctx).Table("cab_fiber_core f").Joins("JOIN cab_cable c ON c.id=f.cable_id")
	if q.CableID != uuid.Nil {
		db = db.Where("f.cable_id=?", q.CableID)
	}
	return cabRows[domain.CabCore](db, q, "f.*,c.code", "c.code,f.core_no::text", "c.code,f.core_no")
}
func (r cablingRepository) Connections(ctx context.Context, q domain.CablingFilter) (domain.AssetRows[domain.CabConnection], error) {
	db := r.db.WithContext(ctx).Table("cab_connection x").Joins("JOIN cab_end_view e ON e.id=x.end_id").Joins("JOIN cab_face_view v ON v.id=x.termination_id")
	if q.CableID != uuid.Nil {
		db = db.Where("e.cable_id=?", q.CableID)
	}
	if q.FrameID != uuid.Nil {
		db = db.Where("v.frame_id=?", q.FrameID)
	}
	return cabRows[domain.CabConnection](db, q, "x.*,v.device_port_id,e.label end_label,v.label face_label,(SELECT order_id FROM ast_ticket_task WHERE id=x.connect_task_id) connect_order_id,(SELECT order_id FROM ast_ticket_task WHERE id=x.disconnect_task_id) disconnect_order_id", "e.label,v.label,v.device_port_id::text,x.evidence,x.removal_note", "x.connected_at DESC,x.id")
}

func (r cablingRepository) AddFrame(ctx context.Context, f *domain.CabFrame) error {
	db := r.db.WithContext(ctx)
	if err := db.Table("cab_odf_frame").Create(f).Error; err != nil {
		return err
	}
	return db.Exec(`WITH slots AS (
 INSERT INTO cab_odf_port(frame_id,tray_no,port_no)
 SELECT ?,tray,n FROM generate_series(1,?::int) tray CROSS JOIN generate_series(1,?::int) n RETURNING id,port_no)
 INSERT INTO cab_termination(id,odf_port_id,side,channel,number)
 SELECT gen_random_uuid(),slots.id,s,1,slots.port_no::text FROM slots CROSS JOIN unnest(ARRAY['front','rear']) s`, f.ID, f.Trays, f.PortsPerTray).Error
}
func (r cablingRepository) AddCable(ctx context.Context, c *domain.CabCable) error {
	db := r.db.WithContext(ctx)
	if err := db.Table("cab_cable").Create(c).Error; err != nil {
		return err
	}
	for _, end := range []struct {
		side, connector string
		width           int
	}{{"A", c.ConnectorA, c.WidthA}, {"B", c.ConnectorB, c.WidthB}} {
		if err := db.Exec(`INSERT INTO cab_cable_end(cable_id,side,connector,plug_no,first_lane,lanes)
 SELECT ?,?,?,n,1+(n-1)*?::int,? FROM generate_series(1,?::int) n`, c.ID, end.side, end.connector, end.width, end.width, c.CoreCount/end.width).Error; err != nil {
			return err
		}
	}
	if c.Media == "CAT6" || c.Media == "CAT6A" {
		return nil
	}
	return db.Exec(`INSERT INTO cab_fiber_core(cable_id,core_no,a_channel,b_channel,pair_no)
 SELECT id,n,n,CASE polarity WHEN 'straight' THEN n WHEN 'reverse' THEN core_count+1-n END,
 CASE WHEN width_a=2 OR width_b=2 THEN (n+1)/2 END
 FROM cab_cable CROSS JOIN LATERAL generate_series(1,core_count) n WHERE id=?`, c.ID).Error
}
func (r cablingRepository) Mapping(ctx context.Context, id uuid.UUID, version int64, polarity, note string, actor uuid.UUID) (bool, error) {
	db := r.db.WithContext(ctx)
	update := db.Exec("UPDATE cab_odf_port SET version=version+1 WHERE id=? AND version=?", id, version)
	if update.Error != nil || update.RowsAffected != 1 {
		return false, update.Error
	}
	at, err := r.TraceTime(ctx)
	if err != nil {
		return false, err
	}
	if err := db.Exec(`UPDATE cab_internal_link SET valid_until=? WHERE valid_until IS NULL AND from_id IN
 (SELECT id FROM cab_termination WHERE odf_port_id=?)`, at, id).Error; err != nil {
		return false, err
	}
	if polarity == "unknown" {
		return true, nil
	}
	err = db.Exec(`INSERT INTO cab_internal_link(from_id,to_id,from_lane,to_lane,polarity,evidence,created_by,valid_from)
 SELECT a.id,b.id,n,CASE WHEN ?='reverse' THEN f.lanes+1-n ELSE n END,?,?,?,?
 FROM cab_odf_port p JOIN cab_odf_frame f ON f.id=p.frame_id
 JOIN cab_termination a ON a.odf_port_id=p.id AND a.side='front'
 JOIN cab_termination b ON b.odf_port_id=p.id AND b.side='rear'
 CROSS JOIN LATERAL generate_series(1,f.lanes) n WHERE p.id=?`, polarity, polarity, note, actor, at, id).Error
	return err == nil, err
}
func (r cablingRepository) End(ctx context.Context, id uuid.UUID) (domain.CabEnd, error) {
	var end domain.CabEnd
	err := r.endQuery(ctx).Select(endColumns).Where("e.id=?", id).Take(&end).Error
	return end, err
}
func (r cablingRepository) Face(ctx context.Context, id uuid.UUID) (domain.CabFace, error) {
	// Lock the physical socket before re-reading its active module and connector.
	var locked []uuid.UUID
	if err := r.db.WithContext(ctx).Raw("SELECT p.id FROM cab_device_port p JOIN cab_termination t ON t.device_port_id=p.id WHERE t.id=? FOR UPDATE OF p", id).Scan(&locked).Error; err != nil {
		return domain.CabFace{}, err
	}
	face, err := r.WorkFace(ctx, id)
	if err == nil && face.ID == uuid.Nil {
		return face, gorm.ErrRecordNotFound
	}
	return face, err
}
func (r cablingRepository) WorkFace(ctx context.Context, id uuid.UUID) (domain.CabFace, error) {
	var face domain.CabFace
	err := r.faceQuery(ctx).Select(faceColumns).Where("v.id=?", id).Scan(&face).Error
	return face, err
}
func (r cablingRepository) Connect(ctx context.Context, id, end, face, actor uuid.UUID, note string, task *uuid.UUID) error {
	db := r.db.WithContext(ctx)
	if err := db.Exec("INSERT INTO cab_connection(id,end_id,termination_id,connected_by,evidence,connect_task_id) VALUES (?,?,?,?,?,?)", id, end, face, actor, note, task).Error; err != nil {
		return err
	}
	return db.Exec("UPDATE cab_cable_end SET version=version+1 WHERE id=?", end).Error
}
func (r cablingRepository) Disconnect(ctx context.Context, id, end, actor uuid.UUID, note string, task *uuid.UUID) (bool, error) {
	db := r.db.WithContext(ctx)
	res := db.Exec(`UPDATE cab_connection SET disconnected_at=clock_timestamp(),disconnected_by=?,removal_note=?,disconnect_task_id=? WHERE id=? AND end_id=? AND disconnected_at IS NULL`, actor, note, task, id, end)
	if res.Error != nil || res.RowsAffected != 1 {
		return false, res.Error
	}
	return true, db.Exec("UPDATE cab_cable_end SET version=version+1 WHERE id=?", end).Error
}

// Serialize component removal with plug insertion, including a module under a fixed socket.
func (r cablingRepository) Wired(ctx context.Context, device uuid.UUID, allocations []uuid.UUID) (bool, error) {
	db := r.db.WithContext(ctx)
	var ids []uuid.UUID
	err := db.Raw(`SELECT p.id FROM cab_device_port p LEFT JOIN cab_port_module m ON m.port_id=p.id AND m.valid_until IS NULL
 WHERE p.device_id=? AND p.valid_until IS NULL AND (p.allocation_id IN ? OR m.allocation_id IN ?) ORDER BY p.id FOR UPDATE OF p`, device, allocations, allocations).Scan(&ids).Error
	if err != nil || len(ids) == 0 {
		return false, err
	}
	var n int64
	err = db.Table("cab_work_claim c").Joins("JOIN cab_termination t ON t.id=c.resource_id").Where("t.device_port_id IN ?", ids).Count(&n).Error
	if err != nil || n > 0 {
		return n > 0, err
	}
	err = db.Table("cab_connection x").Joins("JOIN cab_termination t ON t.id=x.termination_id").Where("t.device_port_id IN ? AND x.disconnected_at IS NULL", ids).Count(&n).Error
	return n > 0, err
}

func (r cablingRepository) CableMapping(ctx context.Context, id uuid.UUID, version int64, polarity, note string) (bool, error) {
	db := r.db.WithContext(ctx)
	result := db.Exec("UPDATE cab_cable SET version=version+1,polarity=?,evidence=? WHERE id=? AND version=? AND media NOT IN ('CAT6','CAT6A')", polarity, note, id, version)
	if result.Error != nil || result.RowsAffected == 0 {
		return false, result.Error
	}
	// Release the old permutation before assigning new unique B channels.
	if err := db.Exec("UPDATE cab_fiber_core SET b_channel=NULL WHERE cable_id=?", id).Error; err != nil {
		return false, err
	}
	if polarity == "unknown" {
		return true, nil
	}
	err := db.Exec(`UPDATE cab_fiber_core f SET b_channel=CASE c.polarity WHEN 'straight' THEN f.core_no ELSE c.core_count+1-f.core_no END FROM cab_cable c WHERE c.id=f.cable_id AND c.id=?`, id).Error
	return err == nil, err
}

func (r cablingRepository) TraceTime(ctx context.Context) (time.Time, error) {
	var at time.Time
	err := r.db.WithContext(ctx).Raw("SELECT clock_timestamp()").Scan(&at).Error
	return at, err
}

// Resolve only the requested lane. The receiving read lock spans the whole walk.
func (r cablingRepository) TraceNode(ctx context.Context, kind string, id uuid.UUID, lane int, at time.Time) (domain.CabNode, error) {
	db := r.db.WithContext(ctx)
	var n domain.CabNode
	if kind == "end" {
		err := db.Raw(`WITH src AS (
 SELECT e.*,e.first_lane+?::int-1 ch,c.core_count,m.id mapping_id,m.polarity
 FROM cab_end_view e JOIN cab_cable c ON c.id=e.cable_id
 LEFT JOIN LATERAL (SELECT id,polarity FROM cab_cable_mapping WHERE cable_id=c.id AND valid_from<=? ORDER BY valid_from DESC,version DESC LIMIT 1) m ON true
 WHERE e.id=? AND c.created_at<=?
 ), mapped AS (
 SELECT *,CASE WHEN connector='RJ45' OR polarity='straight' THEN ch WHEN polarity='reverse' THEN core_count+1-ch END dest FROM src)
 SELECT s.id,s.label,'end' kind,s.lanes width,s.mapping_id,s.polarity,
 CASE WHEN s.connector='RJ45' THEN 0 WHEN s.side='A' THEN s.ch ELSE s.dest END core,
 p.id peer_id,s.dest-p.first_lane+1 peer_lane,x.id connection_id,x.termination_id plug_id
 FROM mapped s LEFT JOIN cab_cable_end p ON p.cable_id=s.cable_id AND p.side<>s.side AND s.dest BETWEEN p.first_lane AND p.first_lane+p.lanes-1
 LEFT JOIN cab_connection x ON x.end_id=s.id AND x.connected_at<=? AND (x.disconnected_at IS NULL OR x.disconnected_at>?)`, lane, at, id, at, at, at).Scan(&n).Error
		return n, err
	}
	filter := "v.id=?"
	if kind == "device" {
		filter = "v.device_port_id=?"
	}
	err := db.Raw(`SELECT v.id,v.label,v.side kind,
 CASE WHEN v.side='device' THEN coalesce(e.lanes, CASE upper(coalesce(nullif(rev.spec->>'connector',''),d.connector_type))
 WHEN 'LC-DUPLEX' THEN 2 WHEN 'MPO-8' THEN 8 WHEN 'MPO-12' THEN 12 WHEN 'MPO-24' THEN 24 ELSE 1 END) ELSE v.lanes END width,
 x.id connection_id,x.end_id plug_id,l.id mapping_id,l.polarity,
 CASE WHEN v.side='front' THEN l.to_id ELSE l.from_id END peer_id,
 CASE WHEN v.side='front' THEN l.to_lane ELSE l.from_lane END peer_lane
 FROM cab_face_view v LEFT JOIN cab_odf_frame f ON f.id=v.frame_id
 LEFT JOIN cab_device_port d ON d.id=v.device_port_id
 LEFT JOIN cab_port_module pm ON pm.port_id=d.id AND pm.valid_from<=? AND (pm.valid_until IS NULL OR pm.valid_until>?)
 LEFT JOIN part_item i ON i.id=pm.part_item_id LEFT JOIN part_model_revision rev ON rev.id=i.part_model_revision_id
 LEFT JOIN cab_connection x ON x.termination_id=v.id AND x.connected_at<=? AND (x.disconnected_at IS NULL OR x.disconnected_at>?)
 LEFT JOIN cab_cable_end e ON e.id=x.end_id
 LEFT JOIN cab_internal_link l ON ((l.from_id=v.id AND l.from_lane=?) OR (l.to_id=v.id AND l.to_lane=?))
 AND l.valid_from<=? AND (l.valid_until IS NULL OR l.valid_until>?)
 WHERE `+filter+` AND (f.created_at<=? OR (d.valid_from<=? AND (d.valid_until IS NULL OR d.valid_until>?)))`, at, at, at, at, lane, lane, at, at, id, at, at, at).Scan(&n).Error
	return n, err
}
