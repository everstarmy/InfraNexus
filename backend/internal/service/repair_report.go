package service

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func repairReport(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	month := c.Query["month"]
	if _, err := time.Parse("2006-01", month); err != nil {
		return nil, workOrderParamError("请选择有效的报告月份")
	}
	q, err := assetPage(c)
	if err != nil {
		return nil, err
	}
	q.Filters = assetQ("month", month).Filters
	if c.Operation == "asset.repair-report.list" {
		return r.RepairSummaries.List(ctx, q)
	}
	model, err := uuid.Parse(c.Query["part_model_id"])
	if err != nil {
		return nil, workOrderParamError("请选择硬盘型号")
	}
	location := c.Query["warehouse_id"]
	if location != "direct" {
		if _, err := uuid.Parse(location); err != nil {
			return nil, workOrderParamError("请选择库房")
		}
	}
	vendor := c.Query["vendor"]
	if vendor == "" {
		return nil, workOrderParamError("请选择维保厂商")
	}
	q.Filters = append(q.Filters, domain.AssetFilter{Field: "model_id", Value: model}, domain.AssetFilter{Field: "warehouse_key", Value: location}, domain.AssetFilter{Field: "vendor", Value: vendor})
	return r.RepairDetails.List(ctx, q)
}

func followWarrantyRepair(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	in, err := assetDecode[struct {
		ExpectedVersion int64             `json:"expected_version"`
		PromisedDate    *domain.AssetDate `json:"promised_date"`
		Note            string            `json:"note"`
	}](c.Body)
	if err != nil {
		return nil, err
	}
	note := strings.TrimSpace(in.Note)
	if note == "" || utf8.RuneCountInString(note) > 1024 {
		return nil, workOrderParamError("请填写不超过 1024 字的联系记录")
	}
	if in.PromisedDate != nil {
		if _, err := time.Parse(time.DateOnly, string(*in.PromisedDate)); err != nil {
			return nil, workOrderParamError("承诺到货日期无效")
		}
	}
	row, err := r.Repairs.Get(ctx, c.ID, true)
	if err != nil {
		return nil, err
	}
	if row.ReceivedID != nil || row.Supply != "stock" {
		return nil, workOrderStateError("只有待补件可登记跟进")
	}
	if err := assetVersion(row.Version, in.ExpectedVersion); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	row.ContactNote, row.PromisedDate, row.FollowerID, row.ContactedAt = note, in.PromisedDate, &c.ActorID, &now
	row.Version++
	return row, r.Repairs.Save(ctx, row)
}
