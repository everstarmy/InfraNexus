package service

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

type appendDeviceCompatibilityInput struct {
	PartModelRevisionID uuid.UUID `json:"part_model_revision_id"`
	EvidenceNote        string    `json:"evidence_note"`
}

func updateDevicePhysicalSpec(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall, model *domain.CatalogModel) (any, error) {
	edit, err := assetDecode[assetEdit](c.Body)
	if err != nil {
		return nil, err
	}
	if err := assetVersion(model.Version, edit.ExpectedVersion); err != nil {
		return nil, err
	}
	q := assetQ("model_id", model.ID)
	q.Filters = append(q.Filters, domain.AssetFilter{Field: "state", Value: "published"})
	q.PageSize = 1
	revisions, err := r.CatalogRevisions.List(ctx, q)
	if err != nil {
		return nil, err
	}
	if revisions.Total > 0 {
		return nil, assetErr("IMMUTABLE_RECORD", "已有已发布配置，型号的形态与规格不可修改")
	}
	in, err := assetDecode[domain.DevicePhysicalSpec](edit.Data)
	if err != nil {
		return nil, err
	}
	if !slices.Contains([]string{"rack", "blade", "standalone"}, in.MountingType) ||
		in.MountingType == "rack" && (in.HeightU == nil || *in.HeightU < 1) ||
		in.MountingType != "rack" && in.HeightU != nil ||
		in.RatedPowerW != nil && *in.RatedPowerW < 1 {
		return nil, assetErr("VALIDATION_FAILED", "安装形态、高度或功率无效")
	}
	if err := validateAssetSpec(in.Spec, "", false); err != nil {
		return nil, err
	}
	model.PhysicalSpec = new(datatypes.NewJSONType(in))
	model.Version++
	return model, r.CatalogModels.Save(ctx, model)
}

func appendDeviceCompatibility(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall, model *domain.CatalogModel) (any, error) {
	in, err := assetDecode[appendDeviceCompatibilityInput](c.Body)
	if err != nil {
		return nil, err
	}
	if model.Status != domain.StatusEnabled {
		return nil, assetErr("REFERENCE_DISABLED", "设备型号已停用")
	}
	if err := assetCompany(ctx, r, model.ManufacturerID, 1); err != nil {
		return nil, err
	}
	if err := assetText(in.EvidenceNote, 1024, true); err != nil {
		return nil, err
	}
	if _, _, err := catalogPublished(ctx, r, in.PartModelRevisionID, true); err != nil {
		return nil, err
	}
	row := domain.ModelCompatibility{
		DeviceModelID: model.ID, PartModelRevisionID: in.PartModelRevisionID, Status: "confirmed",
		EvidenceNote: strings.TrimSpace(in.EvidenceNote), ConfirmedBy: &c.ActorID, ConfirmedAt: new(time.Now().UTC()),
	}
	return &row, r.ModelCompatibilitys.Create(ctx, &row)
}
