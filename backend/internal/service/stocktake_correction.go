package service

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

type diskCorrectionFact struct {
	Decision string `json:"decision"`
	Rescan   string `json:"rescan"`
}

// Resolve the disk and both locations from the reviewed count. Only the decision
// and the physical label come from the executor.
func verifyDiskCorrection(ctx context.Context, repo domain.MountRepository, order *domain.MountOrder, key string, raw any) (*domain.DiskMisplacement, datatypes.JSON, error) {
	if order == nil || order.StocktakeID == nil {
		return nil, nil, workOrderParamError("库位纠正需要已复核的盘点单")
	}
	r := repo.AssetRecords(ctx)
	take, err := r.Counts.Get(ctx, *order.StocktakeID, false)
	if err != nil {
		return nil, nil, err
	}
	var m *domain.DiskMisplacement
	for _, d := range take.Review.Data().Differences {
		if d.Misplacement != nil && "disk-"+d.Misplacement.PartID.String() == key {
			m = d.Misplacement
			break
		}
	}
	if m == nil || take.OrderID == nil || *take.OrderID != order.ID {
		return nil, nil, workOrderStateError("工单与盘点差异不匹配")
	}
	fact, encoded, err := marshalTaskPayload[diskCorrectionFact](raw)
	if err != nil {
		return nil, nil, err
	}
	if fact.Decision != "return" && (fact.Decision != "transfer" || m.Observed.BinID == nil) {
		return nil, nil, workOrderParamError("请选择实物归位或调拨到已盘点的具体库位")
	}
	_, label, err := assetSN(&fact.Rescan)
	if err != nil {
		return nil, nil, err
	}
	matches, err := r.CountReader.Match(ctx, take, *label)
	if err != nil {
		return nil, nil, err
	}
	if len(matches) != 1 || matches[0].ID != m.PartID {
		return nil, nil, workOrderParamError("复扫标签与盘点硬盘不匹配，请核对实物内部编码")
	}
	p := matches[0]
	if p.PlacementID != m.PlacementID || p.PlacementVersion != m.Version || p.CustodyLocationID == nil || *p.CustodyLocationID != m.SourceID || (p.Kind != "stored" && p.Kind != "quarantined") {
		return nil, nil, workOrderStateError("硬盘位置或状态已变化，请重新盘点")
	}
	claims, err := repo.PartClaimsByParts(ctx, []uuid.UUID{m.PartID})
	if err != nil {
		return nil, nil, err
	}
	if _, held := claims[m.PartID]; held {
		return nil, nil, workOrderStateError("硬盘已被工单占用，请重新核实")
	}
	return m, encoded, nil
}

func applyDiskCorrection(ctx context.Context, repo domain.MountRepository, order *domain.MountOrder, fact domain.MountExecutionFact, action *domain.MountAction, now time.Time) error {
	m, _, err := verifyDiskCorrection(ctx, repo, order, fact.SubjectKey, fact.Payload)
	if err != nil {
		return err
	}
	decision, _, err := marshalTaskPayload[diskCorrectionFact](fact.Payload)
	if err != nil {
		return err
	}
	r := repo.AssetRecords(ctx)
	p, err := r.PartPlacements.Get(ctx, m.PlacementID, true)
	if err != nil {
		return err
	}
	if p.Version != m.Version {
		return workOrderStateError("硬盘位置已变化，请重新盘点")
	}
	dest := &m.SourceID
	if decision.Decision == "transfer" {
		dest, err = assetLocation(ctx, r, &m.Observed)
		if err != nil {
			return err
		}
	}
	audit, err := workAssetAudit(ctx, r, order.ID, action.ActorID, m.PartID, "stocktake_"+decision.Decision, m, map[string]any{"order_id": order.ID, "count_id": order.StocktakeID, "location_id": dest, "fact_id": fact.ID, "operator_id": fact.RecordedBy, "effective_at": fact.EffectiveAt})
	if err != nil {
		return err
	}
	if decision.Decision == "transfer" {
		err = r.PartMovements.Create(ctx, &domain.PartMovement{PartItemID: m.PartID, ActionID: audit.ID, EventType: "stocktake_transfer", FromCustodyLocationID: &m.SourceID, ToCustodyLocationID: dest, EffectiveAt: &fact.EffectiveAt, RecordedAt: now})
		if err != nil {
			return err
		}
	}
	p.Version++
	p.LastActionID = audit.ID
	p.CustodyLocationID = dest
	return r.PartPlacements.Save(ctx, p)
}
