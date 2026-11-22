package bootstrap

import (
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestQuickSharedProgressAcrossOperators(t *testing.T) {
	f := newReceivingFixture(t, 600, 600)
	job := "/receiving-jobs/" + f.order.ID.String()
	route := "/api/v1/receiving-jobs/:id"
	clerkRole := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles", map[string]any{"code": "quick-receiving-clerk", "name": "Quick receiving clerk"})
	permissions := permissionIDs(t, f.container,
		domain.APIPermissionCode("GET", route+"/progress"),
		domain.APIPermissionCode("GET", route+"/items"),
		domain.APIPermissionCode("POST", route+"/scans"),
		domain.APIPermissionCode("POST", route+"/scans/batch"),
		domain.APIPermissionCode("POST", route+"/items/:itemID/photos"),
		domain.APIPermissionCode("POST", route+"/submit-batch"),
	)
	expectCode(t, assignRolePermissions(t, f.app, f.token, clerkRole.ID, permissions), 200, response.CodeSuccess)
	clerk := createLocalUser(t, f.app, f.token, "shared-receiving", map[string]any{"nickname": "试收登记员", "role_ids": []uuid.UUID{clerkRole.ID}})
	tokens := []string{f.token, tokenFor(t, f.app, clerk.Username, "Str0ng!pass")}
	progress := func(token string) domain.QuickProgress {
		t.Helper()
		return receivingOK[domain.QuickProgress](t, f.app, "GET", job+"/progress", token, nil)
	}
	if initial := progress(tokens[1]); initial.State != "open" || initial.OrderVersion != f.order.Version || initial.Totals != (domain.QuickProgressCounts{PlannedQuantity: 1200}) || len(initial.Lines) != 2 || initial.Operators == nil || len(initial.Operators) != 0 {
		t.Fatalf("unexpected initial progress: %+v", initial)
	}
	parallel := func(endpoint string, keys []string, body any) []apiResult {
		t.Helper()
		var wg sync.WaitGroup
		start := make(chan struct{})
		replies := make([]apiResult, len(tokens))
		for i, token := range tokens {
			wg.Go(func() {
				<-start
				replies[i] = receivingRequest(t, f.app, "POST", job+endpoint, token, keys[i], body)
			})
		}
		close(start)
		wg.Wait()
		return replies
	}
	location := map[string]any{"warehouse_id": f.warehouse.ID}
	scanBody := map[string]any{"line_id": f.line.ID, "location": location, "serial_number": "SHARED-0001"}
	keys := []string{uuid.NewString(), uuid.NewString()}
	type scanResult struct {
		domain.QuickItem
		AlreadyRegistered bool `json:"already_registered"`
	}
	var scans []scanResult
	for i, result := range parallel("/scans", keys, scanBody) {
		expectCode(t, result, 200, response.CodeSuccess)
		scan := decode[scanResult](t, result.Data)
		replay := receivingRequest(t, f.app, "POST", job+"/scans", tokens[i], keys[i], scanBody)
		expectCode(t, replay, 200, response.CodeSuccess)
		if again := decode[scanResult](t, replay.Data); again.ID != scan.ID || again.AlreadyRegistered != scan.AlreadyRegistered {
			t.Fatalf("scan replay changed its result: initial=%+v replay=%+v", scan, again)
		}
		scans = append(scans, scan)
	}
	if scans[0].ID != scans[1].ID || scans[0].OperatorID != scans[1].OperatorID || scans[0].AlreadyRegistered == scans[1].AlreadyRegistered || scans[0].AlreadyRegistered != (scans[0].OperatorID == clerk.ID) {
		t.Fatalf("duplicate scan created a second registration or changed attribution: %+v", scans)
	}

	// Each operator registers disjoint ranges, with the first SN also present in the first range.
	for lineIndex, line := range f.lines {
		for start := 0; start < 600; start += 100 {
			serials := make([]string, 100)
			for i := range serials {
				serials[i] = fmt.Sprintf("SHARED-%04d", 1+lineIndex*600+start+i)
			}
			batch := map[string]any{"line_id": line.ID, "location": location, "serial_numbers": serials}
			if count := receivingOK[int](t, f.app, "POST", job+"/scans/batch", tokens[lineIndex], batch); count != 100 {
				t.Fatalf("range registration returned %d", count)
			}
		}
	}
	if p := progress(tokens[1]); p.Totals != (domain.QuickProgressCounts{PlannedQuantity: 1200, RegisteredCount: 1200, MissingPhotoCount: 1200}) || len(p.Operators) != 2 || !slices.Contains(p.Operators, domain.QuickOperator{ID: clerk.ID, Name: clerk.Nickname}) {
		t.Fatalf("range or participants were counted incorrectly: %+v", p)
	}

	// The operator who saw the duplicate can add evidence to the existing row.
	other := f
	if scans[1].AlreadyRegistered {
		other.token = tokens[1]
	}
	item := other.photoQuick(t, job, scans[0].QuickItem)
	if item.OperatorID != scans[0].OperatorID || item.Version <= scans[0].Version {
		t.Fatalf("cross-operator photo changed the registrar or failed to update the record: %+v", item)
	}
	lookup := func(line domain.ArrivalLine, serial string) domain.QuickItem {
		t.Helper()
		query := "?line_id=" + line.ID.String() + "&serial_number=" + serial
		rows := receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", job+"/items"+query, tokens[1], nil)
		if rows.Total != 1 || len(rows.Items) != 1 {
			t.Fatalf("expected existing device %s: %+v", serial, rows)
		}
		return rows.Items[0]
	}
	ready := f.photoQuick(t, job, lookup(f.lines[1], "SHARED-0601"))
	review := lookup(f.lines[1], "SHARED-0602")
	receivingOK[quickTransferResponse](t, f.app, "POST", job+"/items/"+review.ID.String()+"/transfer", f.token, map[string]any{"expected_version": review.Version, "reason": "外观待核验"})
	query := "?state=ready&line_id=" + f.lines[1].ID.String() + "&operator_id=" + clerk.ID.String()
	rows := receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", job+"/items"+query, tokens[1], nil)
	if rows.Total != 1 || len(rows.Items) != 1 || rows.Items[0].ID != ready.ID {
		t.Fatalf("combined line, operator and state filter returned %+v", rows)
	}
	if rows := receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", job+"/items?operator_id="+clerk.ID.String(), f.token, nil); rows.Total != 600 && rows.Total != 601 {
		t.Fatalf("wrong registrar attribution after concurrent scan: %d", rows.Total)
	}

	// Two independent submit keys for the same row must never create two assets.
	accepted, alreadyAccepted := 0, 0
	for _, result := range parallel("/submit-batch", []string{uuid.NewString(), uuid.NewString()}, selectQuick(item)) {
		expectCode(t, result, 200, response.CodeSuccess)
		batch := decode[quickBatchResponse](t, result.Data)
		if batch.Receipt != nil {
			accepted += batch.Receipt.AcceptedDeviceCount
		}
		if len(batch.Issues) == 1 && batch.Issues[0].ItemID == item.ID && batch.Issues[0].Reason == "RECEIPT_ALREADY_COMPLETED" {
			alreadyAccepted++
		}
	}
	if accepted != 1 || alreadyAccepted != 1 {
		t.Fatalf("concurrent intake created %d assets with %d duplicate reports", accepted, alreadyAccepted)
	}
	ordinary, _ := f.draft(t, "SHARED-ORDINARY")
	receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+ordinary.ID.String()+"/complete", f.token, map[string]any{"expected_version": ordinary.Version})
	for _, token := range tokens {
		p := progress(token)
		want := domain.QuickProgressCounts{PlannedQuantity: 1200, RegisteredCount: 1200, MissingPhotoCount: 1197, ReadyCount: 1, ReviewCount: 1, AcceptedQuantity: 2}
		lineOne := domain.QuickProgressCounts{PlannedQuantity: 600, RegisteredCount: 600, MissingPhotoCount: 599, AcceptedQuantity: 2}
		lineTwo := domain.QuickProgressCounts{PlannedQuantity: 600, RegisteredCount: 600, MissingPhotoCount: 598, ReadyCount: 1, ReviewCount: 1}
		if p.Totals != want || len(p.Lines) != 2 || p.Lines[0].LineID != f.line.ID || p.Lines[0].QuickProgressCounts != lineOne || p.Lines[1].LineID != f.lines[1].ID || p.Lines[1].QuickProgressCounts != lineTwo || p.OrderVersion <= f.order.Version {
			t.Fatalf("wrong shared snapshot after intake: %+v", p)
		}
	}

	otherOrder := receivingOK[domain.ArrivalOrder](t, f.app, "POST", "/arrival-orders", f.token, map[string]any{"name": "Empty test order", "supplier_id": f.order.SupplierID})
	if p := receivingOK[domain.QuickProgress](t, f.app, "GET", "/receiving-jobs/"+otherOrder.ID.String()+"/progress", tokens[1], nil); p.Totals.RegisteredCount != 0 || p.Lines == nil || len(p.Lines) != 0 || p.Operators == nil || len(p.Operators) != 0 {
		t.Fatalf("progress for another order leaked counts or names: %+v", p)
	}
	expectCode(t, receivingRequest(t, f.app, "GET", job+"/items?operator_id=bad-id", tokens[1], "", nil), 400, response.CodeParamInvalid)
	expectCode(t, receivingRequest(t, f.app, "GET", "/receiving-jobs/"+uuid.NewString()+"/progress", tokens[1], "", nil), 404, response.CodeManagedNotFound)
	createLocalUser(t, f.app, f.token, "no-quick-permission", nil)
	nonReceiver := tokenFor(t, f.app, "no-quick-permission", "Str0ng!pass")
	expectCode(t, receivingRequest(t, f.app, "GET", job+"/progress", nonReceiver, "", nil), 403, response.CodePermissionDenied)
}
