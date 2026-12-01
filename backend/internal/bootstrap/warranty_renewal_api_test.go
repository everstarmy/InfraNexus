package bootstrap

import (
	"testing"

	"github.com/google/uuid"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestPartialWarrantyRenewal(t *testing.T) {
	f := newMountFixture(t, 20, 1)
	ids := make([]uuid.UUID, 0, 20)
	targets := make([]domain.WarrantyTarget, 0, 12)
	for i, d := range f.devices {
		ids = append(ids, d.ID)
		if i < 12 {
			targets = append(targets, domain.WarrantyTarget{DeviceID: d.ID})
		}
	}
	db := f.container.DB
	if err := db.Exec("UPDATE ast_device SET warranty_end_date=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date + 30 WHERE id IN ?", ids).Error; err != nil {
		t.Fatal(err)
	}
	root := "/assets/warranty-renewals"
	expectCode(t, receivingRequest(t, f.app, "GET", root+"/summary", f.approver, "", nil), 403, response.CodePermissionDenied)
	check := func(count, active int64, state string) {
		t.Helper()
		summary := receivingOK[domain.RenewalCounts](t, f.app, "GET", root+"/summary", f.token, nil)
		groups := receivingOK[domain.AssetRows[domain.RenewalGroup]](t, f.app, "GET", root+"?renewal_bucket=expiring", f.token, nil)
		if summary.Expiring != count || len(groups.Items) != 1 || groups.Items[0].Devices != count {
			t.Fatalf("want %d devices, got %+v %+v", count, summary, groups)
		}
		group := groups.Items[0]
		if group.InProgress != active {
			t.Fatalf("want %d in progress, got %+v", active, group)
		}
		for _, filter := range []string{"pending", "active"} {
			rows := receivingOK[response.PageData[struct {
				Renewal *domain.RenewalProgress `json:"renewal"`
			}]](t, f.app, "GET", "/assets/devices?renewal_bucket=expiring&renewal_group="+group.GroupKey+"&renewal_progress="+filter, f.token, nil)
			want := active
			if filter == "pending" {
				want = count - active
			}
			if rows.Total != want {
				t.Fatalf("wrong %s count %d, want %d", filter, rows.Total, want)
			}
			for _, row := range rows.Items {
				if (filter == "active") != (row.Renewal != nil) {
					t.Fatal("detail progress mismatch")
				}
				if row.Renewal != nil && (row.Renewal.State != state || row.Renewal.OrderID == nil || row.Renewal.Number == "") {
					t.Fatalf("incorrect visible order: %+v", row.Renewal)
				}
			}
		}
		if group.RemainingDays == nil || *group.RemainingDays != 30 {
			t.Fatalf("wrong group deadline: %+v", group)
		}
		list := receivingOK[response.PageData[domain.AssetDevice]](t, f.app, "GET", "/assets/devices?renewal_bucket=expiring&renewal_group="+group.GroupKey, f.token, nil)
		if list.Total != count || int64(len(list.Items)) != count {
			t.Fatalf("unexpected drilldown: %d", list.Total)
		}
		if count == 8 {
			for _, d := range list.Items {
				for _, target := range targets {
					if target.DeviceID == d.ID {
						t.Fatal("renewed device still in reminder")
					}
				}
			}
		}
	}
	check(20, 0, "")
	_, _, approver := createWorkOrderActor(t, f, "renewal-approver", "续保审批", "renewal-approver", "read", "approve", "change")
	cmd := domain.WorkOrderCommand{
		Title: "部分设备续保", Tasks: []domain.WorkOrderTaskInput{{TaskType: domain.TaskDeviceWarranty, StageOrder: 1, Sequence: 1, Title: "续保十二台", Payload: domain.WarrantyTaskPayload{Warranty: &domain.WarrantyTerms{Months: 24, ContractNo: "RENEW-12"}, Items: targets}}}}
	_, _, other := createWorkOrderActor(t, f, "renewal-planner", "续保办理", "renewal-planner", "read", "plan", "submit", "change")
	results := make(chan apiResult, 2)
	start := make(chan struct{})
	for _, token := range []string{other, f.token} {
		go func() {
			<-start
			results <- receivingRequest(t, f.app, "POST", "/work-orders", token, uuid.NewString(), cmd)
		}()
	}
	close(start)
	first, second := <-results, <-results
	if first.Status != 200 {
		first, second = second, first
	}
	expectCode(t, first, 200, response.CodeSuccess)
	expectCode(t, second, 409, response.CodeResourceConflict)
	issues := decode[[]domain.MountIssue](t, second.Data)
	if len(issues) != 12 || issues[0].Code != "RENEWAL_IN_PROGRESS" {
		t.Fatalf("wrong overlap details: %+v", issues)
	}
	order := decode[domain.MountOrder](t, first.Data)
	check(20, 12, domain.MountDraft)
	f.transition(t, order, "cancel", f.token, domain.WorkOrderCommand{Reason: "重新安排续保"})
	check(20, 0, "")
	order = receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, cmd)
	_, role, reader := createWorkOrderActor(t, f, "renewal-reader", "设备核对", "renewal-reader", "read")
	grants := permissionIDs(t, f.container, domain.APIPermissionCode("GET", "/api/v1/assets/devices"), domain.APIPermissionCode("GET", "/api/v1/work-orders/:id"))
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, grants), 200, response.CodeSuccess)
	hidden := receivingOK[response.PageData[struct {
		Renewal *domain.RenewalProgress `json:"renewal"`
	}]](t, f.app, "GET", "/assets/devices?renewal_bucket=expiring&renewal_progress=active", reader, nil)
	if hidden.Total != 12 {
		t.Fatalf("wrong active count for reader: %d", hidden.Total)
	}
	for _, row := range hidden.Items {
		if row.Renewal == nil || row.Renewal.State != domain.MountDraft || row.Renewal.OrderID != nil || row.Renewal.Number != "" {
			t.Fatalf("unexpected restricted order data: %+v", row.Renewal)
		}
	}
	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	order = f.transition(t, order, "approve", approver, domain.WorkOrderCommand{})
	order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	check(20, 12, domain.MountAcceptancePending)
	f.transition(t, order, "accept", f.acceptor, domain.WorkOrderCommand{Reason: "核实合同"})
	check(8, 0, "")
	if err := db.Exec("UPDATE ast_device SET warranty_end_date=CASE id WHEN ? THEN NULL WHEN ? THEN (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - 1 WHEN ? THEN (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date + 31 ELSE (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date END WHERE id IN ?", ids[12], ids[13], ids[14], ids[12:]).Error; err != nil {
		t.Fatal(err)
	}
	summary := receivingOK[domain.RenewalCounts](t, f.app, "GET", root+"/summary", f.token, nil)
	if summary.Expiring != 5 || summary.Expired != 1 || summary.Unknown != 1 {
		t.Fatalf("incorrect boundary counts: %+v", summary)
	}
	unknown := receivingOK[response.PageData[struct {
		Contracts []domain.DeviceContract `json:"contracts"`
	}]](t, f.app, "GET", "/assets/devices?renewal_bucket=unknown", f.token, nil)
	if len(unknown.Items) != 1 || len(unknown.Items[0].Contracts) != 1 || !unknown.Items[0].Contracts[0].Current || unknown.Items[0].Contracts[0].Category != "purchase" {
		t.Fatalf("incorrect contracts for review: %+v", unknown)
	}

	options := receivingOK[domain.AssetRows[domain.ContractChoice]](t, f.app, "GET", "/assets/device-contracts?category=maintenance&search=RENEW-12", f.token, nil)
	if len(options.Items) != 1 {
		t.Fatalf("expected one signed renewal contract: %+v", options)
	}
	receivingOK[domain.ContractBatchResult](t, f.app, "POST", "/assets/device-contracts/"+options.Items[0].ID.String()+"/link", f.token, map[string]any{"category": "maintenance", "device_ids": []uuid.UUID{ids[12]}})
	summary = receivingOK[domain.RenewalCounts](t, f.app, "GET", root+"/summary", f.token, nil)
	if summary.Unknown != 0 || summary.Expiring != 5 || summary.Expired != 1 {
		t.Fatalf("contract correction did not reclassify only selected device: %+v", summary)
	}

}
