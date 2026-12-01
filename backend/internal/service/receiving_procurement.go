package service

import (
	"bytes"
	"context"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type submittedPrice struct {
	LineID         uuid.UUID `json:"line_id"`
	UnitPriceCents *int64    `json:"unit_price_cents"`
}
type submitOrderInput struct {
	ExpectedVersion int64            `json:"expected_version"`
	Prices          []submittedPrice `json:"prices"`
}
type pricedLine struct {
	LineID         uuid.UUID `json:"line_id"`
	LineNo         int       `json:"line_no"`
	Quantity       int       `json:"quantity"`
	UnitPriceCents *int64    `json:"unit_price_cents"`
	AmountCents    *int64    `json:"amount_cents"`
}
type orderPricingView struct {
	Currency      string       `json:"currency"`
	Lines         []pricedLine `json:"lines"`
	TotalCents    *int64       `json:"total_cents"`
	UnpricedLines int          `json:"unpriced_lines"`
}
type assetCostView struct {
	Currency         string `json:"currency"`
	AcquisitionCents *int64 `json:"acquisition_cents"`
}

func applyWarranty(line *domain.ArrivalLine, w *domain.WarrantyTerms) error {
	if w == nil {
		return nil
	}
	if w.Months < 0 || w.Months > 600 || (w.StartDate == nil) != (w.EndDate == nil) || w.StartDate != nil && w.Months != 0 {
		return assetErr("VALIDATION_FAILED", "请选择验收起算月数或合同固定日期")
	}
	if w.StartDate != nil {
		start, e := time.Parse(time.DateOnly, string(*w.StartDate))
		if e != nil {
			return assetErr("VALIDATION_FAILED", "维保开始日期无效")
		}
		end, e := time.Parse(time.DateOnly, string(*w.EndDate))
		if e != nil || end.Before(start) {
			return assetErr("VALIDATION_FAILED", "维保结束日期无效")
		}
	}
	if err := assetText(w.ContractNo, 128, false); err != nil {
		return err
	}
	if err := assetText(w.SLA, 256, false); err != nil {
		return err
	}
	if e := assetText(w.Provider, 128, false); e != nil {
		return e
	}
	line.Warranty = *w
	return nil
}

func acceptedWarranty(w domain.WarrantyTerms, now time.Time) domain.WarrantyTerms {
	if w.Months == 0 {
		return w
	}
	start := now.UTC()
	// Calendar-month anniversaries clamp to the last day of the target month.
	first := time.Date(start.Year(), start.Month()+time.Month(w.Months), 1, 0, 0, 0, 0, time.UTC)
	last := first.AddDate(0, 1, -1).Day()
	end := first.AddDate(0, 0, min(start.Day(), last)-1)
	w.StartDate = new(domain.AssetDate(start.Format(time.DateOnly)))
	w.EndDate = new(domain.AssetDate(end.Format(time.DateOnly)))
	return w
}

func freezePurchase(ctx context.Context, r domain.ReceivingRepositories, order *domain.ArrivalOrder, lines []domain.ArrivalLine, in submitOrderInput, actor uuid.UUID) error {
	if len(in.Prices) != len(lines) {
		return assetErr("VALIDATION_FAILED", "必须一次提交全部订单行价格")
	}
	prices := make(map[uuid.UUID]int64, len(lines))
	for _, entry := range in.Prices {
		if entry.UnitPriceCents == nil || *entry.UnitPriceCents < 0 || *entry.UnitPriceCents > 900000000 {
			return assetErr("VALIDATION_FAILED", "含税单价必须为有效的人民币分")
		}
		if _, ok := prices[entry.LineID]; ok {
			return assetErr("VALIDATION_FAILED", "提交价格的订单行重复")
		}
		prices[entry.LineID] = *entry.UnitPriceCents
	}
	files, e := assetAll(ctx, r.OrderContracts, "purchase_batch_id", order.ID)
	if e != nil {
		return e
	}
	var latest *domain.OrderContract
	for _, file := range files {
		if file.Kind == "original" && (latest == nil || file.Revision > latest.Revision) {
			latest = &file
		}
	}
	if latest == nil {
		return assetErr("STATE_CONFLICT", "请先上传订单合同")
	}
	for _, line := range lines {
		price, ok := prices[line.ID]
		if !ok {
			return assetErr("VALIDATION_FAILED", "订单行与提交价格不匹配")
		}
		line.UnitPriceCents = new(price)
		line.Version++
		if err := r.ArrivalLines.Save(ctx, &line); err != nil {
			return err
		}
	}
	order.SubmittedBy = &actor
	order.SubmittedContractID = &latest.ID
	return nil
}

func orderPricing(ctx context.Context, r domain.ReceivingRepositories, id uuid.UUID) (orderPricingView, error) {
	out := orderPricingView{Currency: "CNY", Lines: []pricedLine{}}
	lines, e := assetAll(ctx, r.ArrivalLines, "purchase_batch_id", id)
	if e != nil {
		return out, e
	}
	slices.SortFunc(lines, func(a, b domain.ArrivalLine) int { return a.LineNo - b.LineNo })
	var total int64
	for _, l := range lines {
		row := pricedLine{LineID: l.ID, LineNo: l.LineNo, Quantity: l.PlannedQuantity, UnitPriceCents: l.UnitPriceCents}
		if l.UnitPriceCents == nil {
			out.UnpricedLines++
		} else {
			amount := *l.UnitPriceCents * int64(l.PlannedQuantity)
			if total > math.MaxInt64-amount {
				return out, assetErr("LIMIT_EXCEEDED", "订单总额超限")
			}
			row.AmountCents = &amount
			total += amount
		}
		out.Lines = append(out.Lines, row)
	}
	if out.UnpricedLines == 0 && len(lines) > 0 {
		out.TotalCents = &total
	}
	return out, nil
}

type contractUpload struct {
	Warranty        *domain.WarrantyTerms `json:"warranty"`
	ExpectedVersion int64                 `json:"expected_version"`
	ContractNo      string                `json:"contract_no"`
}
type uploadedContract struct {
	Contract     domain.OrderContract `json:"contract"`
	OrderVersion int64                `json:"order_version"`
}

func orderContract(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall, order *domain.ArrivalOrder) (any, error) {
	switch c.Operation {
	case "order.contracts.list":
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		q.Filters = assetQ("purchase_batch_id", order.ID).Filters
		return r.OrderContracts.List(ctx, q)
	case "order.contracts.content":
		data, e := r.Procurement.ContractContent(ctx, order.ID, c.ChildID)
		return domain.ReceivingFile{Content: data, MIME: "application/pdf"}, e
	}
	in, e := assetDecode[contractUpload](c.Body)
	if e != nil {
		return nil, e
	}
	if e = assetVersion(order.Version, in.ExpectedVersion); e != nil {
		return nil, e
	}
	number := strings.TrimSpace(in.ContractNo)
	if e = assetText(number, 128, true); e != nil {
		return nil, e
	}
	if order.State == "canceled" || (order.State != "draft" && order.SubmittedContractID == nil) {
		return nil, assetErr("STATE_CONFLICT", "该订单不能追加合同")
	}
	if order.ContractNo != nil && *order.ContractNo != number {
		return nil, assetErr("STATE_CONFLICT", "同一订单的合同编号必须一致")
	}
	if len(c.File) > 10<<20 {
		return nil, assetErr("UPLOAD_TOO_LARGE", "合同文件超过 10 MiB")
	}
	if !bytes.HasPrefix(c.File, []byte("%PDF-")) || !bytes.HasSuffix(bytes.TrimSpace(c.File), []byte("%%EOF")) {
		return nil, assetErr("UNSUPPORTED_CONTRACT_TYPE", "仅支持 PDF 合同文件")
	}
	files, e := assetAll(ctx, r.OrderContracts, "purchase_batch_id", order.ID)
	if e != nil {
		return nil, e
	}
	kind := "original"
	if order.State != "draft" {
		kind = "supplement"
	}
	if in.Warranty == nil {
		return nil, workOrderParamError("请填写合同约定的设备维保周期")
	}
	if err := validateWarrantyInput(in.Warranty); err != nil {
		return nil, err
	}
	if in.Warranty.Months == 0 && in.Warranty.StartDate == nil {
		return nil, workOrderParamError("请填写合同维保月数或起止日期")
	}
	in.Warranty.ContractNo = number
	file := domain.OrderContract{Warranty: in.Warranty, PurchaseBatchID: order.ID, Revision: len(files) + 1, Kind: kind, Filename: c.Filename, Content: c.File, UploadedBy: c.ActorID}
	if e = r.OrderContracts.Create(ctx, &file); e != nil {
		return nil, e
	}
	order.ContractNo = &number
	order.Version++
	if e = r.ArrivalOrders.Save(ctx, order); e != nil {
		return nil, e
	}
	return uploadedContract{Contract: file, OrderVersion: order.Version}, nil
}

func (s *receivingService) procurement(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	if c.Operation == "procurement.cost.get" {
		d, e := r.AssetDevices.Get(ctx, c.ID, false)
		if e != nil {
			return nil, e
		}
		return assetCostView{Currency: "CNY", AcquisitionCents: d.AcquisitionCents}, nil
	}
	q, e := assetPage(c)
	if e != nil {
		return nil, e
	}
	var supplier *uuid.UUID
	if v := c.Query["supplier_id"]; v != "" {
		id, e := uuid.Parse(v)
		if e != nil || id == uuid.Nil {
			return nil, assetErr("VALIDATION_FAILED", "供应商 ID 无效")
		}
		supplier = &id
	}
	return r.Procurement.SupplierSpend(ctx, q, supplier)
}
