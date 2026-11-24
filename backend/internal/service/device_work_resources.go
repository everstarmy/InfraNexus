package service

import (
	"context"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func (s *mountService) reservePlannedIPs(ctx context.Context, checked []mountIP) ([]domain.MountIPAllocation, error) {
	allocations := make([]domain.MountIPAllocation, 0, len(checked))
	for _, ip := range checked {
		row := ip.Row
		if row == nil {
			row = &domain.IPAddress{SubnetID: ip.Subnet.ID, NetworkScopeID: ip.Subnet.NetworkScopeID, IPInteger: ip.Number, AllocationState: "free", Version: 1}
			if err := s.pool.Create(ctx, row); err != nil {
				return nil, err
			}
		}
		allocation := ip.Allocation
		allocation.ID, allocation.AddressID = uuid.New(), row.ID
		allocations = append(allocations, allocation.WithSubnet(*row, ip.Subnet))
	}
	return allocations, s.repo.SetIPStates(ctx, workIPIDs(allocations), "free", "reserved")
}

func workIPIDs(rows []domain.MountIPAllocation) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.AddressID)
	}
	return ids
}

func (s *mountService) releaseIPs(ctx context.Context, rows []domain.MountIPAllocation, from string) error {
	ids := workIPIDs(rows)
	if err := s.repo.SetIPStates(ctx, ids, from, "free"); err != nil {
		return err
	}
	return s.repo.DeleteActiveIPs(ctx, ids)
}

func workIPEvents(event *domain.MountEvent, addresses []domain.MountIPAllocation, from, to string, facts map[uuid.UUID]domain.MountFact) []domain.MountIPEvent {
	rows := make([]domain.MountIPEvent, 0, len(addresses))
	for _, row := range addresses {
		h := domain.MountIPEvent{ID: uuid.New(), OrderID: event.OrderID, ActionID: event.ID,
			AllocationID: row.ID, AddressID: row.AddressID, DeviceID: row.DeviceID, SubnetID: row.SubnetID,
			NetworkScope: row.NetworkScopeID, Address: numberAddress(row.IPInteger), CIDR: row.CIDR, VLANID: row.VLANID,
			UsageType: row.UsageType, Role: row.Role, Port: row.Port, FromState: from, ToState: to,
			EffectiveAt: event.RecordedAt, RecordedAt: event.RecordedAt}
		if fact, ok := facts[row.DeviceID]; ok {
			h.FieldAt = &fact.EffectiveAt
		}
		rows = append(rows, h)
	}
	return rows
}

func (s *mountService) acceptManagementIPs(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, facts map[uuid.UUID]domain.MountFact) error {
	owned, err := s.repo.Owned(ctx, order.ID)
	if err != nil {
		return err
	}
	r := s.repo.AssetRecords(ctx)
	var previous []domain.MountIPAllocation
	for _, item := range order.Plan.Data() {
		current, err := s.repo.CurrentIPs(ctx, item.DeviceID)
		if err != nil {
			return err
		}
		roles := make(map[string]bool, len(item.Addresses))
		for _, ip := range item.Addresses {
			roles[ip.Role] = true
		}
		for _, ip := range current {
			if roles[ip.Role] {
				previous = append(previous, ip)
			}
		}
		device, err := r.AssetDevices.Get(ctx, item.DeviceID, true)
		if err != nil {
			return err
		}
		if device.Version != item.DeviceVersion {
			return mountStateError(item.AssetCode + " 的状态已变化，请重新保存计划")
		}
		device.Version++
		if err := r.AssetDevices.Save(ctx, device); err != nil {
			return err
		}
	}
	if err := s.releaseIPs(ctx, previous, "in_use"); err != nil {
		return err
	}
	if err := s.repo.SetIPStates(ctx, workIPIDs(owned.IPs), "reserved", "in_use"); err != nil {
		return err
	}
	events := workIPEvents(event, previous, "in_use", "free", facts)
	events = append(events, workIPEvents(event, owned.IPs, "reserved", "in_use", facts)...)
	return s.repo.AddResourceEvents(ctx, nil, events, nil)
}

func nextOffboardOutcome(current string) string {
	switch current {
	case "":
		return "powered_off"
	case "powered_off":
		return "ips_released"
	case "ips_released":
		return "dismounted"
	case "dismounted":
		return "stored"
	}
	return ""
}

func (s *mountService) applyOffboardSteps(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, rows []domain.MountFact) error {
	byDevice := make(map[uuid.UUID]domain.MountPlanItem, order.ItemCount)
	for _, item := range order.Plan.Data() {
		byDevice[item.DeviceID] = item
	}
	for _, fact := range rows {
		item := byDevice[fact.DeviceID]
		switch fact.Outcome {
		case "ips_released":
			ips, err := s.repo.CurrentIPs(ctx, item.DeviceID)
			if err != nil {
				return err
			}
			var management []domain.MountIPAllocation
			for _, ip := range ips {
				if isMountManagement(ip.Role) {
					management = append(management, ip)
				}
			}
			if err := s.releaseIPs(ctx, management, "in_use"); err != nil {
				return err
			}
			history := workIPEvents(event, management, "in_use", "free", map[uuid.UUID]domain.MountFact{item.DeviceID: fact})
			if err := s.repo.AddResourceEvents(ctx, nil, history, nil); err != nil {
				return err
			}
		case "dismounted":
			if item.RackID != nil {
				if err := s.releaseOffboardRack(ctx, event, item, fact.EffectiveAt); err != nil {
					return err
				}
			}
		case "stored":
			if err := s.storeOffboardDevice(ctx, event, item, order.Options.Data().Destination); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *mountService) releaseOffboardRack(ctx context.Context, event *domain.MountEvent, item domain.MountPlanItem, at time.Time) error {
	if err := s.repo.ReleaseDeviceUnits(ctx, item.DeviceID, *item.RackID, item.HeightU); err != nil {
		return err
	}
	return s.repo.AddResourceEvents(ctx, []domain.MountPositionEvent{{
		ID: uuid.New(), OrderID: event.OrderID, ActionID: event.ID, DeviceID: item.DeviceID,
		RackID: *item.RackID, RackPath: item.RackPath, StartUnit: item.StartUnit, HeightU: item.HeightU,
		State: "released", EffectiveAt: event.RecordedAt, FieldAt: &at,
	}}, nil, nil)
}

func (s *mountService) storeOffboardDevice(ctx context.Context, event *domain.MountEvent, item domain.MountPlanItem, destination *domain.AssetLocation) error {
	r := s.repo.AssetRecords(ctx)
	d, err := r.AssetDevices.Get(ctx, item.DeviceID, true)
	if err != nil {
		return err
	}
	if d.LifecycleState != domain.DeviceInService || d.Version != item.DeviceVersion {
		return mountStateError(item.AssetCode + " 的状态已变化")
	}
	custody, err := assetLocation(ctx, r, destination)
	if err != nil {
		return err
	}
	if _, err := workAssetAudit(ctx, r, event, d.ID, "device_offboard",
		map[string]any{"state": d.LifecycleState, "location": item.SourceLocation},
		map[string]any{"order_id": event.OrderID, "state": domain.DeviceInStock, "location": destination}); err != nil {
		return err
	}
	d.CurrentCustodyLocationID, d.LifecycleState = custody, domain.DeviceInStock
	d.Version++
	return r.AssetDevices.Save(ctx, d)
}
