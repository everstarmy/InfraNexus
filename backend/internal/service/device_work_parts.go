package service

import (
	"context"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

func assetDeviceLabel(device *domain.AssetDevice) string {
	if device == nil {
		return ""
	}
	if device.SerialNumber != "" {
		return "SN: " + device.SerialNumber
	}
	return device.AssetCode
}

// A stock repair replaces a specific installation. Older API clients may
// omit the slot on the paired install. Never move the spare to a different
// slot silently, even when another port on the same card is free.
func repairSlot(parts []domain.WorkPartChange, failed domain.WorkPartChange, slot string) error {
	if failed.Repair == nil || failed.Repair.StockPartID == nil || slot == "" {
		return nil
	}
	for i, ch := range parts {
		if ch.Operation == "install" && ch.PartID == *failed.Repair.StockPartID {
			if ch.SlotKey != "" && ch.SlotKey != slot {
				return workOrderStateError("维修垫件必须安装到故障件原槽位")
			}
			parts[i].SlotKey = slot
		}
	}
	return nil
}

func checkWorkParts(
	ctx context.Context,
	r domain.ReceivingRepositories,
	device *domain.AssetDevice,
	parts []domain.WorkPartChange,
	destination bool,
) (map[uuid.UUID]domain.PartAllocation, error) {
	devLabel := assetDeviceLabel(device)
	if len(parts) == 0 {
		return nil, workOrderParamError(devLabel + " 尚未安排组件调整")
	}
	q := assetQ("device_id", device.ID)
	q.Filters = append(q.Filters, domain.AssetFilter{Field: "ended_recorded_at"})
	installed, err := r.PartAllocations.List(ctx, q)
	if err != nil {
		return nil, err
	}
	byPart := make(map[uuid.UUID]domain.PartAllocation, len(installed.Items))
	slots := make(map[string]bool, len(installed.Items))
	for _, alloc := range installed.Items {
		byPart[alloc.PartItemID] = alloc
		if alloc.SlotKey != nil {
			slots[*alloc.SlotKey] = true
		}
	}
	for _, change := range parts {
		if change.Operation != "remove" {
			continue
		}
		a, ok := byPart[change.PartID]
		if !ok || (needsReturnLocation(change) && !destination) {
			return nil, workOrderStateError(devLabel + " 拆除的组件须在本机且指定回库位置")
		}
		if a.SlotKey != nil {
			if err := repairSlot(parts, change, *a.SlotKey); err != nil {
				return nil, err
			}
			delete(slots, *a.SlotKey)
		}
	}
	for _, change := range parts {
		if change.Operation != "install" {
			continue
		}
		part, err := r.AssetParts.Get(ctx, change.PartID, false)
		if err != nil {
			return nil, err
		}
		p, err := assetOnly(ctx, r.PartPlacements, "part_item_id", part.ID)
		if err != nil {
			return nil, err
		}
		if p.Kind != "stored" || p.CustodyLocationID == nil {
			return nil, workOrderStateError(part.InternalCode + " 当前不在库")
		}
		if err := componentCompatible(ctx, r, device.DeviceModelRevisionID, part.PartModelRevisionID); err != nil {
			return nil, err
		}
		if change.SlotKey != "" {
			if slots[change.SlotKey] {
				return nil, workOrderStateError(devLabel + " 的槽位 " + change.SlotKey + " 已占用")
			}
			slots[change.SlotKey] = true
		}
	}
	return byPart, nil
}

func workAssetAudit(
	ctx context.Context,
	r domain.ReceivingRepositories,
	orderID, actorID uuid.UUID,
	device uuid.UUID,
	kind string,
	before, after any,
) (*domain.AssetAction, error) {
	b, err := assetJSON(before)
	if err != nil {
		return nil, err
	}
	a, err := assetJSON(after)
	if err != nil {
		return nil, err
	}
	action := &domain.AssetAction{
		Kind:        kind,
		ResourceID:  device,
		ActorUserID: actorID,
		RequestID:   requestmeta.RequestID(ctx),
		Before:      b,
		After:       a,
	}
	return action, r.AssetActions.Create(ctx, action)
}

func applyWorkParts(
	ctx context.Context,
	r domain.ReceivingRepositories,
	orderID, actorID uuid.UUID,
	deviceID uuid.UUID,
	parts []domain.WorkPartChange,
	location *domain.AssetLocation,
	dp *DeviceProjection,
	fieldAt, now time.Time,
) error {
	device, err := r.AssetDevices.Get(ctx, deviceID, true)
	if err != nil {
		return err
	}
	if dp != nil && (device.Version != dp.DeviceVersion || device.ConfigurationVersion != dp.ConfigurationVersion) {
		return workOrderStateError(assetDeviceLabel(device) + " 的状态或配置已变化，请重新保存计划")
	}
	byPart, err := checkWorkParts(ctx, r, device, parts, location != nil)
	if err != nil {
		return err
	}
	custody, err := assetLocation(ctx, r, location)
	if err != nil {
		return err
	}
	action, err := workAssetAudit(ctx, r, orderID, actorID, device.ID, "device_configuration_change",
		map[string]any{"configuration_version": device.ConfigurationVersion},
		map[string]any{"order_id": orderID, "configuration_version": device.ConfigurationVersion + 1, "parts": parts, "destination": location})
	if err != nil {
		return err
	}
	for _, operation := range []string{"remove", "install"} {
		for _, change := range parts {
			if change.Operation != operation {
				continue
			}
			if err := moveWorkPart(ctx, r, action, device.ID, change, byPart[change.PartID], custody, fieldAt, now); err != nil {
				return err
			}
			if change.Repair != nil {
				if err := recordRepair(ctx, r, action, orderID, device.ID, change, byPart[change.PartID], fieldAt, now); err != nil {
					return err
				}
			}
		}
	}
	var removed []uuid.UUID
	for _, change := range parts {
		if change.Operation == "remove" {
			removed = append(removed, byPart[change.PartID].ID)
		}
	}
	if err := reconcileWorkPorts(ctx, r, *device, action, removed, fieldAt); err != nil {
		return err
	}
	device.ConfigurationVersion++
	device.Version++
	if err := r.AssetDevices.Save(ctx, device); err != nil {
		return err
	}
	if dp != nil {
		dp.DeviceVersion = device.Version
		dp.ConfigurationVersion = device.ConfigurationVersion
	}
	return nil
}

func moveWorkPart(
	ctx context.Context,
	r domain.ReceivingRepositories,
	action *domain.AssetAction,
	device uuid.UUID,
	change domain.WorkPartChange,
	old domain.PartAllocation,
	custody *uuid.UUID,
	at, now time.Time,
) error {
	place, err := assetOnly(ctx, r.PartPlacements, "part_item_id", change.PartID)
	if err != nil {
		return err
	}
	movement := &domain.PartMovement{
		PartItemID:  change.PartID,
		ActionID:    action.ID,
		EventType:   change.Operation,
		EffectiveAt: &at,
		RecordedAt:  now,
	}
	if change.Operation == "remove" {
		if old.InstalledAt != nil && at.Before(*old.InstalledAt) {
			return workOrderStateError("拆除时间早于组件安装时间")
		}
		old.RemovedAt, old.EndedRecordedAt, old.EndActionID = &at, &now, &action.ID
		old.Version++
		if err := r.PartAllocations.Save(ctx, &old); err != nil {
			return err
		}
		place.Kind, place.AllocationID, place.CustodyLocationID = "stored", nil, custody
		if change.Repair != nil {
			place.Kind = change.Repair.Disposition
			if place.Kind == "vendor" {
				place.CustodyLocationID = nil
			}
			custody = place.CustodyLocationID
		}
		movement.FromDeviceID, movement.ToCustodyLocationID, movement.SlotKey = &device, custody, old.SlotKey
	} else {
		var slotPtr *string
		if change.SlotKey != "" {
			slot := change.SlotKey
			slotPtr = &slot
		}
		allocation := &domain.PartAllocation{
			PartItemID:    change.PartID,
			DeviceID:      device,
			SlotKey:       slotPtr,
			InstalledAt:   &at,
			RecordedAt:    now,
			StartActionID: action.ID,
		}
		if err := r.PartAllocations.Create(ctx, allocation); err != nil {
			return err
		}
		movement.ToDeviceID, movement.FromCustodyLocationID, movement.SlotKey = &device, place.CustodyLocationID, slotPtr
		place.Kind, place.AllocationID, place.CustodyLocationID = "installed", &allocation.ID, nil
	}
	place.LastActionID = action.ID
	place.Version++
	if err := r.PartPlacements.Save(ctx, place); err != nil {
		return err
	}
	return r.PartMovements.Create(ctx, movement)
}
