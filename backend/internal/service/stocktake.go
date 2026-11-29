package service

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

type countDetail struct {
	*domain.Stocktake
	Scans []domain.CountScan `json:"scans"`
}

func stocktakeCommand(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	switch c.Operation {
	case "stocktake.create":
		location, err := assetDecode[domain.AssetLocation](c.Body)
		if err != nil {
			return nil, err
		}
		if location.WarehouseID == uuid.Nil {
			return nil, workOrderParamError("请选择盘点库房")
		}
		id, err := assetLocation(ctx, r, &location)
		if err != nil {
			return nil, err
		}
		view, err := assetLocationView(ctx, r, *id)
		if err != nil {
			return nil, err
		}
		take := &domain.Stocktake{StocktakeSummary: domain.StocktakeSummary{Number: assetNumber("CNT"), State: "open", WarehouseID: view.WarehouseID, BinID: view.BinID, LocationName: view.Path, CreatedBy: c.ActorID}}
		take.CreatedAt = time.Now().UTC()
		disks, err := r.CountReader.Disks(ctx, take)
		if err != nil {
			return nil, err
		}
		debt, err := r.CountReader.Debt(ctx, take)
		if err != nil {
			return nil, err
		}
		take.Snapshot = datatypes.NewJSONType(disks)
		take.OpeningDebt = datatypes.NewJSONType(debt)
		return take, r.Counts.Create(ctx, take)
	case "stocktake.list":
		q, err := assetPage(c)
		if err != nil {
			return nil, err
		}
		rows, err := r.Counts.List(ctx, q)
		if err != nil {
			return nil, err
		}
		out := domain.AssetRows[domain.StocktakeSummary]{Page: rows.Page, PageSize: rows.PageSize, Total: rows.Total, Items: make([]domain.StocktakeSummary, len(rows.Items))}
		for i, take := range rows.Items {
			out.Items[i] = take.StocktakeSummary
		}
		return out, nil
	}
	take, err := r.Counts.Get(ctx, c.ID, c.Operation != "stocktake.get")
	if err != nil {
		return nil, err
	}
	switch c.Operation {
	case "stocktake.scan":
		if take.State != "open" {
			return nil, workOrderStateError("盘点已结束扫码")
		}
		return scanCountDisk(ctx, r, take, c)
	case "stocktake.discard":
		if take.State != "open" {
			return nil, workOrderStateError("仅扫码期间可撤回误扫")
		}
		scan, err := r.CountScans.Get(ctx, c.ChildID, true)
		if err != nil {
			return nil, err
		}
		if scan.CountID != take.ID {
			return nil, assetErr("RESOURCE_NOT_FOUND", "扫码记录不属于该盘点")
		}
		return scan, r.CountScans.Delete(ctx, scan.ID)
	case "stocktake.get":
		scans, err := assetAll(ctx, r.CountScans, "count_id", take.ID)
		return countDetail{take, scans}, err
	case "stocktake.finish":
		if take.State != "open" {
			return nil, workOrderStateError("仅进行中的盘点可结束扫码")
		}
		report, err := finishStocktake(ctx, r, take)
		if err != nil {
			return nil, err
		}
		cutoff := time.Now().UTC()
		take.FinishedAt = &cutoff
		take.Review = datatypes.NewJSONType(report)
		take.State = "counted"
	case "stocktake.review", "stocktake.reopen":
		input, err := assetDecode[assetCommand](c.Body)
		if err != nil {
			return nil, err
		}
		if err = assetVersion(take.Version, input.ExpectedVersion); err != nil {
			return nil, err
		}
		if take.State != "counted" {
			return nil, workOrderStateError("仅待复核盘点可执行此操作")
		}
		if c.Operation == "stocktake.reopen" {
			take.State = "open"
			take.FinishedAt = nil
			take.Review = datatypes.NewJSONType(domain.CountReview{})
		} else {
			take.State = "reviewed"
			now := time.Now().UTC()
			take.ReviewedAt = &now
			take.ReviewedBy = &c.ActorID
		}
	default:
		return nil, assetErr("RESOURCE_NOT_FOUND", "未知盘点操作")
	}
	take.Version++
	return take, r.Counts.Save(ctx, take)
}

func scanCountDisk(ctx context.Context, r domain.ReceivingRepositories, take *domain.Stocktake, c domain.ReceivingCall) (any, error) {
	input, err := assetDecode[struct {
		Label string `json:"label"`
	}](c.Body)
	if err != nil {
		return nil, err
	}
	_, normalized, err := assetSN(&input.Label)
	if err != nil {
		return nil, err
	}
	matches, err := r.CountReader.Match(ctx, take, *normalized)
	if err != nil {
		return nil, err
	}
	if len(matches) > 1 {
		return nil, workOrderParamError("序列号对应多块硬盘，请扫描实物内部编码")
	}
	scan := domain.CountScan{CountID: take.ID, Label: *normalized, OperatorID: c.ActorID, Status: "unknown"}
	q := assetQ("count_id", take.ID)
	if len(matches) == 1 {
		match := matches[0]
		scan.PartID = &match.ID
		scan.Status = "misplaced"
		if match.InScope {
			scan.Status = "present"
		} else if (match.Kind == "stored" || match.Kind == "quarantined") && match.CustodyLocationID != nil {
			source, err := assetLocationView(ctx, r, *match.CustodyLocationID)
			if err != nil {
				return nil, err
			}
			scan.Misplacement = &domain.DiskMisplacement{PartID: match.ID, PlacementID: match.PlacementID, Version: match.PlacementVersion, SourceID: *match.CustodyLocationID, SourcePath: source.Path, Observed: domain.AssetLocation{WarehouseID: take.WarehouseID, BinID: take.BinID, Path: take.LocationName}}
		}
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "part_id", Value: match.ID})
	} else {
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "label", Value: *normalized})
	}
	prior, err := r.CountScans.List(ctx, q)
	if err != nil {
		return nil, err
	}
	if len(prior.Items) == 0 && scan.PartID != nil {
		// A serial scanned before receiving can become a registered part during the count.
		q.Filters[1] = domain.AssetFilter{Field: "label", Value: scan.Label}
		prior, err = r.CountScans.List(ctx, q)
		if err != nil {
			return nil, err
		}
	}
	if len(prior.Items) > 0 {
		scan.AssetRecord = prior.Items[0].AssetRecord
		scan.Version++
		return &scan, r.CountScans.Save(ctx, &scan)
	}
	return &scan, r.CountScans.Create(ctx, &scan)
}

func finishStocktake(ctx context.Context, r domain.ReceivingRepositories, take *domain.Stocktake) (domain.CountReview, error) {
	var report domain.CountReview
	current, err := r.CountReader.Disks(ctx, take)
	if err != nil {
		return report, err
	}
	scans, err := assetAll(ctx, r.CountScans, "count_id", take.ID)
	if err != nil {
		return report, err
	}
	report.Movements, err = r.CountReader.Movements(ctx, take)
	if err != nil {
		return report, err
	}
	report.Outstanding, err = r.CountReader.Debt(ctx, take)
	if err != nil {
		return report, err
	}
	report.Differences = countDifferences(take.Snapshot.Data(), current, scans, report.Movements)
	return report, nil
}
func countDifferences(opening, current []domain.CountDisk, scans []domain.CountScan, movements []domain.CountMovement) []domain.CountDifference {
	differences := []domain.CountDifference{}
	seen := map[uuid.UUID]time.Time{}
	for _, scan := range scans {
		switch scan.Status {
		case "unknown":
			differences = append(differences, domain.CountDifference{Label: scan.Label, Reason: "未登记硬盘"})
		case "misplaced":
			differences = append(differences, domain.CountDifference{Label: scan.Label, Reason: "扫码时账面位置不在盘点范围", Misplacement: scan.Misplacement})
		case "present":
			seen[*scan.PartID] = scan.UpdatedAt
		}
	}
	incoming := map[uuid.UUID]time.Time{}
	for _, m := range movements {
		if m.Incoming {
			incoming[m.PartID] = m.RecordedAt
		}
	}
	onHand := make(map[uuid.UUID]bool, len(current))
	for _, disk := range current {
		onHand[disk.ID] = true
	}
	departed := make(map[uuid.UUID]bool)
	for _, m := range movements {
		departed[m.PartID] = !m.Incoming
	}
	for _, disk := range opening {
		if !onHand[disk.ID] && !departed[disk.ID] {
			label := disk.Serial
			if label == "" {
				label = disk.Code
			}
			differences = append(differences, domain.CountDifference{Label: label, Reason: "期初在账，未找到离库流水"})
		}
	}
	for _, disk := range current {
		at, found := seen[disk.ID]
		if found && !incoming[disk.ID].After(at) {
			continue
		}
		reason := "账内未扫"
		if _, entered := incoming[disk.ID]; entered {
			reason = "期间入库后待核实"
		}
		label := disk.Serial
		if label == "" {
			label = disk.Code
		}
		differences = append(differences, domain.CountDifference{Label: label, Reason: reason})
	}
	return differences
}

// Keep each discrepancy independently addressable during execution and acceptance.
func stocktakeCorrectionTasks(take *domain.Stocktake, notes string) []domain.WorkOrderTaskInput {
	var tasks []domain.WorkOrderTaskInput
	var items []domain.ManualChecklistItem
	differences := take.Review.Data().Differences
	for i, diff := range differences {
		item := domain.ManualChecklistItem{ItemKey: fmt.Sprintf("diff-%d", i+1), Label: fmt.Sprintf("第 %d 项 · %s · %s", i+1, diff.Reason, diff.Label), Required: true}
		if m := diff.Misplacement; m != nil {
			item.ItemKey = "disk-" + m.PartID.String()
			item.Description = "账面：" + m.SourcePath + "；实盘：" + m.Observed.Path
			item.CorrectionMode = "return"
			if m.Observed.BinID != nil {
				item.CorrectionMode = "return_or_transfer"
			}
		}
		items = append(items, item)
		if len(items) == 64 || i+1 == len(differences) {
			tasks = append(tasks, domain.WorkOrderTaskInput{TaskType: domain.TaskGenericManual, StageOrder: 1, Sequence: len(tasks) + 1, Title: "核实并处理盘点差异", Payload: domain.ManualTaskPayload{Instructions: notes, Items: items}})
			items = nil
		}
	}
	return tasks
}
