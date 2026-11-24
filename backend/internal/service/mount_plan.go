package service

import (
	"context"
	"fmt"
	"net/netip"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

const maxDeviceMountAddresses = 8

func (s *mountService) draftPlan(ctx context.Context, targets []domain.MountTarget) ([]domain.MountPlanItem, error) {
	if len(targets) < 1 || len(targets) > domain.MountOrderLimit {
		return nil, coreerrors.ErrParamInvalid.WithMessage(fmt.Sprintf("每张上架工单须包含 1 至 %d 台设备", domain.MountOrderLimit))
	}
	ids := make([]uuid.UUID, 0, len(targets))
	rackIDs := make([]uuid.UUID, 0, len(targets))
	seen := make(map[uuid.UUID]bool, len(targets))
	for _, target := range targets {
		if target.DeviceID == uuid.Nil || seen[target.DeviceID] {
			return nil, coreerrors.ErrParamInvalid.WithMessage("设备 ID 无效或重复")
		}
		if len(target.Parts) > 0 {
			return nil, coreerrors.ErrParamInvalid.WithMessage("组件拆装须使用主机配置调整工单")
		}
		if target.StartUnit < 0 || target.StartUnit > 100 || target.RackID != nil && *target.RackID == uuid.Nil ||
			len(target.Addresses) > maxDeviceMountAddresses {
			return nil, coreerrors.ErrParamInvalid.WithMessage("机柜、U 位或设备地址数量无效")
		}
		seen[target.DeviceID] = true
		ids = append(ids, target.DeviceID)
		if target.RackID != nil {
			rackIDs = append(rackIDs, *target.RackID)
		}
	}
	devices, err := s.planDevices(ctx, ids)
	if err != nil {
		return nil, err
	}
	racks, err := s.planRacks(ctx, rackIDs)
	if err != nil {
		return nil, err
	}
	out := make([]domain.MountPlanItem, 0, len(targets))
	for _, target := range targets {
		device, ok := devices[target.DeviceID]
		if !ok {
			return nil, coreerrors.ErrParamInvalid.WithMessage("所选设备不存在")
		}
		if device.MountingType != "rack" || device.HeightU < 1 || device.HeightU > 100 {
			return nil, coreerrors.ErrParamInvalid.WithMessage("设备 " + device.AssetCode + " 缺少有效的机架式规格")
		}
		item := domain.MountPlanItem{MountTarget: target, AssetCode: device.AssetCode, SerialNumber: device.SerialNumber,
			ModelName: device.ModelName, SourceLocation: device.LocationPath, SourceCustodyID: device.CustodyID, HeightU: device.HeightU}
		if target.RackID != nil {
			item.RackPath = racks[*target.RackID].Path
		}
		item.Addresses = make([]domain.MountAddressPlan, 0, len(target.Addresses))
		for _, planned := range target.Addresses {
			addr, err := netip.ParseAddr(strings.TrimSpace(planned.Address))
			if err != nil || !addr.Is4() || planned.SubnetID == uuid.Nil {
				return nil, coreerrors.ErrParamInvalid.WithMessage("设备 " + device.AssetCode + " 的子网或 IPv4 地址无效")
			}
			planned.Address, planned.Port, planned.SubnetName = addr.String(), strings.TrimSpace(planned.Port), ""
			if !validMountRole(planned.Role) || utf8.RuneCountInString(planned.Port) > 64 {
				return nil, coreerrors.ErrParamInvalid.WithMessage("设备 " + device.AssetCode + " 的地址用途或端口无效")
			}
			item.Addresses = append(item.Addresses, planned)
		}
		out = append(out, item)
	}
	return out, nil
}

func validMountRole(role string) bool {
	switch role {
	case "primary_management", "backup_management", "business", "heartbeat":
		return true
	default:
		return false
	}
}

func isMountManagement(role string) bool {
	return role == "primary_management" || role == "backup_management"
}

func usableMountSubnet(role, usage string) bool {
	if isMountManagement(role) {
		return usage == "bmc" || usage == "storage_management" || usage == "business_management"
	}
	switch role {
	case "business":
		return usage == "production" || usage == "other"
	case "heartbeat":
		return usage == "heartbeat"
	default:
		return false
	}
}

func (s *mountService) planDevices(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.MountDeviceOption, error) {
	devices, _, err := s.repo.Devices(ctx, ids, domain.ManagedQuery{})
	out := make(map[uuid.UUID]domain.MountDeviceOption, len(devices))
	for _, device := range devices {
		out[device.DeviceID] = device
	}
	return out, err
}

func (s *mountService) planRacks(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.MountRackOption, error) {
	out := make(map[uuid.UUID]domain.MountRackOption, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	rows, _, err := s.repo.Racks(ctx, ids, domain.ManagedQuery{})
	for _, rack := range rows {
		out[rack.ID] = rack
	}
	return out, err
}

type mountSlot struct {
	Rack uuid.UUID
	Unit int
}

type mountIPKey struct {
	NetworkScope uuid.UUID
	Number       int64
}

type mountIP struct {
	Row        *domain.IPAddress
	Subnet     domain.Subnet
	Number     int64
	Allocation domain.MountIPAllocation
}

type mountPlanCheck struct {
	Resources domain.MountAllocationSet
	IPs       []mountIP
	Items     []domain.MountPlanItem
}

func (s *mountService) checkPlan(ctx context.Context, order *domain.MountOrder, reserved bool) (mountPlanCheck, []domain.MountIssue, error) {
	plan := order.Plan.Data()
	checked := mountPlanCheck{Items: plan}
	issues := make([]domain.MountIssue, 0)
	deviceIDs := make([]uuid.UUID, 0, len(plan))
	rackIDs := make([]uuid.UUID, 0, len(plan))
	for _, item := range plan {
		deviceIDs = append(deviceIDs, item.DeviceID)
		if item.RackID != nil {
			rackIDs = append(rackIDs, *item.RackID)
		}
	}
	devices, err := s.planDevices(ctx, deviceIDs)
	if err != nil {
		return checked, nil, err
	}
	racks, err := s.planRacks(ctx, rackIDs)
	if err != nil {
		return checked, nil, err
	}
	occupied := make(map[mountSlot]domain.RackUnitAllocation)
	for id := range racks {
		rows, err := s.inventory.RackUnits(ctx, id)
		if err != nil {
			return checked, nil, err
		}
		for _, unit := range rows {
			occupied[mountSlot{id, unit.Unit}] = unit
		}
	}
	var owned domain.MountAllocationSet
	if reserved {
		owned, err = s.repo.Owned(ctx, order.ID)
		if err != nil {
			return checked, nil, err
		}
	}
	claims := make(map[uuid.UUID]bool, len(owned.Claims))
	for _, claim := range owned.Claims {
		claims[claim.DeviceID] = true
	}
	plannedSlots := make(map[mountSlot]uuid.UUID)
	for i, item := range plan {
		add := func(field, msg string) {
			issues = append(issues, domain.MountIssue{DeviceID: item.DeviceID, Field: field, Message: msg})
		}
		device := devices[item.DeviceID]
		want := domain.DeviceInStock
		if reserved {
			want = domain.DevicePreMount
		}
		if device.LifecycleState != want || device.CustodyID == nil || reserved && !claims[item.DeviceID] {
			add("device_id", "设备已不在原可上架状态或被其他工单占用")
		} else if device.HeightU != item.HeightU || device.MountingType != "rack" ||
			item.SourceCustodyID == nil || *device.CustodyID != *item.SourceCustodyID {
			add("device_id", "设备规格或库位已变化，请重新保存计划")
		}
		checked.Resources.Claims = append(checked.Resources.Claims, domain.MountClaim{DeviceID: item.DeviceID, OrderID: order.ID})
		if item.RackID == nil || item.StartUnit <= 0 {
			add("rack_id", "请选择目标机柜和起始 U 位")
			continue
		}
		rack, ok := racks[*item.RackID]
		if !ok || item.HeightU < 1 || item.StartUnit+item.HeightU-1 > rack.HeightU {
			add("start_unit", "机柜或上级位置不可用，或 U 位超出机柜高度")
			continue
		}
		checked.Items[i].RackPath = rack.Path
		for unit := item.StartUnit; unit < item.StartUnit+item.HeightU; unit++ {
			slot := mountSlot{rack.ID, unit}
			if other, seen := plannedSlots[slot]; seen && other != item.DeviceID {
				add("start_unit", fmt.Sprintf("U%d 与本单其他设备重叠", unit))
			}
			plannedSlots[slot] = item.DeviceID
			row, taken := occupied[slot]
			if reserved {
				if !taken || row.OrderID == nil || *row.OrderID != order.ID || row.SubjectID != item.DeviceID || row.State != "reserved" {
					add("start_unit", fmt.Sprintf("U%d 未由本设备预占", unit))
				}
			} else if taken {
				add("start_unit", fmt.Sprintf("U%d 已被占用", unit))
			}
			checked.Resources.Units = append(checked.Resources.Units, domain.RackUnitAllocation{
				OrderID: &order.ID, RackID: rack.ID, Unit: unit, SubjectID: item.DeviceID, State: "reserved",
			})
		}
	}

	addresses, addressIssues, err := s.checkMountIPs(ctx, order, racks, owned.IPs, reserved)
	if err != nil {
		return checked, nil, err
	}
	checked.IPs = addresses
	issues = append(issues, addressIssues...)
	if reserved && len(issues) == 0 && (len(owned.Claims) != len(plan) ||
		len(owned.Units) != len(checked.Resources.Units) || len(owned.IPs) != len(addresses)) {
		return checked, nil, mountStateError("工单实际预占与计划数量不一致")
	}
	if reserved {
		checked.Resources = owned
	}
	return checked, issues, nil
}

func (s *mountService) checkMountIPs(ctx context.Context, order *domain.MountOrder, racks map[uuid.UUID]domain.MountRackOption, owned []domain.MountIPAllocation, reserved bool) ([]mountIP, []domain.MountIssue, error) {
	plan := order.Plan.Data()
	ids := make([]uuid.UUID, 0)
	for _, item := range plan {
		for _, ip := range item.Addresses {
			ids = append(ids, ip.SubnetID)
		}
	}
	if len(ids) == 0 {
		return nil, nil, nil
	}
	subnets, _, err := s.repo.Subnets(ctx, ids, domain.ManagedQuery{})
	if err != nil {
		return nil, nil, err
	}
	bySubnet := make(map[uuid.UUID]domain.Subnet, len(subnets))
	for _, subnet := range subnets {
		bySubnet[subnet.ID] = subnet
	}
	byAddress := make(map[uuid.UUID]domain.MountIPAllocation, len(owned))
	for _, allocation := range owned {
		byAddress[allocation.AddressID] = allocation
	}
	seenAddresses := make(map[mountIPKey]bool, len(ids))
	out := make([]mountIP, 0, len(ids))
	var issues []domain.MountIssue
	for _, item := range plan {
		if item.RackID == nil {
			continue
		}
		rack := racks[*item.RackID]
		management := make(map[string]bool, 2)
		for i, ip := range item.Addresses {
			add := func(msg string) {
				issues = append(issues, domain.MountIssue{DeviceID: item.DeviceID, Field: "addresses", Message: ip.Address + " · " + msg})
			}
			subnet, ok := bySubnet[ip.SubnetID]
			if !ok || rack.SecurityZoneID == nil || subnet.SecurityZoneID != *rack.SecurityZoneID || !usableMountSubnet(ip.Role, subnet.UsageType) {
				add("需要启用且用途匹配的可分配子网，子网与机柜须属于同一安全域")
				continue
			}
			if isMountManagement(ip.Role) && management[ip.Role] {
				add("单台设备的同一管理角色只能分配一个地址")
				continue
			}
			management[ip.Role] = true
			number, err := poolNumber(&subnet, ip.Address)
			if err != nil {
				add("地址超出所选子网")
				continue
			}
			key := mountIPKey{subnet.NetworkScopeID, number}
			if seenAddresses[key] {
				add("与本单其他地址重复")
				continue
			}
			seenAddresses[key] = true
			rows, conflicts, err := s.pool.Range(ctx, subnet.ID, number, number)
			if err != nil {
				return nil, nil, err
			}
			var row *domain.IPAddress
			var conflicted bool
			if len(rows) != 0 {
				row = &rows[0]
				conflicted = conflicts[row.ID]
			}
			allocation := domain.MountIPAllocation{OrderID: order.ID, DeviceID: item.DeviceID, Role: ip.Role, Port: ip.Port}
			view := addressView(&subnet, number, row, conflicted)
			if reserved {
				if row == nil || view.AllocationState != "reserved" || view.ReservationKind != "none" || view.Conflicted {
					add("预占已失效或地址存在未解决冲突")
					continue
				}
				allocation = byAddress[row.ID]
				if allocation.DeviceID != item.DeviceID || allocation.Role != ip.Role || allocation.Port != ip.Port {
					add("预占不属于当前设备或用途已变")
					continue
				}
			} else if !view.Available {
				add("地址已占用、保留、冷却或存在冲突")
				continue
			}
			item.Addresses[i].SubnetName = subnet.Name
			out = append(out, mountIP{Row: row, Subnet: subnet, Number: number, Allocation: allocation})
		}
	}
	return out, issues, nil
}

func (s *mountService) validatedPlan(ctx context.Context, order *domain.MountOrder, reserved bool) (mountPlanCheck, error) {
	checked, issues, err := s.checkPlan(ctx, order, reserved)
	if err == nil && len(issues) > 0 {
		err = coreerrors.ErrResourceConflict.WithMessage("工单中有待处理的设备、U 位或 IP").WithData(struct {
			Issues []domain.MountIssue `json:"issues"`
		}{Issues: issues})
	}
	if err == nil {
		order.Plan = datatypes.NewJSONType(checked.Items)
	}
	return checked, err
}
