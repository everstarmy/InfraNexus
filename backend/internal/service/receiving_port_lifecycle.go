package service

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

var opticIndexSuffix = regexp.MustCompile(`\s*#[0-9]{1,6}$`)

// An optic's position is either a chassis port or slot/port on a card.
// A channel alias is usable only when it resolves to one physical socket.
func opticTarget(slot string, ports []domain.DevicePort) uuid.UUID {
	key := strings.ToUpper(strings.TrimSpace(opticIndexSuffix.ReplaceAllString(slot, "")))
	if portSlot(key) == "" {
		return uuid.Nil
	}
	var match uuid.UUID
	for _, p := range ports {
		name := key
		if p.SlotKey != nil {
			host, local, ok := strings.Cut(key, "/")
			if !ok || portSlot(host) != portSlot(*p.SlotKey) {
				continue
			}
			name = local
		}
		hit := strings.EqualFold(name, p.PortName)
		if strings.EqualFold(p.Protocol, "FC") {
			for _, end := range p.Terminations {
				if strings.EqualFold(name, end.Number) || strings.EqualFold(name, "FC-"+end.Number) {
					hit = true
				}
			}
		}
		if !hit {
			continue
		}
		if match != uuid.Nil {
			return uuid.Nil
		}
		match = p.ID
	}
	return match
}

func linkPortModules(ctx context.Context, repo domain.PortRepository, device uuid.UUID, installs []domain.PortInstallation, ports []domain.DevicePort, at time.Time, actionID uuid.UUID, created []uuid.UUID) error {
	counts := map[uuid.UUID]int{}
	targets := map[uuid.UUID]uuid.UUID{}
	for _, a := range installs {
		if a.Kind != "optical_module" {
			continue
		}
		if a.PortID != nil {
			counts[*a.PortID]++
			continue
		}
		id := opticTarget(a.SlotKey, ports)
		if id != uuid.Nil {
			counts[id]++
			targets[a.ID] = id
		}
	}
	var rows []domain.PortModule
	for _, a := range installs {
		target := targets[a.ID]
		if target == uuid.Nil {
			continue
		}
		if actionID != uuid.Nil && a.StartActionID != actionID || actionID == uuid.Nil && !slices.Contains(created, target) {
			continue
		}
		if counts[target] > 1 && actionID != uuid.Nil {
			return workOrderStateError("同一端口不能安装多件光模块")
		}
		if counts[target] != 1 {
			continue
		}
		for _, port := range ports {
			if target == port.ID && at.Before(port.ValidFrom) {
				return workOrderStateError("光模块安装时间早于端口生效时间")
			}
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		rows = append(rows, domain.PortModule{ID: id, DeviceID: device, PortID: target, PartItemID: a.PartItemID, AllocationID: a.ID, ValidFrom: at})
	}
	return repo.BindModules(ctx, rows)
}

// Called after all moves, including any vendor-supplied parts, inside acceptance.
func reconcileWorkPorts(ctx context.Context, r domain.ReceivingRepositories, d domain.AssetDevice, action *domain.AssetAction, removed []uuid.UUID, at time.Time) error {
	installs, err := r.Ports.Installations(ctx, d.ID)
	if err != nil {
		return err
	}
	added := map[uuid.UUID]bool{}
	for _, a := range installs {
		if a.StartActionID == action.ID {
			added[a.ID] = true
		}
	}
	if len(added) == 0 && len(removed) == 0 {
		return nil
	}
	ports, err := r.Ports.Active(ctx, d.ID)
	if err != nil {
		return err
	}
	ended := map[uuid.UUID]bool{}
	for _, id := range removed {
		ended[id] = true
	}
	for _, p := range ports {
		if p.AllocationID == nil || !ended[*p.AllocationID] {
			continue
		}
		if !at.After(p.ValidFrom) {
			return workOrderStateError("现场拆除时间须晚于原端口的生效时间")
		}
		for _, a := range installs {
			if a.PortID != nil && *a.PortID == p.ID {
				return workOrderStateError("请先拆除板卡端口上仍在位的光模块")
			}
		}
	}
	if len(removed) > 0 {
		wired, e := r.Cabling.Wired(ctx, d.ID, removed)
		if e != nil {
			return e
		}
		if wired {
			return workOrderStateError("待拆件仍有线缆连接，请先核对并拆除设备侧插头")
		}
	}
	if err = r.Ports.EndInstallations(ctx, d.ID, removed, at); err != nil {
		return err
	}
	if len(added) == 0 {
		return nil
	}
	plan, err := planDevicePorts(ctx, r, d, nil, false)
	if err != nil {
		return err
	}
	// A work order must not backfill unrelated hosts or generate chassis ports.
	selected := portPreview{DeviceID: d.ID}
	for _, h := range plan.Hosts {
		if h.AllocationID == nil || !added[*h.AllocationID] {
			continue
		}
		if h.Issue != "" {
			if h.Issue == "missing_template" || h.Issue == "unknown_blade" || h.Issue == "missing_slot" {
				continue
			}
			return workOrderStateError("新组件端口与槽位或既有记录冲突，请核对安装计划")
		}
		selected.Hosts = append(selected.Hosts, h)
		selected.CreateCount += len(h.Missing)
	}
	_, err = createDevicePorts(ctx, r, selected, action.ActorUserID, at, action.ID)
	return err
}
