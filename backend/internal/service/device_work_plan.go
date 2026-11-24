package service

import (
	"context"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

func isWorkOrderKind(kind string) bool {
	switch kind {
	case domain.WorkOrderMount, domain.WorkOrderManagementIP, domain.WorkOrderConfiguration, domain.WorkOrderWarranty, domain.WorkOrderOffboard:
		return true
	}
	return false
}

func (s *mountService) authorizeWorkCommand(ctx context.Context, command domain.MountCommand) error {
	if command.CanChange {
		return nil
	}
	kind := command.Kind
	if command.Action != "create" {
		order, err := s.repo.Order(ctx, command.OrderID)
		if err != nil {
			return err
		}
		kind = order.Kind
	}
	if kind != "" && kind != domain.WorkOrderMount {
		return coreerrors.ErrPermissionDenied
	}
	return nil
}

func workEligible(kind, state string) bool {
	if kind == domain.WorkOrderManagementIP || kind == domain.WorkOrderOffboard {
		return state == domain.DeviceInService
	}
	return state == domain.DeviceInService || state == domain.DeviceInStock
}

func (s *mountService) saveWorkDraft(ctx context.Context, order *domain.MountOrder, input domain.MountChange) error {
	if len(input.Items) < 1 || len(input.Items) > domain.MountOrderLimit {
		return coreerrors.ErrParamInvalid.WithMessage("请选择 1 至 100 台服务器")
	}
	var options domain.WorkOrderOptions
	if input.Options != nil {
		options = *input.Options
	}
	if options.Warranty != nil {
		if order.Kind != domain.WorkOrderWarranty {
			return coreerrors.ErrParamInvalid.WithMessage("维保参数只能用于维保工单")
		}
		if err := applyWarranty(new(domain.ArrivalLine), options.Warranty); err != nil {
			return err
		}
	}
	if options.Destination != nil && order.Kind != domain.WorkOrderConfiguration && order.Kind != domain.WorkOrderOffboard {
		return coreerrors.ErrParamInvalid.WithMessage("此工单不需要目标库房")
	}
	ids := make([]uuid.UUID, 0, len(input.Items))
	devices := make(map[uuid.UUID]bool, len(input.Items))
	for _, item := range input.Items {
		if item.DeviceID == uuid.Nil || devices[item.DeviceID] {
			return coreerrors.ErrParamInvalid.WithMessage("服务器重复或无效")
		}
		devices[item.DeviceID] = true
		ids = append(ids, item.DeviceID)
	}
	r := s.repo.AssetRecords(ctx)
	info, err := r.DeviceLedger.Info(ctx, ids)
	if err != nil {
		return err
	}
	plan := make([]domain.MountPlanItem, 0, len(input.Items))
	parts := make(map[uuid.UUID]bool)
	for _, target := range input.Items {
		d, err := r.AssetDevices.Get(ctx, target.DeviceID, false)
		if err != nil {
			return err
		}
		current := info[d.ID]
		if current.Category != "server" || !workEligible(order.Kind, d.LifecycleState) {
			return mountStateError(d.AssetCode + " 的设备类型或当前状态不适用于本工单")
		}
		if err := normalizeWorkTarget(&target, order.Kind, parts); err != nil {
			return err
		}
		target.RackID = current.CurrentRackID
		target.StartUnit = 0
		if current.CurrentStartUnit != nil {
			target.StartUnit = *current.CurrentStartUnit
		}
		height := 0
		if current.MountedHeightU != nil {
			height = *current.MountedHeightU
		}
		plan = append(plan, domain.MountPlanItem{
			MountTarget: target, AssetCode: d.AssetCode, SerialNumber: d.SerialNumber, ModelName: current.ModelName,
			SourceLocation: current.LocationPath, SourceCustodyID: d.CurrentCustodyLocationID, RackPath: current.LocationPath,
			HeightU: height, DeviceVersion: d.Version, ConfigurationVersion: d.ConfigurationVersion,
		})
	}
	order.ItemCount = len(plan)
	labels, err := s.repo.WorkPartLabels(ctx, slices.Collect(maps.Keys(parts)))
	if err != nil {
		return err
	}
	for _, item := range plan {
		for i, part := range item.Parts {
			label := labels[part.PartID]
			if label == "" {
				return domain.ErrManagedNotFound
			}
			item.Parts[i].Label = label
		}
	}
	if options.Destination != nil {
		if err := validateWorkDestination(ctx, r, options.Destination); err != nil {
			return err
		}
		warehouse, err := r.Warehouses.Get(ctx, options.Destination.WarehouseID, false)
		if err != nil {
			return err
		}
		options.Destination.Path = warehouse.Name
		if options.Destination.BinID != nil {
			bin, err := r.Bins.Get(ctx, *options.Destination.BinID, false)
			if err != nil {
				return err
			}
			shelf, err := r.Shelves.Get(ctx, bin.ShelfID, false)
			if err != nil {
				return err
			}
			options.Destination.Path = strings.Join([]string{warehouse.Name, shelf.Name, bin.Name}, " / ")
		}
	}
	order.Plan = datatypes.NewJSONType(plan)
	order.Options = datatypes.NewJSONType(options)
	return nil
}

func normalizeWorkTarget(target *domain.MountTarget, kind string, seen map[uuid.UUID]bool) error {
	if target.Addresses == nil {
		target.Addresses = []domain.MountAddressPlan{}
	}
	if (kind != domain.WorkOrderManagementIP && len(target.Addresses) != 0) || len(target.Addresses) > 2 ||
		(kind != domain.WorkOrderConfiguration && len(target.Parts) != 0) {
		return coreerrors.ErrParamInvalid.WithMessage("设备变更参数与工单类型不匹配")
	}
	for i, ip := range target.Addresses {
		ip.Address, ip.Port = strings.TrimSpace(ip.Address), strings.TrimSpace(ip.Port)
		if !isMountManagement(ip.Role) || ip.SubnetID == uuid.Nil || ip.Address == "" || len(ip.Address) > 15 || utf8.RuneCountInString(ip.Port) > 64 {
			return coreerrors.ErrParamInvalid.WithMessage("请输入有效的管理 IP、地址用途和端口")
		}
		target.Addresses[i] = ip
	}
	for i, part := range target.Parts {
		if part.PartID == uuid.Nil || seen[part.PartID] || (part.Operation != "install" && part.Operation != "remove") {
			return coreerrors.ErrParamInvalid.WithMessage("组件重复或操作类型无效")
		}
		seen[part.PartID] = true
		if part.SlotKey != nil {
			slot := strings.TrimSpace(*part.SlotKey)
			if utf8.RuneCountInString(slot) > 64 || strings.ContainsRune(slot, 0) || part.Operation == "remove" {
				return coreerrors.ErrParamInvalid.WithMessage("安装槽位最多 64 个字符")
			}
			part.SlotKey = nil
			if slot != "" {
				part.SlotKey = &slot
			}
		}
		target.Parts[i] = part
	}
	return nil
}

func (s *mountService) validateWorkPlan(ctx context.Context, order *domain.MountOrder, reserved bool) ([]mountIP, error) {
	r := s.repo.AssetRecords(ctx)
	options := order.Options.Data()
	if order.Kind == domain.WorkOrderWarranty && (options.Warranty == nil || options.Warranty.StartDate == nil && options.Warranty.Months == 0) {
		return nil, coreerrors.ErrParamInvalid.WithMessage("请选择维保起止日期或起算月数")
	}
	if order.Kind == domain.WorkOrderOffboard && options.Destination == nil {
		return nil, coreerrors.ErrParamInvalid.WithMessage("请选择入库位置")
	}
	if err := validateWorkDestination(ctx, r, options.Destination); err != nil {
		return nil, err
	}
	rackIDs := make([]uuid.UUID, 0, order.ItemCount)
	for _, item := range order.Plan.Data() {
		d, err := r.AssetDevices.Get(ctx, item.DeviceID, false)
		if err != nil {
			return nil, err
		}
		if !workEligible(order.Kind, d.LifecycleState) || d.Version != item.DeviceVersion ||
			(order.Kind == domain.WorkOrderConfiguration && item.ConfigurationVersion != d.ConfigurationVersion) {
			return nil, mountStateError(item.AssetCode + " 的状态或配置已变化，请重新保存计划")
		}
		switch order.Kind {
		case domain.WorkOrderManagementIP:
			if item.RackID == nil || len(item.Addresses) == 0 {
				return nil, mountStateError(item.AssetCode + " 需要已登记的机位和新管理地址")
			}
			rackIDs = append(rackIDs, *item.RackID)
		case domain.WorkOrderConfiguration:
			if _, err := checkWorkParts(ctx, r, d, item, options.Destination != nil); err != nil {
				return nil, err
			}
		}
	}
	var owned domain.MountAllocationSet
	if reserved {
		var err error
		owned, err = s.repo.Owned(ctx, order.ID)
		if err != nil {
			return nil, err
		}
		if len(owned.Claims) != order.ItemCount {
			return nil, mountStateError("工单设备锁定已失效")
		}
	}
	if order.Kind != domain.WorkOrderManagementIP {
		return nil, nil
	}
	racks, err := s.planRacks(ctx, rackIDs)
	if err != nil {
		return nil, err
	}
	ips, issues, err := s.checkMountIPs(ctx, order, racks, owned.IPs, reserved)
	if err != nil {
		return nil, err
	}
	if len(issues) > 0 {
		return nil, coreerrors.ErrResourceConflict.WithMessage("计划管理地址有待处理的冲突").WithData(map[string]any{"issues": issues})
	}
	if reserved && len(owned.IPs) != len(ips) {
		return nil, mountStateError("地址预占与计划不一致")
	}
	return ips, nil
}

func validateWorkDestination(ctx context.Context, r domain.ReceivingRepositories, location *domain.AssetLocation) error {
	if location == nil {
		return nil
	}
	w, err := r.Warehouses.Get(ctx, location.WarehouseID, false)
	if err != nil {
		return err
	}
	if w.Status != domain.StatusEnabled {
		return mountStateError("目标库房已停用")
	}
	if location.BinID == nil {
		return nil
	}
	b, err := r.Bins.Get(ctx, *location.BinID, false)
	if err != nil {
		return err
	}
	shelf, err := r.Shelves.Get(ctx, b.ShelfID, false)
	if err != nil {
		return err
	}
	if b.Status != domain.StatusEnabled || shelf.Status != domain.StatusEnabled || shelf.WarehouseID != w.ID {
		return mountStateError("目标库位不属于所选库房或已停用")
	}
	return nil
}

func (s *mountService) previewWork(ctx context.Context, order *domain.MountOrder) ([]domain.MountIssue, error) {
	switch order.State {
	case domain.MountDraft, domain.MountSubmitted, domain.MountApproved:
		_, err := s.validateWorkPlan(ctx, order, order.State == domain.MountApproved)
		return []domain.MountIssue{}, err
	case domain.MountExecuting, domain.MountAcceptancePending:
		_, err := s.requireFacts(ctx, order, workCompletionOutcome(order.Kind))
		return []domain.MountIssue{}, err
	default:
		return nil, mountStateError("当前工单已结束")
	}
}
