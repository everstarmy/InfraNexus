package service

import (
	"context"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type supplyModelCreate struct {
	SupplierIDs    []uuid.UUID `json:"supplier_ids,omitempty"`
	DeviceModelIDs []uuid.UUID `json:"device_model_ids,omitempty"`
}

type supplyModelUpdate struct {
	ExpectedVersion int64   `json:"expected_version"`
	Status          *int    `json:"status,omitempty"`
	Note            *string `json:"note,omitempty"`
}

func (s *receivingService) supplyModels(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	byModel := strings.HasPrefix(c.Operation, "supply.model.")
	_, action, _ := strings.CutLast(c.Operation, ".")
	switch action {
	case "list":
		if byModel {
			if _, err := r.CatalogModels.Get(ctx, c.ID, false); err != nil {
				return nil, err
			}
		} else if _, err := r.Companies.Get(ctx, c.ID, false); err != nil {
			return nil, err
		}
		q, err := assetPage(c)
		if err != nil {
			return nil, err
		}
		if raw := c.Query["status"]; raw != "" {
			status, err := strconv.Atoi(raw)
			if err != nil || (status != domain.StatusEnabled && status != domain.StatusDisabled) {
				return nil, assetErr("VALIDATION_FAILED", "供货关系状态无效")
			}
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "status", Value: status})
		}
		if raw := c.Query["counterpart_ids"]; raw != "" {
			if len(raw) > 3699 {
				return nil, assetErr("VALIDATION_FAILED", "筛选对象数量超过限制")
			}
			ids := make([]uuid.UUID, 0, strings.Count(raw, ",")+1)
			for value := range strings.SplitSeq(raw, ",") {
				id, err := uuid.Parse(value)
				if err != nil || id == uuid.Nil || len(ids) >= 100 {
					return nil, assetErr("VALIDATION_FAILED", "筛选对象 ID 无效")
				}
				ids = append(ids, id)
			}
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "counterpart_ids", Value: ids})
		}
		return r.SupplyModels.ListViews(ctx, q, c.ID, byModel)
	case "create":
		in, err := assetDecode[supplyModelCreate](c.Body)
		if err != nil {
			return nil, err
		}
		ids, unexpected := in.DeviceModelIDs, in.SupplierIDs
		if byModel {
			ids, unexpected = in.SupplierIDs, in.DeviceModelIDs
		}
		if len(ids) < 1 || len(ids) > 100 || len(unexpected) > 0 {
			return nil, assetErr("VALIDATION_FAILED", "请选择 1 至 100 个待关联的对象")
		}
		out := make([]domain.SupplierDeviceModel, 0, len(ids))
		seen := make(map[uuid.UUID]bool, len(ids))
		for _, id := range ids {
			if id == uuid.Nil {
				return nil, assetErr("VALIDATION_FAILED", "关联对象 ID 无效")
			}
			if seen[id] {
				continue
			}
			seen[id] = true
			supplierID, modelID := c.ID, id
			if byModel {
				supplierID, modelID = id, c.ID
			}
			found, err := r.SupplyModels.List(ctx, supplyPair(supplierID, modelID))
			if err != nil {
				return nil, err
			}
			if len(found.Items) > 0 {
				out = append(out, found.Items[0])
				continue
			}
			if err := validateSupplyPair(ctx, r, supplierID, modelID); err != nil {
				return nil, err
			}
			row := domain.SupplierDeviceModel{SupplierID: supplierID, DeviceModelID: modelID, Status: domain.StatusEnabled}
			if err := r.SupplyModels.Create(ctx, &row); err != nil {
				return nil, err
			}
			out = append(out, row)
		}
		return out, nil
	case "update":
		row, err := r.SupplyModels.Get(ctx, c.ChildID, true)
		if err != nil {
			return nil, err
		}
		if byModel && row.DeviceModelID != c.ID || !byModel && row.SupplierID != c.ID {
			return nil, assetErr("RESOURCE_NOT_FOUND", "供货关系不属于当前对象")
		}
		in, err := assetDecode[supplyModelUpdate](c.Body)
		if err != nil {
			return nil, err
		}
		if err := assetVersion(row.Version, in.ExpectedVersion); err != nil {
			return nil, err
		}
		if in.Status == nil && in.Note == nil {
			return nil, assetErr("VALIDATION_FAILED", "请提供状态或备注")
		}
		if in.Status != nil {
			if *in.Status != domain.StatusEnabled && *in.Status != domain.StatusDisabled {
				return nil, assetErr("VALIDATION_FAILED", "供货关系状态无效")
			}
			if *in.Status == domain.StatusEnabled && row.Status != domain.StatusEnabled {
				if err := validateSupplyPair(ctx, r, row.SupplierID, row.DeviceModelID); err != nil {
					return nil, err
				}
			}
			row.Status = *in.Status
		}
		if in.Note != nil {
			if err := assetText(*in.Note, 1024, false); err != nil {
				return nil, err
			}
			row.Note = strings.TrimSpace(*in.Note)
		}
		row.Version++
		return row, r.SupplyModels.Save(ctx, row)
	default:
		return nil, assetErr("RESOURCE_NOT_FOUND", "接口不存在")
	}
}

func validateSupplyPair(ctx context.Context, r domain.ReceivingRepositories, supplierID, modelID uuid.UUID) error {
	if err := assetCompany(ctx, r, supplierID, domain.CompanySupplier); err != nil {
		return err
	}
	model, err := r.CatalogModels.Get(ctx, modelID, true)
	if err != nil {
		return err
	}
	if model.Status != domain.StatusEnabled {
		return assetErr("REFERENCE_DISABLED", "设备型号已停用")
	}
	return nil
}

func supplyPair(supplierID, modelID uuid.UUID) domain.AssetQuery {
	q := assetQ("supplier_id", supplierID)
	q.Filters = append(q.Filters, domain.AssetFilter{Field: "device_model_id", Value: modelID})
	return q
}

func canSupplyModel(ctx context.Context, r domain.ReceivingRepositories, supplierID, modelID uuid.UUID) (bool, error) {
	q := supplyPair(supplierID, modelID)
	q.Filters = append(q.Filters, domain.AssetFilter{Field: "status", Value: domain.StatusEnabled})
	q.Page, q.PageSize = 1, 1
	rows, err := r.SupplyModels.List(ctx, q)
	return rows.Total > 0, err
}

func supplyConflict(conflicts []domain.SupplyModelConflict) error {
	return &domain.ReceivingError{
		Reason: "SUPPLY_MODEL_UNAVAILABLE", Message: "供应商没有启用的对应设备型号供货关系",
		SupplyConflicts: conflicts,
	}
}

func checkArrivalSupply(ctx context.Context, r domain.ReceivingRepositories, supplierID uuid.UUID, lines []domain.ArrivalLine) error {
	var conflicts []domain.SupplyModelConflict
	for _, line := range lines {
		rev, err := r.CatalogRevisions.Get(ctx, line.DeviceModelRevisionID, false)
		if err != nil {
			return err
		}
		available, err := canSupplyModel(ctx, r, supplierID, rev.ModelID)
		if err != nil {
			return err
		}
		if !available {
			conflicts = append(conflicts, domain.SupplyModelConflict{
				SupplierID: supplierID, DeviceModelID: rev.ModelID, LineID: new(line.ID), LineNo: line.LineNo,
			})
		}
	}
	if len(conflicts) > 0 {
		return supplyConflict(conflicts)
	}
	return nil
}
