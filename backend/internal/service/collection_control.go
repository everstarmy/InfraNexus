package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"

	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type collectionControl struct {
	repo domain.CollectionControlRepository
}

func NewCollectionControlService(repo domain.CollectionControlRepository) domain.CollectionControlService {
	return &collectionControl{repo}
}

func (s *collectionControl) Catalog(ctx context.Context) (domain.CollectionCatalog, error) {
	return s.repo.Catalog(ctx)
}

func (s *collectionControl) BindModel(ctx context.Context, actor uuid.UUID, b domain.ModelBinding) error {
	if actor == uuid.Nil || b.ModelID == uuid.Nil || b.AdapterID == uuid.Nil || b.Version < 0 {
		return apperr.ErrParamInvalid
	}
	return s.repo.BindModel(ctx, actor, b)
}

func validateIDs(ids []uuid.UUID) error {
	if len(ids) == 0 || len(ids) > 500 {
		return apperr.ErrParamInvalid
	}
	seen := map[uuid.UUID]bool{}
	for _, id := range ids {
		if id == uuid.Nil || seen[id] {
			return apperr.ErrParamInvalid
		}
		seen[id] = true
	}
	return nil
}

func (s *collectionControl) Devices(ctx context.Context, ids []uuid.UUID) ([]domain.CollectionDevice, error) {
	if err := validateIDs(ids); err != nil {
		return nil, err
	}
	rows, err := s.repo.Devices(ctx, ids)
	if err != nil {
		return nil, err
	}
	if len(rows) != len(ids) {
		return nil, apperr.ErrResourceConflict
	}
	for i := range rows {
		rows[i].Block = collectionBlock(rows[i])
	}
	return rows, nil
}

func collectionBlock(d domain.CollectionDevice) string {
	switch {
	case d.Targets > 1:
		return "共享入口，需核对全部关联设备"
	case d.Enabled && d.PauseOrderID != nil:
		return "工单执行中，采集暂停"
	case d.Adapter == "":
		return "型号未适配"
	case len(d.AddressIDs) == 0:
		return "未选择管理地址"
	case d.Credential == "":
		return "凭据不可用"
	case d.CredentialKind == "token":
		return "当前适配器需要密码凭据"
	case d.Node == "":
		return "采集节点不可用"
	}
	seen := map[uuid.UUID]bool{}
	for _, id := range d.AddressIDs {
		if seen[id] || !slices.ContainsFunc(d.Addresses, func(ip domain.CollectionIP) bool { return ip.ID == id }) {
			return "管理地址重复或已失效"
		}
		seen[id] = true
	}
	if d.NodeKind == "satellite" && !withinNetworks(d) {
		return "管理地址超出卫星授权网段"
	}
	if d.Enabled && d.Lifecycle != domain.DeviceInService && d.Lifecycle != "pre_offline" {
		return "设备当前生命周期不允许启用"
	}
	return ""
}

func prepareDevice(d *domain.CollectionDevice, edit domain.CollectionEdit, in domain.CollectionBatch, c domain.CollectionCatalog) {
	if edit.Version != d.Version {
		d.Block = "配置已变更，请刷新"
		return
	}
	if d.Targets > 1 {
		if in.Enabled != nil && !*in.Enabled && in.CredentialID == nil && in.NodeID == nil && in.Failback == "" && len(edit.AddressIDs) == 0 {
			d.Enabled = false
			return
		}
		d.Block = collectionBlock(*d)
		return
	}
	if in.NodeID != nil {
		d.NodeID = *in.NodeID
	}
	if in.CredentialID != nil {
		d.CredentialID = *in.CredentialID
	}
	if in.Enabled != nil {
		d.Enabled = *in.Enabled
	}
	if len(edit.AddressIDs) > 0 {
		d.AddressIDs = edit.AddressIDs
	}
	if in.Failback != "" {
		d.Failback = in.Failback
		d.DelaySeconds = in.DelaySeconds
	}
	if d.Failback == "" {
		d.Failback = "sticky"
	}
	d.Node, d.Credential = "", ""
	for _, n := range c.Nodes {
		if d.NodeID == n.ID || in.NodeID == nil && d.NodeID == uuid.Nil && n.Kind == "center" {
			d.NodeID = n.ID
			d.Node = n.Name
			d.NodeVersion = n.Version
			d.NodeKind = n.Kind
			d.SatelliteNetworks = n.Networks
		}
	}
	for _, cr := range c.Credentials {
		if cr.ID == d.CredentialID {
			d.Credential = cr.Name
			d.CredentialKind = cr.Kind
			d.CredentialVersion = cr.Version
		}
	}
	// Stopping must remain possible after a credential or IP has been withdrawn.
	if in.Enabled != nil && !*in.Enabled && d.Version > 0 && in.NodeID == nil && in.CredentialID == nil && len(edit.AddressIDs) == 0 && in.Failback == "" {
		return
	}
	d.Block = collectionBlock(*d)
}

func (s *collectionControl) Configure(ctx context.Context, actor uuid.UUID, in domain.CollectionBatch, commit bool) (domain.CollectionPlan, error) {
	var out domain.CollectionPlan
	if actor == uuid.Nil || !slices.Contains([]string{"", "sticky", "immediate", "delayed"}, in.Failback) || (in.Failback == "delayed") != (in.DelaySeconds != nil) || in.DelaySeconds != nil && (*in.DelaySeconds <= 0 || *in.DelaySeconds > 86400) {
		return out, apperr.ErrParamInvalid
	}
	ids := make([]uuid.UUID, 0, len(in.Devices))
	edits := map[uuid.UUID]domain.CollectionEdit{}
	for _, edit := range in.Devices {
		if len(edit.AddressIDs) == 0 && in.NodeID == nil && in.CredentialID == nil && in.Enabled == nil && in.Failback == "" {
			return out, apperr.ErrParamInvalid
		}
		ids = append(ids, edit.DeviceID)
		edits[edit.DeviceID] = edit
	}
	if err := validateIDs(ids); err != nil {
		return out, err
	}
	run := func(repo domain.CollectionControlRepository) error {
		catalog, err := repo.Catalog(ctx)
		if err != nil {
			return err
		}
		rows, err := repo.Devices(ctx, ids)
		if err != nil {
			return err
		}
		if len(rows) != len(ids) {
			return apperr.ErrResourceConflict
		}
		// Include the observed state as well as the desired patch. Recheck under
		// locks so a changed allocation, binding or credential invalidates preview.
		token := in.Preview
		in.Preview = ""
		h := sha256.New()
		enc := json.NewEncoder(h)
		for _, value := range []any{actor, rows, in} {
			if err = enc.Encode(value); err != nil {
				return err
			}
		}
		out.Ready = true
		for i := range rows {
			d := &rows[i]
			prepareDevice(d, edits[d.DeviceID], in, catalog)
			if d.Block != "" {
				out.Ready = false
			}
		}
		if err = enc.Encode(rows); err != nil {
			return err
		}
		out.Items = rows
		out.Preview = hex.EncodeToString(h.Sum(nil))
		if !commit {
			return nil
		}
		if !out.Ready || out.Preview != token {
			return apperr.ErrResourceConflict.WithMessage("采集预览已失效或存在阻断，请刷新后重新预览")
		}
		for _, d := range rows {
			if err = repo.Save(ctx, actor, d, len(edits[d.DeviceID].AddressIDs) > 0); err != nil {
				return err
			}
		}
		out.Items, err = repo.Devices(ctx, ids)
		out.Preview = ""
		return err
	}
	var err error
	if commit {
		err = s.repo.Transaction(ctx, run)
	} else {
		err = run(s.repo)
	}
	if err != nil {
		return domain.CollectionPlan{}, err
	}
	return out, nil
}
