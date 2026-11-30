package service

import (
	"context"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

func diskStockPolicy(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	if c.Operation == "stock-policy.list" {
		q, err := assetPage(c)
		if err != nil {
			return nil, err
		}
		switch c.Query["state"] {
		case "low":
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "low", Value: true})
		case "":
		default:
			return nil, workOrderParamError("库存状态筛选无效")
		}
		return r.StockBalances.List(ctx, q)
	}
	in, err := assetDecode[struct {
		ModelID         uuid.UUID            `json:"model_id"`
		Location        domain.AssetLocation `json:"location"`
		Minimum         *int                 `json:"minimum"`
		ExpectedVersion int64                `json:"expected_version"`
	}](c.Body)
	if err != nil {
		return nil, err
	}
	if in.Minimum == nil || *in.Minimum < 0 || *in.Minimum > 1000000 {
		return nil, workOrderParamError("最低可用数量须为 0 至 1000000 的整数")
	}
	if c.Operation == "stock-policy.create" {
		if in.ModelID == uuid.Nil || in.Location.BinID == nil || in.Location.WarehouseID == uuid.Nil {
			return nil, workOrderParamError("请选择硬盘料号和具体库位")
		}
		model, err := r.ComponentModels.Get(ctx, in.ModelID, false)
		if err != nil {
			return nil, err
		}
		if model.Kind != "disk" || model.Status != 1 {
			return nil, workOrderParamError("仅能为启用的硬盘料号设置安全库存")
		}
		loc, err := assetLocation(ctx, r, &in.Location)
		if err != nil {
			return nil, err
		}
		policy := domain.DiskStockPolicy{ModelID: model.ID, LocationID: *loc, Minimum: *in.Minimum}
		return &policy, r.StockPolicies.Create(ctx, &policy)
	}
	policy, err := r.StockPolicies.Get(ctx, c.ID, true)
	if err != nil {
		return nil, err
	}
	if err := assetVersion(policy.Version, in.ExpectedVersion); err != nil {
		return nil, err
	}
	policy.Minimum = *in.Minimum
	policy.Version++
	return policy, r.StockPolicies.Save(ctx, policy)
}
