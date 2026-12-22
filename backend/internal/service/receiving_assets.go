package service

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type partDetail struct {
	domain.AssetPart
	Repairs         []domain.WarrantyRepair `json:"repairs,omitempty"`
	Placement       domain.PartPlacement    `json:"placement"`
	SourceDeviceID  *uuid.UUID              `json:"source_device_id"`
	CurrentDeviceID *uuid.UUID              `json:"current_device_id"`
	SlotKey         *string                 `json:"slot_key"`
	Location        *domain.AssetLocation   `json:"location"`
}

func partDetails(ctx context.Context, r domain.ReceivingRepositories, p domain.AssetPart) (partDetail, error) {
	out := partDetail{AssetPart: p}
	if p.SourceReceiptComponentID != nil {
		b, e := assetOnly(ctx, r.ReceiptBaselineItems, "part_item_id", p.ID)
		if e != nil {
			return out, e
		}
		base, e := r.ReceiptBaselines.Get(ctx, b.BaselineID, false)
		if e != nil {
			return out, e
		}
		out.SourceDeviceID = &base.DeviceID
	}
	place, e := assetOnly(ctx, r.PartPlacements, "part_item_id", p.ID)
	if e != nil {
		return out, e
	}
	out.Placement = *place
	if place.Kind == "installed" {
		a, e := r.PartAllocations.Get(ctx, *place.AllocationID, false)
		if e != nil {
			return out, e
		}
		out.CurrentDeviceID = &a.DeviceID
		out.SlotKey = a.SlotKey
		d, e := r.AssetDevices.Get(ctx, a.DeviceID, false)
		if e != nil {
			return out, e
		}
		if d.CurrentCustodyLocationID != nil {
			out.Location, e = assetLocationView(ctx, r, *d.CurrentCustodyLocationID)
		}
		return out, e
	}
	if place.CustodyLocationID != nil {
		out.Location, e = assetLocationView(ctx, r, *place.CustodyLocationID)
	}
	return out, e
}

type deviceLedgerRow struct {
	Equipment          *equipmentInventory        `json:"equipment,omitempty"`
	ObservationSummary *domain.ObservationSummary `json:"observation_summary,omitempty"`
	Contracts          []domain.DeviceContract    `json:"contracts,omitempty"`
	Renewal            *domain.RenewalProgress    `json:"renewal,omitempty"`
	domain.AssetDevice
	domain.DeviceLedgerInfo
	PurchasePriceCents *int64 `json:"purchase_price_cents,omitempty"`
}

type currentConfigurationItem struct {
	domain.PartAllocation
	Part domain.AssetPart `json:"part"`
}
type configurationDifference struct {
	PartItemID      uuid.UUID `json:"part_item_id"`
	Change          string    `json:"change"`
	OriginalSlotKey *string   `json:"original_slot_key"`
	CurrentSlotKey  *string   `json:"current_slot_key"`
}

func (s *receivingService) asset(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	op := strings.TrimPrefix(c.Operation, "asset.")
	if strings.HasPrefix(op, "cabling.") {
		return cabling(ctx, r.Cabling, c)
	}
	if strings.HasPrefix(op, "ports.") {
		return portLedger(ctx, r, c)
	}
	if op == "renewals.get" {
		return r.Procurement.RenewalCounts(ctx)
	}
	if op == "renewals.list" {
		bucket := c.Query["renewal_bucket"]
		if !validRenewalBucket(bucket) {
			return nil, assetErr("VALIDATION_FAILED", "无效的续保筛选")
		}
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		return r.Procurement.RenewalGroups(ctx, bucket, q)
	}
	if op == "device-contracts.list" {
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		if category := c.Query["category"]; category != "" {
			if category != "maintenance" && category != "purchase" {
				return nil, assetErr("VALIDATION_FAILED", "无效的合同类型")
			}
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "category", Value: category})
		}
		return r.Procurement.ContractChoices(ctx, q)
	}
	if op == "device-contracts.link" {
		in, e := assetDecode[struct {
			Category  string      `json:"category"`
			DeviceIDs []uuid.UUID `json:"device_ids"`
		}](c.Body)
		if e != nil {
			return nil, e
		}
		if (in.Category != "purchase" && in.Category != "maintenance") || len(in.DeviceIDs) == 0 || len(in.DeviceIDs) > 64 || slices.Contains(in.DeviceIDs, uuid.Nil) {
			return nil, assetErr("VALIDATION_FAILED", "请选择合同和 1 至 64 台设备")
		}
		slices.SortFunc(in.DeviceIDs, func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) })
		return r.Procurement.LinkContract(ctx, in.Category, c.ID, slices.Compact(in.DeviceIDs))
	}
	if op == "repairs.list" || op == "replenishments.list" {
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		if op == "replenishments.list" {
			return r.RepairReader.List(ctx, nil, q)
		}
		return r.RepairReader.List(ctx, &c.ID, q)
	}
	if strings.HasPrefix(op, "repair-report.") {
		return repairReport(ctx, r, c)
	}
	if op == "replenishments.follow" {
		return followWarrantyRepair(ctx, r, c)
	}
	if step, ok := strings.CutPrefix(op, "handling."); ok {
		return handleFailedPart(ctx, r, c, step)
	}
	if op == "repairs.receive" {
		return receiveWarrantyPart(ctx, r, c)
	}
	if op == "attachments.content" {
		a, e := r.AssetAttachments.Get(ctx, c.ID, false)
		if e != nil {
			return nil, e
		}
		if !c.CanReadReceipt && !(c.CanReadDevice && a.BaselineID != nil) {
			return nil, assetErr("PERMISSION_DENIED", "没有权限查看该验收图片")
		}
		content, e := r.AssetAttachments.Content(ctx, a.ID)
		if e != nil {
			return nil, e
		}
		return domain.ReceivingFile{Content: content, MIME: a.DetectedMIME}, nil
	}
	if op == "devices.filter-options" {
		return deviceFilterOptions(ctx, r.DeviceLedger, c)
	}
	if op == "devices.list" {
		if category := c.Query["category"]; category != "" && !slices.Contains(deviceCategories, category) {
			return nil, assetErr("VALIDATION_FAILED", "设备类型筛选无效")
		}
		q, e := deviceLedgerQuery(c)
		if e != nil {
			return nil, e
		}
		page, err := r.AssetDevices.List(ctx, q)
		if err != nil {
			return nil, err
		}
		ids := make([]uuid.UUID, len(page.Items))
		for i, d := range page.Items {
			ids[i] = d.ID
		}
		info, err := r.DeviceLedger.Info(ctx, ids)
		if err != nil {
			return nil, err
		}
		var contracts map[uuid.UUID][]domain.DeviceContract
		if c.Query["renewal_bucket"] == "unknown" {
			contracts, err = r.Procurement.ContractsForDevices(ctx, ids)
			if err != nil {
				return nil, err
			}
		}
		var progress map[uuid.UUID]*domain.RenewalProgress
		if c.Query["renewal_bucket"] != "" {
			progress, err = r.Procurement.RenewalProgress(ctx, ids, c.RenewalViewer)
			if err != nil {
				return nil, err
			}
		}
		var observations map[uuid.UUID]domain.EquipmentObservation
		var handlings map[uuid.UUID][]domain.EquipmentAlertHandling
		if c.Query["category"] != "" && len(ids) > 0 {
			observations, err = r.DeviceLedger.Observations(ctx, ids)
			if err != nil {
				return nil, err
			}
			handlings, err = r.DeviceLedger.ListAlertHandlingsByDevices(ctx, ids)
			if err != nil {
				return nil, err
			}
		}
		out := domain.AssetRows[deviceLedgerRow]{Items: make([]deviceLedgerRow, 0, len(ids)), Total: page.Total, Page: page.Page, PageSize: page.PageSize}
		for _, d := range page.Items {
			row := deviceLedgerRow{Contracts: contracts[d.ID], Renewal: progress[d.ID], AssetDevice: d, DeviceLedgerInfo: info[d.ID]}
			if c.Query["category"] != "" {
				row.Equipment = equipmentConfiguration(info[d.ID])
				var obsPtr *domain.EquipmentObservation
				if obs, ok := observations[d.ID]; ok {
					obsCopy := obs
					obsPtr = &obsCopy
				}
				row.ObservationSummary = buildObservationSummary(obsPtr, handlings[d.ID])
			}
			if c.CanReadCost {
				row.PurchasePriceCents = d.AcquisitionCents
			}
			out.Items = append(out.Items, row)
		}
		return out, nil
	}
	if op == "components.list" {
		q, e := assetFilterQuery(c, "source_receipt_id", "part_model_id", "source_device_id", "current_device_id", "warehouse_id", "placement_kind", "serial_status")
		if e != nil {
			return nil, e
		}
		p, e := r.AssetParts.List(ctx, q)
		if e != nil {
			return nil, e
		}
		out := domain.AssetRows[partDetail]{Items: []partDetail{}, Total: p.Total, Page: p.Page, PageSize: p.PageSize}
		for _, v := range p.Items {
			detail, e := partDetails(ctx, r, v)
			if e != nil {
				return nil, e
			}
			out.Items = append(out.Items, detail)
		}
		return out, nil
	}
	if strings.HasPrefix(op, "components.") {
		p, e := r.AssetParts.Get(ctx, c.ID, !assetReadOperation(c.Operation))
		if e != nil {
			return nil, e
		}
		switch op {
		case "components.get":
			detail, err := partDetails(ctx, r, *p)
			if err != nil {
				return nil, err
			}
			detail.Repairs, err = assetAll(ctx, r.Repairs, "related_part_id", p.ID)
			return detail, err
		case "components.history":
			return assetHistory(ctx, r, c)
		case "components.serial":
			in, e := assetDecode[struct {
				ExpectedVersion int64  `json:"expected_version"`
				SerialNumber    string `json:"serial_number"`
				Reason          string `json:"reason"`
			}](c.Body)
			if e != nil {
				return nil, e
			}
			if e = assetVersion(p.Version, in.ExpectedVersion); e != nil {
				return nil, e
			}
			if e = assetText(in.Reason, 1024, true); e != nil {
				return nil, e
			}
			sn, norm, e := assetSN(&in.SerialNumber)
			if e != nil {
				return nil, e
			}
			if p.NormalizedSN != nil {
				if *p.NormalizedSN == *norm {
					return partDetails(ctx, r, *p)
				}
				return nil, assetErr("SERIAL_CORRECTION_REQUIRED", "已有序列号需通过更正流程处理")
			}
			beforeJSON, e := assetJSON(p)
			if e != nil {
				return nil, e
			}
			afterJSON, e := assetJSON(struct {
				SerialNumber string `json:"serial_number"`
			}{*sn})
			if e != nil {
				return nil, e
			}
			action := domain.AssetAction{Kind: "part_serial_fill", ResourceID: p.ID, ActorUserID: c.ActorID, RequestID: requestmeta.RequestID(ctx), Before: beforeJSON, After: afterJSON}
			if e = r.AssetActions.Create(ctx, &action); e != nil {
				return nil, e
			}
			event := domain.PartIdentityEvent{PartItemID: p.ID, ActionID: action.ID, OldSerialNumber: p.SerialNumber, NewSerialNumber: *sn, Reason: in.Reason, ActorUserID: c.ActorID, RecordedAt: time.Now().UTC()}
			if e = r.PartIdentityEvents.Create(ctx, &event); e != nil {
				return nil, e
			}
			p.SerialNumber = sn
			p.NormalizedSN = norm
			p.Version++
			if e = r.AssetParts.Save(ctx, p); e != nil {
				return nil, e
			}
			detail, e := partDetails(ctx, r, *p)
			return struct {
				partDetail
				IdentityEventID uuid.UUID `json:"identity_event_id"`
			}{detail, event.ID}, e
		}
	}
	d, e := r.AssetDevices.Get(ctx, c.ID, op == "devices.ports.backfill")
	if e != nil {
		return nil, e
	}
	switch op {
	case "devices.ports.get":
		return r.Ports.Active(ctx, d.ID)
	case "devices.ports.preview", "devices.ports.backfill":
		return devicePortCommand(ctx, r, *d, c)
	}
	if op == "devices.san" {
		return saveSAN(ctx, r, c)
	}
	if op == "devices.observe" {
		return storeEquipmentObservation(ctx, r, c)
	}
	if op == "devices.alerts.handle" {
		return handleEquipmentAlert(ctx, r, c)
	}
	if raw := c.Query["expected_configuration_version"]; raw != "" {
		v, e := strconv.ParseInt(raw, 10, 64)
		if e != nil {
			return nil, assetErr("VALIDATION_FAILED", "配置版本无效")
		}
		if e = assetVersion(d.ConfigurationVersion, v); e != nil {
			return nil, e
		}
	}
	base, e := assetOnly(ctx, r.ReceiptBaselines, "device_id", d.ID)
	if e != nil {
		return nil, e
	}
	switch op {
	case "devices.get":
		info, err := r.DeviceLedger.Info(ctx, []uuid.UUID{d.ID})
		if err != nil {
			return nil, err
		}
		contracts, err := r.Procurement.DeviceContracts(ctx, d.ID)
		if err != nil {
			return nil, err
		}
		observation, err := r.DeviceLedger.Observation(ctx, d.ID)
		if err != nil {
			return nil, err
		}
		handlings, err := r.DeviceLedger.ListAlertHandlings(ctx, d.ID)
		if err != nil {
			return nil, err
		}
		enrichedObs, alertHistory := enrichObservation(observation, handlings)
		attempts, err := r.DeviceLedger.AutomaticAttempts(ctx, d.ID)
		if err != nil {
			return nil, err
		}
		var panel []domain.PanelSample
		var ledger *domain.SANLedger
		if info[d.ID].Category == "fc_switch" {
			panel, err = r.DeviceLedger.PanelSamples(ctx, d.ID)
			if err != nil {
				return nil, err
			}
			ledger, err = r.DeviceLedger.SAN(ctx, d.ID)
			if err != nil {
				return nil, err
			}
		}
		var loc *domain.AssetLocation
		if d.CurrentCustodyLocationID != nil {
			loc, e = assetLocationView(ctx, r, *d.CurrentCustodyLocationID)
		}
		return struct {
			domain.AssetDevice
			domain.DeviceLedgerInfo
			Attempts     []domain.AutomaticAttempt       `json:"automatic_attempts,omitempty"`
			Panel        []domain.PanelSample            `json:"panel_samples,omitempty"`
			SAN          *domain.SANLedger               `json:"san,omitempty"`
			Observation  *domain.EquipmentObservation    `json:"observation,omitempty"`
			AlertHistory []domain.EquipmentAlertHandling `json:"alert_history,omitempty"`
			Equipment    *equipmentInventory             `json:"equipment,omitempty"`
			Monitoring   *equipmentMonitoring            `json:"monitoring,omitempty"`
			Contracts    []domain.DeviceContract         `json:"contracts"`
			Location     *domain.AssetLocation           `json:"location"`
			BaselineID   uuid.UUID                       `json:"baseline_id"`
		}{*d, info[d.ID], attempts, panel, ledger, enrichedObs, alertHistory, equipmentConfiguration(info[d.ID]), monitoringWithObservation(info[d.ID].Category, enrichedObs), contracts, loc, base.ID}, e
	case "devices.history":
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		q.Filters = []domain.AssetFilter{{Field: "device_history", Value: d.ID}}
		return r.AssetActions.List(ctx, q)
	case "devices.original.get":
		hardware, err := r.DeviceLedger.OriginalHardware(ctx, base.ID)
		if err != nil {
			return nil, err
		}
		parts, e := r.ReceiptBaselineItems.List(ctx, assetQ("baseline_id", base.ID))
		if e != nil {
			return nil, e
		}
		photos, e := r.AssetAttachments.List(ctx, assetQ("baseline_id", base.ID))
		return struct {
			domain.ReceiptBaseline
			Hardware       []domain.HardwareGroup   `json:"hardware"`
			ComponentCount int64                    `json:"component_count"`
			Photos         []domain.AssetAttachment `json:"photos"`
		}{*base, hardware, parts.Total, photos.Items}, e
	case "devices.original.items.list":
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		q.Filters = []domain.AssetFilter{{Field: "baseline_id", Value: base.ID}}
		p, e := r.ReceiptBaselineItems.List(ctx, q)
		if e != nil {
			return nil, e
		}
		type row struct {
			domain.ReceiptBaselineItem
			CurrentIdentity *domain.AssetPart `json:"current_identity,omitempty"`
		}
		out := domain.AssetRows[row]{Items: []row{}, Total: p.Total, Page: p.Page, PageSize: p.PageSize}
		for _, v := range p.Items {
			x := row{ReceiptBaselineItem: v}
			if c.Query["include_current_identity"] == "true" {
				x.CurrentIdentity, e = r.AssetParts.Get(ctx, v.PartItemID, false)
				if e != nil {
					return nil, e
				}
			}
			out.Items = append(out.Items, x)
		}
		return out, nil
	case "devices.current.get", "devices.current.items.list":
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		q.Filters = []domain.AssetFilter{{Field: "device_id", Value: d.ID}, {Field: "ended_recorded_at", Value: nil}}
		if op == "devices.current.get" {
			q.PageSize = 0
		}
		p, e := r.PartAllocations.List(ctx, q)
		if e != nil {
			return nil, e
		}
		if op == "devices.current.get" {
			unknown := 0
			confirmed := base.AcceptedAt
			for _, v := range p.Items {
				if v.SlotKey == nil {
					unknown++
				}
				if v.RecordedAt.After(confirmed) {
					confirmed = v.RecordedAt
				}
			}
			return struct {
				ConfigurationVersion int64     `json:"configuration_version"`
				ComponentCount       int64     `json:"component_count"`
				UnknownSlotCount     int       `json:"unknown_slot_count"`
				ConfirmedAt          time.Time `json:"confirmed_at"`
			}{d.ConfigurationVersion, p.Total, unknown, confirmed}, nil
		}
		out := domain.AssetRows[currentConfigurationItem]{Items: []currentConfigurationItem{}, Total: p.Total, Page: p.Page, PageSize: p.PageSize}
		if len(p.Items) == 0 {
			return out, nil
		}
		ids := make([]uuid.UUID, len(p.Items))
		for i, v := range p.Items {
			ids[i] = v.PartItemID
		}
		parts, err := r.AssetParts.List(ctx, assetQ("part_ids", ids))
		if err != nil {
			return nil, err
		}
		byID := make(map[uuid.UUID]domain.AssetPart, len(parts.Items))
		for _, part := range parts.Items {
			byID[part.ID] = part
		}
		for _, v := range p.Items {
			part, ok := byID[v.PartItemID]
			if !ok {
				return nil, assetErr("NOT_FOUND", "装机组件不存在")
			}
			out.Items = append(out.Items, currentConfigurationItem{PartAllocation: v, Part: part})
		}
		return out, nil
	case "devices.diff":
		original, e := assetAll(ctx, r.ReceiptBaselineItems, "baseline_id", base.ID)
		if e != nil {
			return nil, e
		}
		q := assetQ("device_id", d.ID)
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "ended_recorded_at", Value: nil})
		current, e := r.PartAllocations.List(ctx, q)
		if e != nil {
			return nil, e
		}
		byID := map[uuid.UUID]domain.PartAllocation{}
		for _, v := range current.Items {
			byID[v.PartItemID] = v
		}
		diff := []configurationDifference{}
		for _, v := range original {
			if v.OriginalPlacement != "installed" {
				continue
			}
			x := configurationDifference{PartItemID: v.PartItemID, OriginalSlotKey: v.OriginalSlotKey, Change: "removed"}
			if a, ok := byID[v.PartItemID]; ok {
				x.CurrentSlotKey = a.SlotKey
				x.Change = "unchanged"
				if !sameAssetSlot(x.OriginalSlotKey, a.SlotKey) {
					x.Change = "moved"
				}
				delete(byID, v.PartItemID)
			}
			diff = append(diff, x)
		}
		for _, v := range current.Items {
			if _, ok := byID[v.PartItemID]; ok {
				diff = append(diff, configurationDifference{PartItemID: v.PartItemID, CurrentSlotKey: v.SlotKey, Change: "added"})
			}
		}
		filtered := []configurationDifference{}
		for _, x := range diff {
			if c.Query["filter"] == "" || c.Query["filter"] == x.Change {
				filtered = append(filtered, x)
			}
		}
		page, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		start := min(len(filtered), (page.Page-1)*page.PageSize)
		end := min(len(filtered), start+page.PageSize)
		return struct {
			domain.AssetRows[configurationDifference]
			BaselineID           uuid.UUID `json:"baseline_id"`
			ConfigurationVersion int64     `json:"configuration_version"`
		}{domain.AssetRows[configurationDifference]{Items: filtered[start:end], Total: int64(len(filtered)), Page: page.Page, PageSize: page.PageSize}, base.ID, d.ConfigurationVersion}, nil
	}
	return nil, assetErr("RESOURCE_NOT_FOUND", "未知资产操作")
}
func sameAssetSlot(a, b *string) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}
