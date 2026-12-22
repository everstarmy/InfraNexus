package service

import (
	"context"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

type catalogInput struct {
	BrocadeModel   *string   `json:"brocade_model,omitempty"`
	ManufacturerID uuid.UUID `json:"manufacturer_id"`
	Name           string    `json:"name"`
	PartNo         string    `json:"part_no"`
	ModelName      string    `json:"model_name"`
	Kind           string    `json:"kind"`
	Category       string    `json:"category"`
	Description    string    `json:"description"`
}
type catalogNameInput struct {
	BrocadeModel *string `json:"brocade_model,omitempty"`
	Name         string  `json:"name"`
	Description  string  `json:"description"`
}

// Omission preserves an existing mapping for older clients. An empty string
// restores automatic recognition without changing the manufacturer's model.
func setBrocadeModel(m *domain.CatalogModel, value *string) error {
	if value == nil {
		return nil
	}
	if m.Category != "fc_switch" {
		return assetErr("VALIDATION_FAILED", "只有光纤交换机可以指定 Brocade 型号")
	}
	switch model := strings.ToUpper(strings.TrimSpace(*value)); model {
	case "", "GENERIC", "6505", "6510", "6520", "G610", "G620", "G630", "G720", "G730", "X7-4", "X7-8":
		m.BrocadeModel = model
		return nil
	default:
		return assetErr("VALIDATION_FAILED", "不支持的 Brocade 型号")
	}
}

type revisionInput struct {
	PortTemplates []domain.PortTemplate `json:"port_templates"`
	Name          *string               `json:"name"`
	Description   *string               `json:"description"`
	TrackingMode  string                `json:"tracking_mode"`
	Unit          string                `json:"unit"`

	Spec               *domain.AssetSpec `json:"spec"`
	StandardComponents []standardInput   `json:"standard_components"`
}
type standardInput struct {
	ID                  uuid.UUID `json:"id,omitempty"`
	PartModelRevisionID uuid.UUID `json:"part_model_revision_id"`
	Quantity            int       `json:"quantity"`
	Required            bool      `json:"required"`
}
type revisionView struct {
	domain.CatalogRevision
	StandardComponents []domain.ModelComponent `json:"standard_components"`
}

func catalogRepos(r domain.ReceivingRepositories, component bool) (domain.AssetRepository[domain.CatalogModel], domain.AssetRepository[domain.CatalogRevision]) {
	if component {
		return r.ComponentModels, r.ComponentRevisions
	}
	return r.CatalogModels, r.CatalogRevisions
}
func catalogPublished(ctx context.Context, r domain.ReceivingRepositories, id uuid.UUID, component bool) (*domain.CatalogModel, *domain.CatalogRevision, error) {
	models, revs := catalogRepos(r, component)
	v, e := revs.Get(ctx, id, true)
	if e != nil {
		return nil, nil, e
	}
	m, e := models.Get(ctx, v.ModelID, true)
	if e != nil {
		return nil, nil, e
	}
	if m.Status != 1 {
		return nil, nil, assetErr("REFERENCE_DISABLED", "型号已停用")
	}
	if v.State != "published" {
		return nil, nil, assetErr("MODEL_NOT_PUBLISHED", "型号版本尚未发布")
	}
	if e = assetCompany(ctx, r, m.ManufacturerID, 1); e != nil {
		return nil, nil, e
	}
	return m, v, nil
}
func revisionDetails(ctx context.Context, r domain.ReceivingRepositories, v domain.CatalogRevision, component bool) (revisionView, error) {
	out := revisionView{CatalogRevision: v, StandardComponents: []domain.ModelComponent{}}
	if component {
		return out, nil
	}
	var e error
	if out.StandardComponents, e = assetAll(ctx, r.ModelComponents, "revision_id", v.ID); e != nil {
		return out, e
	}
	return out, nil
}
func (s *receivingService) model(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	bits := strings.Split(c.Operation, ".")
	component := bits[1] == "component"
	op := strings.Join(bits[2:], ".")
	models, revs := catalogRepos(r, component)
	if op == "list" {
		q, e := assetFilterQuery(c, "manufacturer_id", "status", "kind", "category")
		if e != nil {
			return nil, e
		}
		if component {
			switch c.Query["selectable"] {
			case "true":
				q.Filters = append(q.Filters,
					domain.AssetFilter{Field: "status", Value: domain.StatusEnabled},
					domain.AssetFilter{Field: "selectable_component", Value: true},
				)
			case "", "false":
			default:
				return nil, assetErr("VALIDATION_FAILED", "selectable 必须为 true 或 false")
			}
		}
		rows, e := models.List(ctx, q)
		if e != nil {
			return nil, e
		}
		out := domain.AssetRows[catalogView]{Items: []catalogView{}, Total: rows.Total, Page: rows.Page, PageSize: rows.PageSize}
		for _, m := range rows.Items {
			v, e := catalogDetails(ctx, revs, m)
			if e != nil {
				return nil, e
			}
			out.Items = append(out.Items, v)
		}
		return out, nil
	}
	if op == "create" {
		in, e := assetDecode[catalogInput](c.Body)
		if e != nil {
			return nil, e
		}
		if e = assetText(in.Name, 128, true); e != nil {
			return nil, e
		}
		if e = assetText(in.Description, 1024, false); e != nil {
			return nil, e
		}
		if e = assetCompany(ctx, r, in.ManufacturerID, 1); e != nil {
			return nil, e
		}
		m := domain.CatalogModel{ManufacturerID: in.ManufacturerID, Name: strings.TrimSpace(in.Name), Description: in.Description, Status: 1, PartNo: strings.TrimSpace(in.PartNo), ModelName: strings.TrimSpace(in.ModelName), Kind: in.Kind, Category: in.Category}
		key := m.ModelName
		if component {
			key = m.PartNo
			if m.ModelName != "" || m.Category != "" || !slices.Contains(componentKinds, m.Kind) {
				return nil, assetErr("VALIDATION_FAILED", "组件类别或型号字段无效")
			}
		} else if m.PartNo != "" || m.Kind != "" || !slices.Contains(deviceCategories, m.Category) {
			return nil, assetErr("VALIDATION_FAILED", "设备类别或型号字段无效")
		}
		if e = assetText(key, 128, true); e != nil {
			return nil, e
		}
		if e = setBrocadeModel(&m, in.BrocadeModel); e != nil {
			return nil, e
		}
		m.NormalizedKey = strings.ToUpper(key)
		return &m, models.Create(ctx, &m)
	}
	m, e := models.Get(ctx, c.ID, !assetReadOperation(c.Operation))
	if e != nil {
		return nil, e
	}
	if !component {
		switch op {
		case "physical-spec.update":
			return updateDevicePhysicalSpec(ctx, r, c, m)
		case "compatibilities.list":
			q, err := assetPage(c)
			if err != nil {
				return nil, err
			}
			q.Filters = []domain.AssetFilter{{Field: "device_model_id", Value: m.ID}}
			return r.ModelCompatibilitys.List(ctx, q)
		case "compatibilities.create":
			return appendDeviceCompatibility(ctx, r, c, m)
		}
	}
	switch op {
	case "get":
		return catalogDetails(ctx, revs, *m)
	case "history":
		return assetHistory(ctx, r, c)
	case "references":
		p, e := revs.List(ctx, assetQ("model_id", m.ID))
		if e != nil {
			return nil, e
		}
		out := struct {
			Revisions       int64  `json:"revisions"`
			SupplyRelations *int64 `json:"supply_relations,omitempty"`
		}{Revisions: p.Total}
		if !component {
			rows, err := r.SupplyModels.List(ctx, assetQ("device_model_id", m.ID))
			if err != nil {
				return nil, err
			}
			out.SupplyRelations = new(rows.Total)
		}
		return out, nil
	case "update":
		edit, e := assetDecode[assetEdit](c.Body)
		if e != nil {
			return nil, e
		}
		if e = assetVersion(m.Version, edit.ExpectedVersion); e != nil {
			return nil, e
		}
		in, e := assetDecode[catalogNameInput](edit.Data)
		if e != nil {
			return nil, e
		}
		if e = assetText(in.Name, 128, true); e != nil {
			return nil, e
		}
		if e = assetText(in.Description, 1024, false); e != nil {
			return nil, e
		}
		if e = setBrocadeModel(m, in.BrocadeModel); e != nil {
			return nil, e
		}
		m.Name = strings.TrimSpace(in.Name)
		m.Description = in.Description
		m.Version++
		return m, models.Save(ctx, m)
	case "status", "delete":
		in, e := assetCommandInput(c)
		if e != nil {
			return nil, e
		}
		if e = assetVersion(m.Version, in.ExpectedVersion); e != nil {
			return nil, e
		}
		if op == "delete" {
			p, e := revs.List(ctx, assetQ("model_id", m.ID))
			if e != nil {
				return nil, e
			}
			if p.Total > 0 {
				return nil, assetErr("RESOURCE_REFERENCED", "请先处理模型版本")
			}
			if !component {
				supply, err := r.SupplyModels.List(ctx, assetQ("device_model_id", m.ID))
				if err != nil {
					return nil, err
				}
				if supply.Total > 0 {
					return nil, assetErr("RESOURCE_REFERENCED", "型号已有供货关系，请停用型号")
				}
				rows, err := r.ModelCompatibilitys.List(ctx, assetQ("device_model_id", m.ID))
				if err != nil {
					return nil, err
				}
				if rows.Total > 0 {
					return nil, assetErr("RESOURCE_REFERENCED", "型号已有兼容记录，请停用型号")
				}
			}
			return struct {
				Deleted bool `json:"deleted"`
			}{true}, models.Delete(ctx, m.ID)
		}
		if in.Status != 1 && in.Status != 2 {
			return nil, assetErr("VALIDATION_FAILED", "状态无效")
		}
		m.Status = in.Status
		m.Version++
		return m, models.Save(ctx, m)
	case "revisions.list":
		q, e := assetPage(c)
		if e != nil {
			return nil, e
		}
		q.Filters = []domain.AssetFilter{{Field: "model_id", Value: m.ID}}
		if v := c.Query["state"]; v != "" {
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "state", Value: v})
		}
		if component {
			return revs.List(ctx, q)
		}
		return listDeviceRevisions(ctx, r, c, *m, q)
	case "revisions.create":
		in, e := assetDecode[struct {
			FromRevisionID *uuid.UUID `json:"from_revision_id"`
		}](c.Body)
		if e != nil {
			return nil, e
		}
		all, e := assetAll(ctx, revs, "model_id", m.ID)
		if e != nil {
			return nil, e
		}
		next := m.LastRevisionNo + 1
		for _, v := range all {
			next = max(next, v.RevisionNo+1)
		}
		v := domain.CatalogRevision{PortTemplates: datatypes.NewJSONType([]domain.PortTemplate{}), ModelID: m.ID, RevisionNo: next, State: "draft"}
		v.Status = domain.StatusEnabled
		if !component {
			v.Name = "配置 " + strconv.Itoa(next)
		}
		if component {
			v.Spec = datatypes.NewJSONType(domain.AssetSpec{SchemaVersion: 1})
			v.TrackingMode = "individual"
			v.Unit = "piece"
		}
		var copyView *revisionView
		if in.FromRevisionID != nil {
			src, e := revs.Get(ctx, *in.FromRevisionID, false)
			if e != nil {
				return nil, e
			}
			if src.ModelID != m.ID {
				return nil, assetErr("RESOURCE_NOT_FOUND", "版本不属于该型号")
			}
			details, e := revisionDetails(ctx, r, *src, component)
			if e != nil {
				return nil, e
			}
			copyView = &details
			v.TrackingMode = src.TrackingMode
			v.Unit = src.Unit

			v.Description = src.Description

			v.Spec = src.Spec
			v.PortTemplates = src.PortTemplates
		}
		if e = revs.Create(ctx, &v); e != nil {
			return nil, e
		}
		m.LastRevisionNo = next
		m.Version++
		if e = models.Save(ctx, m); e != nil {
			return nil, e
		}
		if copyView != nil && !component {
			if e = copyTemplates(ctx, r, v.ID, *copyView); e != nil {
				return nil, e
			}
		}
		return revisionDetails(ctx, r, v, component)
	}
	v, e := revs.Get(ctx, c.ChildID, !assetReadOperation(c.Operation))
	if e != nil {
		return nil, e
	}
	if v.ModelID != m.ID {
		return nil, assetErr("RESOURCE_NOT_FOUND", "版本不属于该型号")
	}
	if op == "revisions.get" {
		return revisionDetails(ctx, r, *v, component)
	}
	if !component {
		switch op {
		case "revisions.status":
			return setDeviceRevisionStatus(ctx, r, c, v)
		case "revisions.compatible.list":
			return listCompatibleComponents(ctx, r, c, *v)
		}
	}
	if v.State != "draft" {
		return nil, assetErr("IMMUTABLE_RECORD", "已发布版本不能修改")
	}
	if op == "revisions.update" {
		edit, e := assetDecode[assetEdit](c.Body)
		if e != nil {
			return nil, e
		}
		if e = assetVersion(v.Version, edit.ExpectedVersion); e != nil {
			return nil, e
		}
		in, e := assetDecode[revisionInput](edit.Data)
		if e != nil {
			return nil, e
		}
		if in.PortTemplates != nil {
			v.PortTemplates = datatypes.NewJSONType(in.PortTemplates)
		}
		if component {
			if in.Spec == nil || in.TrackingMode != "individual" || in.Unit != "piece" || len(in.StandardComponents) > 0 || in.Name != nil || in.Description != nil {
				return nil, assetErr("VALIDATION_FAILED", "组件版本仅支持逐件规格")
			}
			if e = validateAssetSpec(*in.Spec, m.Kind, true); e != nil {
				return nil, e
			}
			v.TrackingMode = in.TrackingMode
			v.Unit = in.Unit
			v.Spec = datatypes.NewJSONType(*in.Spec)
		} else {
			if in.Spec != nil || in.TrackingMode != "" || in.Unit != "" {
				return nil, assetErr("VALIDATION_FAILED", "形态与规格请在设备型号中维护")
			}
			if in.Name != nil {
				v.Name = strings.TrimSpace(*in.Name)
			}
			if in.Description != nil {
				v.Description = *in.Description
			}
			if e = assetText(v.Name, 128, true); e != nil {
				return nil, e
			}
			if e = assetText(v.Description, 1024, false); e != nil {
				return nil, e
			}

		}
		if e = validatePortTemplates(v.PortTemplates.Data(), m.Kind, component, v.Spec.Data()); e != nil {
			return nil, e
		}
		if !component {
			if e = replaceTemplates(ctx, r, v.ID, in); e != nil {
				return nil, e
			}
		}
		v.Version++
		if e = revs.Save(ctx, v); e != nil {
			return nil, e
		}
		return revisionDetails(ctx, r, *v, component)
	}
	in, e := assetCommandInput(c)
	if e != nil {
		return nil, e
	}
	if e = assetVersion(v.Version, in.ExpectedVersion); e != nil {
		return nil, e
	}
	if op == "revisions.delete" {
		if !component {
			if e = clearTemplates(ctx, r, v.ID); e != nil {
				return nil, e
			}
		}
		return struct {
			Deleted bool `json:"deleted"`
		}{true}, revs.Delete(ctx, v.ID)
	}
	if op != "revisions.publish" {
		return nil, assetErr("RESOURCE_NOT_FOUND", "未知模型操作")
	}
	if m.Status != 1 {
		return nil, assetErr("REFERENCE_DISABLED", "型号已停用")
	}
	if e = assetCompany(ctx, r, m.ManufacturerID, 1); e != nil {
		return nil, e
	}
	if e = validatePortTemplates(v.PortTemplates.Data(), m.Kind, component, v.Spec.Data()); e != nil {
		return nil, e
	}
	if component {
		if e = validateAssetSpec(v.Spec.Data(), m.Kind, true); e != nil {
			return nil, e
		}
	} else {
		if m.PhysicalSpec == nil {
			return nil, assetErr("VALIDATION_FAILED", "请先保存设备型号的形态与规格")
		}
		details, e := revisionDetails(ctx, r, *v, false)
		if e != nil {
			return nil, e
		}
		for _, b := range details.StandardComponents {
			if _, _, e = catalogPublished(ctx, r, b.PartModelRevisionID, true); e != nil {
				return nil, e
			}
			if e = componentCompatible(ctx, r, v.ID, b.PartModelRevisionID); e != nil {
				return nil, e
			}
		}
	}
	v.State = "published"
	v.PublishedAt = new(time.Now().UTC())
	v.PublishedBy = &c.ActorID
	v.Version++
	if e = revs.Save(ctx, v); e != nil {
		return nil, e
	}
	return revisionDetails(ctx, r, *v, component)
}

var componentKinds = []string{"cpu", "memory", "disk", "nic", "hba", "power_supply", "fan", "controller", "optical_module", "other"}
var deviceCategories = []string{"server", "storage", "fc_switch", "network_switch", "other"}
var specFields = map[string][]string{
	"memory": {"capacity_bytes", "memory_generation", "speed_mt_s", "ecc"}, "disk": {"capacity_bytes", "interface", "media_type", "form_factor"}, "cpu": {"socket", "cores", "threads", "base_frequency_mhz"}, "nic": {"protocol", "port_count", "speed_mbps", "interface"}, "hba": {"protocol", "port_count", "speed_mbps", "interface"}, "power_supply": {"rated_power_w", "input_type"}, "fan": {"form_factor", "rated_power_w"}, "controller": {"interface", "cache_bytes", "has_nonvolatile_cache"}, "optical_module": {"protocol", "connector", "speed_mbps", "wavelength_nm"}, "other": {"description"}, "device": {"width_mm", "depth_mm", "weight_kg", "description"},
}

func validateAssetSpec(in domain.AssetSpec, kind string, component bool) error {
	if in.SchemaVersion != 1 {
		return assetErr("VALIDATION_FAILED", "不支持的规格结构版本")
	}
	if !component {
		kind = "device"
	}
	fields := specFields[kind]
	v := reflect.ValueOf(in)
	typ := v.Type()
	for i := 1; i < v.NumField(); i++ {
		f := v.Field(i)
		if f.IsNil() {
			continue
		}
		name := strings.Split(typ.Field(i).Tag.Get("json"), ",")[0]
		if !slices.Contains(fields, name) {
			return assetErr("VALIDATION_FAILED", "规格字段不适用于该型号类别")
		}
		x := f.Elem()
		switch x.Kind() {
		case reflect.String:
			if len(x.String()) > 1024 || strings.TrimSpace(x.String()) == "" {
				return assetErr("VALIDATION_FAILED", "规格文本无效")
			}
		case reflect.Int, reflect.Int64:
			if x.Int() < 0 || x.Int() == 0 && name != "cache_bytes" || x.Int() > 9007199254740991 {
				return assetErr("VALIDATION_FAILED", "规格数值无效")
			}
		case reflect.Float64:
			if x.Float() <= 0 {
				return assetErr("VALIDATION_FAILED", "规格数值无效")
			}
		}
	}
	if kind == "memory" && (in.CapacityBytes == nil || in.MemoryGeneration == nil || !slices.Contains([]string{"DDR3", "DDR4", "DDR5"}, *in.MemoryGeneration) || in.SpeedMTS == nil) {
		return assetErr("VALIDATION_FAILED", "内存容量、代际和速率必填")
	}
	if kind == "disk" && (in.CapacityBytes == nil || in.Interface == nil || in.MediaType == nil || !slices.Contains([]string{"SATA", "SAS", "NVMe"}, *in.Interface) || !slices.Contains([]string{"HDD", "SSD"}, *in.MediaType)) {
		return assetErr("VALIDATION_FAILED", "硬盘容量、接口和介质类型必填")
	}
	if in.Cores != nil && in.Threads != nil && *in.Threads < *in.Cores {
		return assetErr("VALIDATION_FAILED", "线程数不能小于核心数")
	}
	return nil
}
func clearAssetChildren[T any](ctx context.Context, repo domain.AssetRepository[T], field string, id uuid.UUID, getID func(T) uuid.UUID) error {
	rows, e := assetAll(ctx, repo, field, id)
	if e != nil {
		return e
	}
	for _, row := range rows {
		if e = repo.Delete(ctx, getID(row)); e != nil {
			return e
		}
	}
	return nil
}
func clearTemplates(ctx context.Context, r domain.ReceivingRepositories, id uuid.UUID) error {
	if e := clearAssetChildren(ctx, r.ModelComponents, "revision_id", id, func(v domain.ModelComponent) uuid.UUID { return v.ID }); e != nil {
		return e
	}
	return nil
}
func replaceTemplates(ctx context.Context, r domain.ReceivingRepositories, id uuid.UUID, in revisionInput) error {
	if len(in.StandardComponents) > 4096 {
		return assetErr("LIMIT_EXCEEDED", "模板超过 4096 项")
	}
	// ID ownership is checked before deletion, so foreign IDs cannot be moved.
	old, e := r.CatalogRevisions.Get(ctx, id, false)
	if e != nil {
		return e
	}
	view, e := revisionDetails(ctx, r, *old, false)
	if e != nil {
		return e
	}
	owned := map[uuid.UUID]string{}
	for _, v := range view.StandardComponents {
		owned[v.ID] = "component"
	}
	checkID := func(id uuid.UUID, kind string) error {
		if id != uuid.Nil && owned[id] != kind {
			return assetErr("RESOURCE_NOT_FOUND", "子项不属于该版本")
		}
		return nil
	}
	for _, v := range in.StandardComponents {
		if e = checkID(v.ID, "component"); e != nil {
			return e
		}
	}
	if e = clearTemplates(ctx, r, id); e != nil {
		return e
	}
	totalComponents := 0
	for _, v := range in.StandardComponents {
		totalComponents += v.Quantity
		if totalComponents > 4096 {
			return assetErr("LIMIT_EXCEEDED", "标配组件总数超过 4096 件")
		}
		if v.Quantity < 1 || v.Quantity > 512 {
			return assetErr("VALIDATION_FAILED", "标配组件数量无效")
		}
		if e = componentCompatible(ctx, r, id, v.PartModelRevisionID); e != nil {
			return e
		}
		row := domain.ModelComponent{RevisionID: id, PartModelRevisionID: v.PartModelRevisionID, Quantity: v.Quantity, Required: v.Required}
		row.ID = v.ID
		if e = r.ModelComponents.Create(ctx, &row); e != nil {
			return e
		}
	}
	return nil
}
func copyTemplates(ctx context.Context, r domain.ReceivingRepositories, id uuid.UUID, v revisionView) error {
	in := revisionInput{}
	for _, x := range v.StandardComponents {
		in.StandardComponents = append(in.StandardComponents, standardInput{PartModelRevisionID: x.PartModelRevisionID, Quantity: x.Quantity, Required: x.Required})
	}
	return replaceTemplates(ctx, r, id, in)
}
func componentCompatible(ctx context.Context, r domain.ReceivingRepositories, deviceRev, partRev uuid.UUID) error {
	if _, _, err := catalogPublished(ctx, r, partRev, true); err != nil {
		return err
	}
	revision, err := r.CatalogRevisions.Get(ctx, deviceRev, false)
	if err != nil {
		return err
	}
	q := assetQ("device_model_id", revision.ModelID)
	q.Filters = append(q.Filters, domain.AssetFilter{Field: "part_model_revision_id", Value: partRev})
	rows, err := r.ModelCompatibilitys.List(ctx, q)
	if err != nil {
		return err
	}
	if len(rows.Items) == 1 && rows.Items[0].Status == "confirmed" {
		return nil
	}
	return assetErr("INCOMPATIBLE_COMPONENT", "缺少已确认的组件兼容关系")
}
