package service

import (
	"context"
	"net/netip"
	"strconv"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func deviceLedgerQuery(c domain.ReceivingCall) (domain.AssetQuery, error) {
	q, err := assetFilterQuery(c, "category", "manufacturer_id", "supplier_id", "lifecycle_state",
		"device_model_id", "warehouse_id", "room_id", "rack_id", "source_receipt_id", "receipt_number", "purchase_batch_id",
		"cpu_model_id", "memory_model_id", "disk_model_id", "nic_model_id", "hba_model_id", "controller_model_id")
	if err != nil {
		return q, err
	}
	if raw := c.Query["management_ip"]; raw != "" {
		ip, err := netip.ParseAddr(raw)
		if err != nil || !ip.Is4() {
			return q, assetErr("VALIDATION_FAILED", "请输入完整的 IPv4 管理地址")
		}
		bytes := ip.As4()
		number := int64(bytes[0])<<24 | int64(bytes[1])<<16 | int64(bytes[2])<<8 | int64(bytes[3])
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "management_ip", Value: number})
	}
	switch state := c.Query["warranty_state"]; state {
	case "":
	case "active", "expiring", "expired", "pending", "unset":
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "warranty_state", Value: state})
	default:
		return q, assetErr("VALIDATION_FAILED", "维保状态筛选无效")
	}
	if raw := c.Query["warranty_months"]; raw != "" {
		months, err := strconv.Atoi(raw)
		if err != nil || months < 0 || months > 600 {
			return q, assetErr("VALIDATION_FAILED", "维保周期须在 0 至 600 个月之间")
		}
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "warranty_months", Value: months})
	}
	start, end := c.Query["warranty_end_from"], c.Query["warranty_end_to"]
	if start != "" && end != "" && start > end {
		return q, assetErr("VALIDATION_FAILED", "到期日期范围无效")
	}
	for _, field := range []string{"warranty_end_from", "warranty_end_to"} {
		if value := c.Query[field]; value != "" {
			if _, err := time.Parse(time.DateOnly, value); err != nil {
				return q, assetErr("VALIDATION_FAILED", "维保日期格式无效")
			}
			q.Filters = append(q.Filters, domain.AssetFilter{Field: field, Value: value})
		}
	}
	return q, nil
}

func deviceFilterOptions(ctx context.Context, repo domain.DeviceLedgerRepository, c domain.ReceivingCall) (domain.AssetRows[domain.DeviceFilterOption], error) {
	q, err := assetPage(c)
	if err != nil {
		return domain.AssetRows[domain.DeviceFilterOption]{}, err
	}
	input := domain.DeviceFilterQuery{AssetQuery: q, Kind: c.Query["kind"]}
	if raw := c.Query["room_id"]; raw != "" {
		if input.Kind != "rack" {
			return domain.AssetRows[domain.DeviceFilterOption]{}, assetErr("VALIDATION_FAILED", "机房范围仅适用于机柜选项")
		}
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			return domain.AssetRows[domain.DeviceFilterOption]{}, assetErr("VALIDATION_FAILED", "机房 ID 无效")
		}
		input.RoomID = &id
	}
	if raw := c.Query["option_id"]; raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			return domain.AssetRows[domain.DeviceFilterOption]{}, assetErr("VALIDATION_FAILED", "选项 ID 无效")
		}
		input.ID = &id
	}
	return repo.FilterOptions(ctx, input)
}
