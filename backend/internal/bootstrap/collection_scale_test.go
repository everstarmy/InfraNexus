package bootstrap

import (
	"fmt"
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"gorm.io/gorm"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

// Build a large read model in the disposable schema. Only the first device
// goes through receiving and mounting; the others are synthetic projections.
func scaleFixture(t *testing.T, count int) mountFixture {
	t.Helper()
	if os.Getenv("INFRANEXUS_C14") != "1" {
		t.Skip("dedicated load run")
	}
	f, d := pollFixture(t)
	subnet := managedCreate[domain.Subnet](t, f.app, f.token, "/api/v1/ipam/subnets", map[string]any{
		"name": "模拟采集网", "network_scope_id": f.scope.ID, "security_zone_id": f.zone.ID, "cidr": "10.42.0.0/19", "gateway": "10.42.0.1", "usage_type": "bmc", "is_allocatable": true,
	})
	err := f.container.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`CREATE TEMP TABLE fleet ON COMMIT DROP AS SELECT i,gen_random_uuid() dev,gen_random_uuid() item,gen_random_uuid() ep,gen_random_uuid() ip,'LOAD-'||i sn FROM generate_series(1,?::int) i`, count-1).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO ast_purchase_batch SELECT (jsonb_populate_record(b,jsonb_build_object('id',gen_random_uuid(),'number','SCALE','state','draft','external_order_no','SCALE','contract_no','SCALE','submitted_contract_id',null,'submitted_by',null,'opened_at',null,'completed_at',null))).* FROM ast_purchase_batch b LIMIT 1`).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO ast_purchase_line SELECT (jsonb_populate_record(l,jsonb_build_object('id',gen_random_uuid(),'purchase_batch_id',(SELECT id FROM ast_purchase_batch WHERE number='SCALE'),'planned_quantity',?::int,'accepted_quantity',?::int))).* FROM ast_purchase_line l JOIN ast_receipt_item r ON r.purchase_line_id=l.id JOIN ast_device d ON d.source_receipt_item_id=r.id WHERE d.id=?`, count-1, count-1, d.DeviceID).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO ast_receipt(id,created_at,updated_at,number,purchase_batch_id,state,created_by,result)
SELECT gen_random_uuid(),now(),now(),'SCALE',(SELECT id FROM ast_purchase_batch WHERE number='SCALE'),'draft',r.created_by,'{}' FROM ast_receipt r JOIN ast_receipt_item i ON i.receipt_id=r.id JOIN ast_device d ON d.source_receipt_item_id=i.id WHERE d.id=?`, d.DeviceID).Error; err != nil {
			return err
		}
		for i, step := range []struct {
			sql  string
			args []any
		}{
			{`INSERT INTO res_object SELECT (jsonb_populate_record(r,jsonb_build_object('id',f.dev))).* FROM res_object r CROSS JOIN fleet f WHERE r.id=?`, []any{d.DeviceID}},
			{`INSERT INTO ast_receipt_item SELECT (jsonb_populate_record(r,jsonb_build_object('id',f.item,'purchase_line_id',(SELECT l.id FROM ast_purchase_line l JOIN ast_purchase_batch b ON b.id=l.purchase_batch_id WHERE b.number='SCALE'),'receipt_id',(SELECT id FROM ast_receipt WHERE number='SCALE'),'serial_number',f.sn,'normalized_sn',f.sn))).* FROM ast_receipt_item r JOIN ast_device d ON d.source_receipt_item_id=r.id CROSS JOIN fleet f WHERE d.id=?`, []any{d.DeviceID}},
			{`INSERT INTO ast_device SELECT (jsonb_populate_record(d,jsonb_build_object('id',f.dev,'asset_code',f.sn,'serial_number',f.sn,'normalized_sn',f.sn,'source_receipt_item_id',f.item))).* FROM ast_device d CROSS JOIN fleet f WHERE d.id=?`, []any{d.DeviceID}},
			{`INSERT INTO ast_receipt_baseline SELECT (jsonb_populate_record(b,jsonb_build_object('id',gen_random_uuid(),'device_id',f.dev,'receipt_item_id',f.item))).* FROM ast_receipt_baseline b CROSS JOIN fleet f WHERE b.device_id=?`, []any{d.DeviceID}},
			{`INSERT INTO mon_endpoint SELECT (jsonb_populate_record(e,jsonb_build_object('id',f.ep,'name',f.sn))).* FROM mon_endpoint e JOIN mon_endpoint_device b ON e.id=b.endpoint_id CROSS JOIN fleet f WHERE b.device_id=?`, []any{d.DeviceID}},
			{`INSERT INTO mon_endpoint_device(id,endpoint_id,device_id,managed,is_default) SELECT gen_random_uuid(),ep,dev,true,true FROM fleet`, nil},
			{`INSERT INTO ipam_ip_address SELECT (jsonb_populate_record(p,jsonb_build_object('id',f.ip,'subnet_id',?::uuid,'ip_integer',('10.42.0.1'::inet-'0.0.0.0'::inet)+f.i))).* FROM ipam_ip_address p CROSS JOIN fleet f WHERE p.id=?`, []any{subnet.ID, d.Addresses[0].ID}},
			{`INSERT INTO ipam_allocation SELECT (jsonb_populate_record(a,jsonb_build_object('id',gen_random_uuid(),'address_id',f.ip,'device_id',f.dev))).* FROM ipam_allocation a CROSS JOIN fleet f WHERE a.device_id=?`, []any{d.DeviceID}},
			{`INSERT INTO mon_endpoint_address(id,endpoint_id,ip_address_id,priority) SELECT gen_random_uuid(),ep,ip,1 FROM fleet`, nil},
		} {
			res := tx.Exec(step.sql, step.args...)
			if res.Error != nil || res.RowsAffected != int64(count-1) {
				return fmt.Errorf("fixture step %d rows %d: %w", i, res.RowsAffected, res.Error)
			}
		}
		return tx.Exec(`UPDATE ast_receipt SET state='completed',completed_by=created_by,completed_at=now() WHERE number='SCALE'`).Error
	})
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestCollectionOverviewScale(t *testing.T) {
	const devices = 5000
	f := scaleFixture(t, devices)
	db := f.container.DB
	// Twenty historical tasks per device, including five failed auto attempts.
	if err := db.Exec(`INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,state,queued_at,started_at,deadline,finished_at,duration_ms)
 SELECT gen_random_uuid(),b.device_id,b.endpoint_id,e.version,'probe','load',CASE WHEN i%4=0 THEN 'failed' ELSE 'succeeded' END,
 now()-i*interval '1 minute',now()-i*interval '1 minute',now()-i*interval '1 minute'+interval '10 seconds',now()-i*interval '1 minute'+interval '1 second',i*50
 FROM mon_endpoint_device b JOIN mon_endpoint e ON e.id=b.endpoint_id CROSS JOIN generate_series(1,20) i`).Error; err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"mon_poll_task", "mon_endpoint_device", "mon_endpoint", "ast_device", "ipam_allocation", "mon_endpoint_address"} {
		if err := db.Exec("ANALYZE " + table).Error; err != nil {
			t.Fatal(err)
		}
	}
	svc := service.NewCollectionOverviewService(repository.NewCollectionOverviewRepository(db), true, nil, nil, nil)
	var wg sync.WaitGroup
	durations := make([]time.Duration, 24)
	for w := range 4 {
		wg.Go(func() {
			for i := w; i < len(durations); i += 4 {
				q := domain.OverviewQuery{Minutes: 1440, View: "devices", Filter: "missing"}
				if i%2 == 1 {
					q.View = "tasks"
					q.Filter = "errors"
				}
				start := time.Now()
				got, err := svc.Overview(t.Context(), q)
				durations[i] = time.Since(start)
				if err != nil || got.Durations.Count != devices*20 || got.Durations.P95 != 950 || got.Eligible != devices || got.Enabled != devices || got.Missing != devices*5 || got.States["failed"] != devices*5 || got.States["succeeded"] != devices*15 || got.Abnormal != devices || len(got.Tasks)+len(got.Devices) != 25 || q.View == "tasks" && got.Total != devices*5 || q.View == "devices" && (got.Total != devices || got.Devices[0].Block != "") {
					t.Errorf("snapshot %d eligible=%d enabled=%d total=%d missing=%d err=%v", i, got.Eligible, got.Enabled, got.Total, got.Missing, err)
					return
				}
			}
		})
	}
	wg.Wait()
	if t.Failed() {
		return
	}
	slices.Sort(durations)
	p95 := durations[22]
	t.Logf("overview devices=%d tasks=100000 concurrency=4 n=%d p50=%v p95=%v max=%v", devices, len(durations), durations[11], p95, durations[23])
	if p95 > 2*time.Second {
		t.Error("overview exceeded local p95 budget")
	}
}
