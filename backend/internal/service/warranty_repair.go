package service

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func needsReturnLocation(ch domain.WorkPartChange) bool {
	return ch.Operation == "remove" && (ch.Repair == nil || ch.Repair.Disposition == "quarantined")
}

func validateRepairParts(parts []domain.WorkPartChange) error {
	for _, ch := range parts {
		plan := ch.Repair
		if plan == nil {
			continue
		}
		if ch.Operation != "remove" || strings.TrimSpace(plan.Vendor) == "" || utf8.RuneCountInString(plan.Vendor) > 128 || strings.TrimSpace(plan.Fault) == "" || utf8.RuneCountInString(plan.Fault) > 1024 || (plan.Disposition != "vendor" && plan.Disposition != "quarantined") {
			return workOrderParamError("维修须指定故障件、故障现象、维保厂商与故障件去向")
		}
		switch plan.Source {
		case "vendor":
			if len(parts) != 1 || plan.StockPartID != nil {
				return workOrderParamError("厂商直供换件只需选择故障件及厂商新件 SN")
			}
			if _, _, err := assetSN(&plan.Serial); err != nil {
				return err
			}
		case "stock":
			if len(parts) != 2 || plan.StockPartID == nil || plan.Serial != "" {
				return workOrderParamError("库房垫件须选择一个库存备件")
			}
			paired := false
			for _, p := range parts {
				if p.Operation == "install" && p.PartID == *plan.StockPartID {
					paired = true
				}
			}
			if !paired {
				return workOrderParamError("垫件与计划安装件不一致")
			}
		default:
			return workOrderParamError("无效的维修供件方式")
		}
	}
	return nil
}

// Vendor parts have their own provenance and never enter the purchasing baseline.
func createVendorPart(ctx context.Context, r domain.ReceivingRepositories, reference *domain.AssetPart, orderID uuid.UUID, serial string) (*domain.AssetPart, error) {
	sn, norm, err := assetSN(&serial)
	if err != nil {
		return nil, err
	}
	obj := domain.AssetObject{ObjectType: "component"}
	if err = r.AssetObjects.Create(ctx, &obj); err != nil {
		return nil, err
	}
	part := &domain.AssetPart{InternalCode: assetNumber("PART"), PartModelRevisionID: reference.PartModelRevisionID, ManufacturerID: reference.ManufacturerID, SerialNumber: sn, NormalizedSN: norm, RepairOrderID: &orderID, QualityState: "usable"}
	part.ID = obj.ID
	return part, r.AssetParts.Create(ctx, part)
}

func recordRepair(ctx context.Context, r domain.ReceivingRepositories, action *domain.AssetAction, orderID, device uuid.UUID, ch domain.WorkPartChange, old domain.PartAllocation, at, now time.Time) error {
	plan := ch.Repair
	failed, err := r.AssetParts.Get(ctx, ch.PartID, true)
	if err != nil {
		return err
	}
	failed.QualityState = "defective"
	failed.Version++
	if err = r.AssetParts.Save(ctx, failed); err != nil {
		return err
	}
	repair := domain.WarrantyRepair{OrderID: orderID, DeviceID: device, FailedID: ch.PartID, Supply: plan.Source, Disposition: plan.Disposition, Vendor: plan.Vendor, Fault: plan.Fault}
	if plan.Source == "stock" {
		stock, err := r.AssetParts.Get(ctx, *plan.StockPartID, true)
		if err != nil {
			return err
		}
		if stock.PartModelRevisionID != failed.PartModelRevisionID {
			return workOrderParamError("维修垫件须与故障件型号版本一致")
		}
		place, err := assetOnly(ctx, r.PartPlacements, "part_item_id", stock.ID)
		if err != nil {
			return err
		}
		repair.InstalledID = stock.ID
		repair.RestockLocationID = place.CustodyLocationID
	} else {
		part, err := createVendorPart(ctx, r, failed, orderID, plan.Serial)
		if err != nil {
			return err
		}
		repair.InstalledID = part.ID
		alloc := domain.PartAllocation{DeviceID: device, PartItemID: part.ID, SlotKey: old.SlotKey, InstalledAt: &at, RecordedAt: now, StartActionID: action.ID}
		if err = r.PartAllocations.Create(ctx, &alloc); err != nil {
			return err
		}
		if err = r.PartPlacements.Create(ctx, &domain.PartPlacement{PartItemID: part.ID, Kind: "installed", AllocationID: &alloc.ID, LastActionID: action.ID}); err != nil {
			return err
		}
		if err = r.PartMovements.Create(ctx, &domain.PartMovement{PartItemID: part.ID, ActionID: action.ID, EventType: "warranty_install", ToDeviceID: &device, SlotKey: old.SlotKey, EffectiveAt: &at, RecordedAt: now}); err != nil {
			return err
		}
	}
	return r.Repairs.Create(ctx, &repair)
}

type repairListItem struct {
	domain.WarrantyRepair
	FailedLabel    string `json:"failed_label"`
	InstalledLabel string `json:"installed_label"`
}

func listWarrantyRepairs(ctx context.Context, r domain.ReceivingRepositories, q domain.AssetQuery) (domain.AssetRows[repairListItem], error) {
	repairs, err := r.Repairs.List(ctx, q)
	result := domain.AssetRows[repairListItem]{Page: repairs.Page, PageSize: repairs.PageSize, Total: repairs.Total, Items: []repairListItem{}}
	if err != nil || len(repairs.Items) == 0 {
		return result, err
	}
	ids := make([]uuid.UUID, 0, len(repairs.Items)*2)
	for _, repair := range repairs.Items {
		ids = append(ids, repair.FailedID, repair.InstalledID)
	}
	parts, err := assetAll(ctx, r.AssetParts, "part_ids", ids)
	if err != nil {
		return result, err
	}
	labels := make(map[uuid.UUID]string, len(parts))
	for _, part := range parts {
		labels[part.ID] = part.InternalCode
		if part.SerialNumber != nil {
			labels[part.ID] = *part.SerialNumber
		}
	}
	for _, repair := range repairs.Items {
		result.Items = append(result.Items, repairListItem{repair, labels[repair.FailedID], labels[repair.InstalledID]})
	}
	return result, nil
}

func receiveWarrantyPart(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	row, err := r.Repairs.Get(ctx, c.ChildID, true)
	if err != nil {
		return nil, err
	}
	if row.DeviceID != c.ID || row.Supply != "stock" || row.ReceivedID != nil {
		return nil, workOrderStateError("该维修记录无待补件")
	}
	input, err := assetDecode[struct {
		Serial string `json:"serial"`
	}](c.Body)
	if err != nil {
		return nil, err
	}
	stock, err := r.AssetParts.Get(ctx, row.InstalledID, false)
	if err != nil {
		return nil, err
	}
	part, err := createVendorPart(ctx, r, stock, row.OrderID, input.Serial)
	if err != nil {
		return nil, err
	}
	action, err := workAssetAudit(ctx, r, row.OrderID, c.ActorID, row.DeviceID, "warranty_replenished", nil, map[string]any{"repair_id": row.ID, "part_id": part.ID, "order_id": row.OrderID})
	if err != nil {
		return nil, err
	}
	if err = r.PartPlacements.Create(ctx, &domain.PartPlacement{PartItemID: part.ID, Kind: "stored", CustodyLocationID: row.RestockLocationID, LastActionID: action.ID}); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	if err = r.PartMovements.Create(ctx, &domain.PartMovement{PartItemID: part.ID, ActionID: action.ID, EventType: "warranty_replenish", ToCustodyLocationID: row.RestockLocationID, EffectiveAt: &now, RecordedAt: now}); err != nil {
		return nil, err
	}
	row.ReceivedID = &part.ID
	row.Version++
	return row, r.Repairs.Save(ctx, row)
}
