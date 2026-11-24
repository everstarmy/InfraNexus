package service

import (
	"context"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

func checkWorkParts(ctx context.Context, r domain.ReceivingRepositories, device *domain.AssetDevice, item domain.MountPlanItem, destination bool) (map[uuid.UUID]domain.PartAllocation, error) {
	if len(item.Parts) == 0 {
		return nil, mountStateError(item.AssetCode + " 尚未安排组件调整")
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
	for _, change := range item.Parts {
		if change.Operation != "remove" {
			continue
		}
		a, installed := byPart[change.PartID]
		if !installed || !destination {
			return nil, mountStateError(item.AssetCode + " 拆除的组件须在本机且指定回库位置")
		}
		if a.SlotKey != nil {
			delete(slots, *a.SlotKey)
		}
	}
	for _, change := range item.Parts {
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
			return nil, mountStateError(part.InternalCode + " 当前不在库")
		}
		if err := componentCompatible(ctx, r, device.DeviceModelRevisionID, part.PartModelRevisionID); err != nil {
			return nil, err
		}
		if change.SlotKey != nil {
			if slots[*change.SlotKey] {
				return nil, mountStateError(item.AssetCode + " 的槽位 " + *change.SlotKey + " 已占用")
			}
			slots[*change.SlotKey] = true
		}
	}
	return byPart, nil
}

func workAssetAudit(ctx context.Context, r domain.ReceivingRepositories, event *domain.MountEvent, device uuid.UUID, kind string, before, after any) (*domain.AssetAction, error) {
	b, err := assetJSON(before)
	if err != nil {
		return nil, err
	}
	a, err := assetJSON(after)
	if err != nil {
		return nil, err
	}
	action := &domain.AssetAction{Kind: kind, ResourceID: device, ActorUserID: *event.ActorID,
		RequestID: requestmeta.RequestID(ctx), Before: b, After: a}
	return action, r.AssetActions.Create(ctx, action)
}

func applyWorkParts(ctx context.Context, r domain.ReceivingRepositories, event *domain.MountEvent, item domain.MountPlanItem, location *domain.AssetLocation, at time.Time) error {
	device, err := r.AssetDevices.Get(ctx, item.DeviceID, true)
	if err != nil {
		return err
	}
	if device.Version != item.DeviceVersion || device.ConfigurationVersion != item.ConfigurationVersion {
		return mountStateError(item.AssetCode + " 的状态或配置已变化，请重新保存计划")
	}
	byPart, err := checkWorkParts(ctx, r, device, item, location != nil)
	if err != nil {
		return err
	}
	custody, err := assetLocation(ctx, r, location)
	if err != nil {
		return err
	}
	action, err := workAssetAudit(ctx, r, event, device.ID, "device_configuration_change",
		map[string]any{"configuration_version": device.ConfigurationVersion},
		map[string]any{"order_id": event.OrderID, "configuration_version": device.ConfigurationVersion + 1, "parts": item.Parts, "destination": location})
	if err != nil {
		return err
	}
	// Empty the planned slots before installing replacements in the same transaction.
	for _, operation := range []string{"remove", "install"} {
		for _, change := range item.Parts {
			if change.Operation != operation {
				continue
			}
			if err := moveWorkPart(ctx, r, action, device.ID, change, byPart[change.PartID], custody, at, event.RecordedAt); err != nil {
				return err
			}
		}
	}
	device.ConfigurationVersion++
	device.Version++
	return r.AssetDevices.Save(ctx, device)
}

func moveWorkPart(ctx context.Context, r domain.ReceivingRepositories, action *domain.AssetAction, device uuid.UUID, change domain.WorkPartChange, old domain.PartAllocation, custody *uuid.UUID, at, now time.Time) error {
	place, err := assetOnly(ctx, r.PartPlacements, "part_item_id", change.PartID)
	if err != nil {
		return err
	}
	movement := &domain.PartMovement{PartItemID: change.PartID, ActionID: action.ID,
		EventType: change.Operation, EffectiveAt: &at, RecordedAt: now}
	if change.Operation == "remove" {
		if old.InstalledAt != nil && at.Before(*old.InstalledAt) {
			return mountStateError("拆除时间早于组件安装时间")
		}
		old.RemovedAt, old.EndedRecordedAt, old.EndActionID = &at, &now, &action.ID
		old.Version++
		if err := r.PartAllocations.Save(ctx, &old); err != nil {
			return err
		}
		place.Kind, place.AllocationID, place.CustodyLocationID = "stored", nil, custody
		movement.FromDeviceID, movement.ToCustodyLocationID, movement.SlotKey = &device, custody, old.SlotKey
	} else {
		allocation := &domain.PartAllocation{PartItemID: change.PartID, DeviceID: device, SlotKey: change.SlotKey,
			InstalledAt: &at, RecordedAt: now, StartActionID: action.ID}
		if err := r.PartAllocations.Create(ctx, allocation); err != nil {
			return err
		}
		movement.ToDeviceID, movement.FromCustodyLocationID, movement.SlotKey = &device, place.CustodyLocationID, change.SlotKey
		place.Kind, place.AllocationID, place.CustodyLocationID = "installed", &allocation.ID, nil
	}
	place.LastActionID = action.ID
	place.Version++
	if err := r.PartPlacements.Save(ctx, place); err != nil {
		return err
	}
	return r.PartMovements.Create(ctx, movement)
}
