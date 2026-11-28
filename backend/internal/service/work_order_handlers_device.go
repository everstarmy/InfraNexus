package service

import (
	"context"
	json "encoding/json/v2"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

type mountTaskHandler struct{}

func (mountTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{
		TaskType:             domain.TaskDeviceMount,
		Name:                 "设备上架",
		Category:             "device_lifecycle",
		Description:          "为在库机架式服务器规划机柜 U 位及管理/业务 IP，并按预占->上架->验收路径纳管入网",
		RequiresReservation:  true,
		AllowedDeviceStates:  []string{domain.DeviceInStock},
		SupportedOutcomes:    []string{"installed", "restored"},
		DefaultStageOrder:    1,
		SupportsDeviceReuse:  true,
		SupportsAutoExecute:  false,
		DefaultExecutionMode: domain.ExecutionModeManual,
	}
}

func (mountTaskHandler) RequiresChangePermission() bool { return false }

func (mountTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	payload, encoded, err := marshalTaskPayload[domain.MountTaskPayload](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	if len(payload.Items) == 0 || len(payload.Items) > 64 {
		return nil, 0, nil, workOrderParamError("设备上架任务明细数量须在 1 到 64 之间")
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		if item.DeviceID == uuid.Nil || item.RackID == uuid.Nil || item.StartUnit <= 0 {
			return nil, 0, nil, workOrderParamError("设备上架明细缺少有效设备、机柜或起始 U 位")
		}
		if seen[item.DeviceID] {
			return nil, 0, nil, workOrderParamError("同一上架任务不能包含重复设备")
		}
		seen[item.DeviceID] = true
		if err := validateAddressPlanList(item.Addresses, false); err != nil {
			return nil, 0, nil, err
		}
		devIDs = append(devIDs, item.DeviceID)
	}
	return encoded, len(payload.Items), devIDs, nil
}

func (mountTaskHandler) ParseDeviceIDs(task domain.WorkOrderTask) ([]uuid.UUID, error) {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil {
		return nil, err
	}
	out := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		out = append(out, item.DeviceID)
	}
	return deduplicateUUIDs(out), nil
}

func (mountTaskHandler) ValidateAndProject(task domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, reserved bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil {
		issue := proj.addIssue(task, nil, "payload", "INVALID_PAYLOAD", err.Error(), false)
		return domain.WorkOrderTaskPreview{TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence, Title: task.Title, State: task.State}, []ProjectionIssue{{Issue: issue}}
	}
	var all []ProjectionIssue
	taskIssues := make([]domain.MountIssue, 0)
	summary := make([]string, 0, len(payload.Items))
	add := func(devID *uuid.UUID, field, code, msg string, ext bool) {
		pi := proj.addIssue(task, devID, field, code, msg, ext)
		all = append(all, ProjectionIssue{Issue: pi, External: ext})
		taskIssues = append(taskIssues, pi)
	}

	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		devID := item.DeviceID
		if seen[devID] {
			add(&devID, "device_id", "DUPLICATE_DEVICE", "同一上架任务包含重复设备", false)
			continue
		}
		seen[devID] = true

		dp, ok := proj.Devices[devID]
		if !ok {
			add(&devID, "device_id", "DEVICE_NOT_FOUND", "设备不存在: "+devID.String(), false)
			continue
		}
		label := dp.DisplayLabel()
		if dp.HasMount {
			add(&devID, "device_id", "DUPLICATE_MOUNT", label+" 已在同一工单中安排过上架", false)
		}
		if dp.HasOffboard {
			add(&devID, "device_id", "INCOMPATIBLE_TASKS", label+" 不能在同一工单同时上架与下线", false)
		}
		if dp.HasRelocate {
			add(&devID, "device_id", "INCOMPATIBLE_TASKS", label+" 不能同时规划上架与迁柜", false)
		}
		if claim, claimed := env.DeviceClaims[devID]; claimed && claim.OrderID != env.OrderID {
			add(&devID, "device_id", "DEVICE_CLAIMED", label+" 已被其他在途工单占用", true)
		}
		validState := dp.LifecycleState == domain.DeviceInStock || (reserved && dp.LifecycleState == domain.DevicePreMount && env.DeviceClaims[devID].OrderID == env.OrderID)
		if !validState {
			add(&devID, "lifecycle_state", "INVALID_LIFECYCLE", label+" 当前状态不是在库待上架", false)
		}
		if dp.HeightU < 1 || dp.HeightU > 100 {
			add(&devID, "height_u", "INVALID_PHYSICAL_SPEC", label+" 缺少有效机架高度 (U)", false)
		}

		rack, rackOK := validateRackSlots(task, devID, label, dp.HeightU, item.RackID, item.StartUnit, false, env, proj, reserved, add)
		var zoneID *uuid.UUID
		rackPath := ""
		if rackOK {
			zoneID = rack.SecurityZoneID
			rackPath = rack.Path
			for u := item.StartUnit; u < item.StartUnit+dp.HeightU; u++ {
				proj.ReservedUnits[RackUnitKey{RackID: item.RackID, Unit: u}] = task.ID
			}
		}
		plannedIPs := validatePlannedAddresses(task, devID, label, item.Addresses, zoneID, env, proj, reserved, add)

		dp.HasMount = true
		dp.MountStage = task.StageOrder
		dp.MountTaskID = task.ID
		dp.LifecycleState = domain.DeviceInService
		rid := item.RackID
		su := item.StartUnit
		dp.RackID = &rid
		dp.RackPath = rackPath
		dp.StartUnit = &su
		dp.SecurityZoneID = zoneID
		dp.ActiveIPs = append(dp.ActiveIPs, plannedIPs...)

		if rackOK {
			summary = append(summary, fmt.Sprintf("%s → %s (U%d–U%d, %d IP)", label, rack.Name, item.StartUnit, item.StartUnit+dp.HeightU-1, len(item.Addresses)))
		}
	}
	return domain.WorkOrderTaskPreview{
		TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence,
		Title: task.Title, State: task.State, ItemCount: len(payload.Items),
		Ready: len(taskIssues) == 0, Issues: taskIssues, SummaryLines: summary,
	}, all
}

func (mountTaskHandler) Reserve(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, _ *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	versions := make(map[uuid.UUID]int64, len(payload.Items))
	units := make([]domain.RackUnitAllocation, 0)
	posEvents := make([]domain.MountPositionEvent, 0, len(payload.Items))
	ipEvents := make([]domain.MountIPEvent, 0)
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))

	for _, item := range payload.Items {
		dev := env.Devices[item.DeviceID]
		rack := env.Racks[item.RackID]
		if err := repo.ClaimDevice(ctx, order.ID, task.ID, item.DeviceID, "mount"); err != nil {
			return err
		}
		devIDs = append(devIDs, item.DeviceID)
		versions[item.DeviceID] = dev.Version
		for u := item.StartUnit; u < item.StartUnit+dev.HeightU; u++ {
			oid, tid := order.ID, task.ID
			units = append(units, domain.RackUnitAllocation{
				BaseEntity: domain.BaseEntity{ID: uuid.New(), CreatedAt: now, UpdatedAt: now},
				OrderID:    &oid, TaskID: &tid, RackID: item.RackID, Unit: u, SubjectID: item.DeviceID, State: "reserved",
			})
		}
		posEvents = append(posEvents, domain.MountPositionEvent{
			OrderID: order.ID, TaskID: task.ID, ActionID: action.ID, DeviceID: item.DeviceID,
			RackID: item.RackID, RackPath: rack.Path, StartUnit: item.StartUnit, HeightU: dev.HeightU, State: "reserved", EffectiveAt: now,
		})
		reservedIPs, err := reserveTaskIPList(ctx, repo, env, order.ID, task.ID, action.ID, item.DeviceID, item.Addresses, now)
		if err != nil {
			return err
		}
		ipEvents = append(ipEvents, reservedIPs...)
		rawPayload, _ := json.Marshal(map[string]any{"device_id": item.DeviceID, "rack_id": item.RackID, "start_unit": item.StartUnit})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.mount.reserved", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	if err := repo.SetDevicesLifecycle(ctx, devIDs, domain.DeviceInStock, domain.DevicePreMount, false, nil, versions); err != nil {
		return err
	}
	if err := repo.ReserveRackUnits(ctx, units); err != nil {
		return err
	}
	if err := repo.AppendPositionHistory(ctx, posEvents...); err != nil {
		return err
	}
	if err := repo.AppendIPHistory(ctx, ipEvents...); err != nil {
		return err
	}
	return repo.RecordOutbox(ctx, outbox...)
}

func (mountTaskHandler) ValidateFact(_ context.Context, _ domain.MountRepository, _ *domain.MountOrder, task domain.WorkOrderTask, _ uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, _ map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil {
		return domain.MountExecutionFact{}, err
	}
	if input.DeviceID == nil {
		return domain.MountExecutionFact{}, workOrderParamError("上架执行结果必须指定设备")
	}
	var target *domain.MountTarget
	for i := range payload.Items {
		if payload.Items[i].DeviceID == *input.DeviceID {
			target = &payload.Items[i]
			break
		}
	}
	if target == nil {
		return domain.MountExecutionFact{}, workOrderParamError("设备不属于该上架任务")
	}
	if input.Outcome != "installed" && input.Outcome != "restored" {
		return domain.MountExecutionFact{}, workOrderParamError("上架任务结果仅支持 installed / restored")
	}
	if strings.TrimSpace(input.Evidence) == "" {
		return domain.MountExecutionFact{}, workOrderParamError("请填写现场核验说明")
	}
	if input.Outcome == "installed" && len(target.Addresses) > 0 && !input.NetworkVerified {
		return domain.MountExecutionFact{}, workOrderStateError("已规划管理或业务 IP 的设备必须完成网络连通性验证")
	}
	eff := input.EffectiveAt
	if eff.IsZero() {
		eff = now
	}
	did := *input.DeviceID
	return domain.MountExecutionFact{
		OrderID: task.OrderID, TaskID: task.ID, DeviceID: &did, SubjectKey: did.String(),
		Outcome: input.Outcome, Evidence: strings.TrimSpace(input.Evidence),
		NetworkVerified: input.NetworkVerified, EffectiveAt: eff, RecordedBy: actor, RecordedAt: now,
		Payload: datatypes.JSON([]byte("{}")),
	}, nil
}

func (mountTaskHandler) IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil || len(payload.Items) == 0 {
		return false
	}
	for _, item := range payload.Items {
		if f, ok := latest[factLookupKey(task.ID, item.DeviceID.String())]; !ok || f.Outcome != "installed" {
			return false
		}
	}
	return true
}

func (mountTaskHandler) CheckCancelable(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) error {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		devIDs = append(devIDs, item.DeviceID)
	}
	return checkDeviceRestoredOrUntouched(task, devIDs, latest)
}

func (mountTaskHandler) Release(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	var revert []uuid.UUID
	for _, item := range payload.Items {
		if dev, ok := env.Devices[item.DeviceID]; ok && dev.LifecycleState == domain.DevicePreMount {
			revert = append(revert, item.DeviceID)
		}
	}
	if len(revert) > 0 {
		if err := repo.SetDevicesLifecycle(ctx, revert, domain.DevicePreMount, domain.DeviceInStock, false, nil, nil); err != nil {
			return err
		}
	}
	if err := repo.ReleaseTaskRackUnits(ctx, order.ID, task.ID); err != nil {
		return err
	}
	releasedIPs, err := repo.ReleaseTaskIPAllocations(ctx, order.ID, task.ID)
	if err != nil {
		return err
	}
	if err := recordReleasedIPHistory(ctx, repo, env, order.ID, task.ID, action.ID, releasedIPs, "reserved", now); err != nil {
		return err
	}
	return repo.ReleaseTaskClaims(ctx, order.ID, task.ID)
}

func (mountTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, latest map[string]domain.MountExecutionFact, proj *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	versions := make(map[uuid.UUID]int64, len(payload.Items))
	posEvents := make([]domain.MountPositionEvent, 0, len(payload.Items))
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))

	for _, item := range payload.Items {
		dev := env.Devices[item.DeviceID]
		rack := env.Racks[item.RackID]
		dp := proj.Devices[item.DeviceID]
		devIDs = append(devIDs, item.DeviceID)
		versions[item.DeviceID] = dp.DeviceVersion
		var fieldAt *time.Time
		if f, ok := latest[factLookupKey(task.ID, item.DeviceID.String())]; ok {
			t := f.EffectiveAt
			fieldAt = &t
		}
		posEvents = append(posEvents, domain.MountPositionEvent{
			OrderID: order.ID, TaskID: task.ID, ActionID: action.ID, DeviceID: item.DeviceID,
			RackID: item.RackID, RackPath: rack.Path, StartUnit: item.StartUnit, HeightU: dev.HeightU,
			State: "in_use", FieldAt: fieldAt, EffectiveAt: now,
		})
		rawPayload, _ := json.Marshal(map[string]any{"device_id": item.DeviceID, "rack_id": item.RackID, "start_unit": item.StartUnit})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.mount.completed", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	if err := repo.SetDevicesLifecycle(ctx, devIDs, domain.DevicePreMount, domain.DeviceInService, true, nil, versions); err != nil {
		return err
	}
	for _, id := range devIDs {
		proj.Devices[id].DeviceVersion++
	}
	if err := repo.PromoteTaskRackUnits(ctx, order.ID, task.ID); err != nil {
		return err
	}
	promotedIPs, err := repo.PromoteTaskIPAllocations(ctx, order.ID, task.ID, now)
	if err != nil {
		return err
	}
	if err := recordPromotedIPHistory(ctx, repo, env, order.ID, task.ID, action.ID, promotedIPs, latest, now); err != nil {
		return err
	}
	if err := repo.AppendPositionHistory(ctx, posEvents...); err != nil {
		return err
	}
	return repo.RecordOutbox(ctx, outbox...)
}

type relocateTaskHandler struct{}

func (relocateTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{
		TaskType:             domain.TaskDeviceRelocate,
		Name:                 "调整主机位置",
		Category:             "device_lifecycle",
		Description:          "调整在服服务器所属机柜或 U 位，支持同柜叠槽偏移与跨安全区迁移校验",
		RequiresReservation:  true,
		AllowedDeviceStates:  []string{domain.DeviceInService},
		SupportedOutcomes:    []string{"relocated", "restored"},
		DefaultStageOrder:    1,
		SupportsDeviceReuse:  true,
		SupportsAutoExecute:  false,
		DefaultExecutionMode: domain.ExecutionModeManual,
	}
}

func (relocateTaskHandler) RequiresChangePermission() bool { return true }

func (relocateTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	payload, encoded, err := marshalTaskPayload[domain.RelocateTaskPayload](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	if len(payload.Items) == 0 || len(payload.Items) > 64 {
		return nil, 0, nil, workOrderParamError("位置调整任务明细数量须在 1 到 64 之间")
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		if item.DeviceID == uuid.Nil || item.RackID == uuid.Nil || item.StartUnit <= 0 {
			return nil, 0, nil, workOrderParamError("位置调整明细缺少有效设备、机柜或目标 U 位")
		}
		if seen[item.DeviceID] {
			return nil, 0, nil, workOrderParamError("同一位置调整任务不能包含重复设备")
		}
		seen[item.DeviceID] = true
		devIDs = append(devIDs, item.DeviceID)
	}
	return encoded, len(payload.Items), devIDs, nil
}

func (relocateTaskHandler) ParseDeviceIDs(task domain.WorkOrderTask) ([]uuid.UUID, error) {
	payload, _, err := marshalTaskPayload[domain.RelocateTaskPayload](task.Payload)
	if err != nil {
		return nil, err
	}
	out := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		out = append(out, item.DeviceID)
	}
	return deduplicateUUIDs(out), nil
}

func (relocateTaskHandler) ValidateAndProject(task domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, reserved bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	payload, _, err := marshalTaskPayload[domain.RelocateTaskPayload](task.Payload)
	if err != nil {
		issue := proj.addIssue(task, nil, "payload", "INVALID_PAYLOAD", err.Error(), false)
		return domain.WorkOrderTaskPreview{TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence, Title: task.Title, State: task.State}, []ProjectionIssue{{Issue: issue}}
	}
	var all []ProjectionIssue
	taskIssues := make([]domain.MountIssue, 0)
	summary := make([]string, 0, len(payload.Items))
	anyCrossZone := false
	add := func(devID *uuid.UUID, field, code, msg string, ext bool) {
		pi := proj.addIssue(task, devID, field, code, msg, ext)
		all = append(all, ProjectionIssue{Issue: pi, External: ext})
		taskIssues = append(taskIssues, pi)
	}

	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		devID := item.DeviceID
		if seen[devID] {
			add(&devID, "device_id", "DUPLICATE_DEVICE", "同一位置调整任务包含重复设备", false)
			continue
		}
		seen[devID] = true

		dp, ok := proj.Devices[devID]
		if !ok {
			add(&devID, "device_id", "DEVICE_NOT_FOUND", "设备不存在: "+devID.String(), false)
			continue
		}
		label := dp.DisplayLabel()
		if dp.HasRelocate {
			add(&devID, "device_id", "DUPLICATE_RELOCATE", label+" 在同一工单中不能安排多次位置调整", false)
		}
		if dp.HasMount {
			add(&devID, "device_id", "INCOMPATIBLE_TASKS", label+" 新上架工单请直接在目标机位上架，无需同时迁柜", false)
		}
		if dp.HasOffboard {
			add(&devID, "device_id", "INCOMPATIBLE_TASKS", label+" 不能同时调整位置与下线", false)
		}
		if claim, claimed := env.DeviceClaims[devID]; claimed && claim.OrderID != env.OrderID {
			add(&devID, "device_id", "DEVICE_CLAIMED", label+" 已被其他在途工单占用", true)
		}
		if dp.LifecycleState != domain.DeviceInService || dp.RackID == nil || dp.StartUnit == nil {
			add(&devID, "lifecycle_state", "INVALID_LIFECYCLE", label+" 仅在服已上架设备支持调整位置", false)
			continue
		}
		if *dp.RackID == item.RackID && *dp.StartUnit == item.StartUnit {
			add(&devID, "start_unit", "SAME_POSITION", label+" 目标机柜与 U 位与当前相同", false)
		}

		rack, rackOK := validateRackSlots(task, devID, label, dp.HeightU, item.RackID, item.StartUnit, true, env, proj, reserved, add)
		crossZone := false
		if rackOK {
			newZone := rack.SecurityZoneID
			if !sameUUIDPtr(dp.SecurityZoneID, newZone) {
				crossZone = true
				anyCrossZone = true
				for _, ip := range dp.ActiveIPs {
					if !isMountManagement(ip.Role) {
						add(&devID, "cross_zone", "CROSS_ZONE_NON_MGMT_IP", label+" 跨安全区迁移前须无在用业务或心跳 IP ("+ip.Address+")", false)
					} else if sameUUIDPtr(ip.SecurityZoneID, dp.SecurityZoneID) {
						dp.PendingOldZoneIPs[ip.AddressID] = ip
					}
				}
			}
			for u := *dp.StartUnit; u < *dp.StartUnit+dp.HeightU; u++ {
				proj.ReleasedUnits[RackUnitKey{RackID: *dp.RackID, Unit: u}] = true
			}
			for u := item.StartUnit; u < item.StartUnit+dp.HeightU; u++ {
				proj.ReservedUnits[RackUnitKey{RackID: item.RackID, Unit: u}] = task.ID
			}
		}

		dp.HasRelocate = true
		dp.RelocateStage = task.StageOrder
		dp.RelocateTaskID = task.ID
		dp.RelocateTaskType = task.TaskType
		dp.OldZoneID = dp.SecurityZoneID
		dp.CrossZoneRelocate = crossZone
		if rackOK {
			rid, su := item.RackID, item.StartUnit
			oldPath := dp.RackPath
			dp.RackID = &rid
			dp.RackPath = rack.Path
			dp.StartUnit = &su
			dp.SecurityZoneID = rack.SecurityZoneID
			suffix := ""
			if crossZone {
				suffix = " [跨安全区]"
			}
			summary = append(summary, fmt.Sprintf("%s: %s → %s U%d–U%d%s", label, oldPath, rack.Name, item.StartUnit, item.StartUnit+dp.HeightU-1, suffix))
		}
	}
	return domain.WorkOrderTaskPreview{
		TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence,
		Title: task.Title, State: task.State, ItemCount: len(payload.Items),
		Ready: len(taskIssues) == 0, Issues: taskIssues, SummaryLines: summary, CrossZoneMoved: anyCrossZone,
	}, all
}

func (relocateTaskHandler) Reserve(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.RelocateTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	var units []domain.RackUnitAllocation
	for _, item := range payload.Items {
		dev := env.Devices[item.DeviceID]
		if err := repo.ClaimDevice(ctx, order.ID, task.ID, item.DeviceID, "relocate"); err != nil {
			return err
		}
		for u := item.StartUnit; u < item.StartUnit+dev.HeightU; u++ {
			if dev.RackID != nil && *dev.RackID == item.RackID && dev.StartUnit != nil && u >= *dev.StartUnit && u < *dev.StartUnit+dev.HeightU {
				continue
			}
			oid, tid := order.ID, task.ID
			units = append(units, domain.RackUnitAllocation{
				BaseEntity: domain.BaseEntity{ID: uuid.New(), CreatedAt: now, UpdatedAt: now},
				OrderID:    &oid, TaskID: &tid, RackID: item.RackID, Unit: u, SubjectID: item.DeviceID, State: "reserved",
			})
		}
	}
	return repo.ReserveRackUnits(ctx, units)
}

func (relocateTaskHandler) ValidateFact(_ context.Context, _ domain.MountRepository, _ *domain.MountOrder, task domain.WorkOrderTask, _ uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, _ map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.RelocateTaskPayload](task.Payload)
	if err != nil {
		return domain.MountExecutionFact{}, err
	}
	if input.DeviceID == nil {
		return domain.MountExecutionFact{}, workOrderParamError("位置调整执行结果必须指定设备")
	}
	found := false
	for _, item := range payload.Items {
		if item.DeviceID == *input.DeviceID {
			found = true
			break
		}
	}
	if !found {
		return domain.MountExecutionFact{}, workOrderParamError("设备不属于该位置调整任务")
	}
	if input.Outcome != "relocated" && input.Outcome != "restored" {
		return domain.MountExecutionFact{}, workOrderParamError("位置调整结果仅支持 relocated / restored")
	}
	if strings.TrimSpace(input.Evidence) == "" {
		return domain.MountExecutionFact{}, workOrderParamError("请填写现场核验说明")
	}
	eff := input.EffectiveAt
	if eff.IsZero() {
		eff = now
	}
	did := *input.DeviceID
	return domain.MountExecutionFact{
		OrderID: task.OrderID, TaskID: task.ID, DeviceID: &did, SubjectKey: did.String(),
		Outcome: input.Outcome, Evidence: strings.TrimSpace(input.Evidence),
		NetworkVerified: input.NetworkVerified, EffectiveAt: eff, RecordedBy: actor, RecordedAt: now,
		Payload: datatypes.JSON([]byte("{}")),
	}, nil
}

func (relocateTaskHandler) IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool {
	payload, _, err := marshalTaskPayload[domain.RelocateTaskPayload](task.Payload)
	if err != nil || len(payload.Items) == 0 {
		return false
	}
	for _, item := range payload.Items {
		if f, ok := latest[factLookupKey(task.ID, item.DeviceID.String())]; !ok || f.Outcome != "relocated" {
			return false
		}
	}
	return true
}

func (relocateTaskHandler) CheckCancelable(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) error {
	payload, _, err := marshalTaskPayload[domain.RelocateTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		devIDs = append(devIDs, item.DeviceID)
	}
	return checkDeviceRestoredOrUntouched(task, devIDs, latest)
}

func (relocateTaskHandler) Release(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ time.Time) error {
	if err := repo.ReleaseTaskRackUnits(ctx, order.ID, task.ID); err != nil {
		return err
	}
	return repo.ReleaseTaskClaims(ctx, order.ID, task.ID)
}

func (relocateTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, latest map[string]domain.MountExecutionFact, proj *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.RelocateTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	posEvents := make([]domain.MountPositionEvent, 0, len(payload.Items)*2)
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))

	for _, item := range payload.Items {
		dev := env.Devices[item.DeviceID]
		rack := env.Racks[item.RackID]
		dp := proj.Devices[item.DeviceID]
		if dev.RackID == nil || dev.StartUnit == nil {
			return workOrderStateError(dev.AssetCode + " 缺少当前机柜占用信息")
		}
		if err := repo.DeleteDeviceRackUnitsOutside(ctx, item.DeviceID, item.RackID, item.StartUnit, dev.HeightU); err != nil {
			return err
		}
		if err := repo.BumpDeviceVersion(ctx, item.DeviceID, dp.DeviceVersion); err != nil {
			return err
		}
		dp.DeviceVersion++
		rid, su := item.RackID, item.StartUnit
		dp.RackID = &rid
		dp.StartUnit = &su
		dp.SecurityZoneID = rack.SecurityZoneID

		var fieldAt *time.Time
		if f, ok := latest[factLookupKey(task.ID, item.DeviceID.String())]; ok {
			t := f.EffectiveAt
			fieldAt = &t
		}
		posEvents = append(posEvents,
			domain.MountPositionEvent{
				OrderID: order.ID, TaskID: task.ID, ActionID: action.ID, DeviceID: item.DeviceID,
				RackID: *dev.RackID, RackPath: dev.RackPath, StartUnit: *dev.StartUnit, HeightU: dev.HeightU,
				State: "released", FieldAt: fieldAt, EffectiveAt: now,
			},
			domain.MountPositionEvent{
				OrderID: order.ID, TaskID: task.ID, ActionID: action.ID, DeviceID: item.DeviceID,
				RackID: item.RackID, RackPath: rack.Path, StartUnit: item.StartUnit, HeightU: dev.HeightU,
				State: "in_use", FieldAt: fieldAt, EffectiveAt: now,
			},
		)
		rawPayload, _ := json.Marshal(map[string]any{
			"device_id": item.DeviceID, "old_rack_id": *dev.RackID, "old_start_unit": *dev.StartUnit,
			"new_rack_id": item.RackID, "new_start_unit": item.StartUnit,
		})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.relocate.completed", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	if err := repo.PromoteTaskRackUnits(ctx, order.ID, task.ID); err != nil {
		return err
	}
	if err := repo.AppendPositionHistory(ctx, posEvents...); err != nil {
		return err
	}
	return repo.RecordOutbox(ctx, outbox...)
}

type managementIPTaskHandler struct{}

func (managementIPTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{
		TaskType:             domain.TaskDeviceManagementIP,
		Name:                 "修改管理地址",
		Category:             "device_network",
		Description:          "为在服设备（或前置上架/迁柜后的波次设备）分配、替换或释放管理及扩展网络地址",
		RequiresReservation:  true,
		AllowedDeviceStates:  []string{domain.DeviceInService},
		SupportedOutcomes:    []string{"verified", "restored"},
		DefaultStageOrder:    2,
		SupportsDeviceReuse:  true,
		SupportsAutoExecute:  false,
		DefaultExecutionMode: domain.ExecutionModeManual,
	}
}

func (managementIPTaskHandler) RequiresChangePermission() bool { return true }

func (managementIPTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	payload, encoded, err := marshalTaskPayload[domain.ManagementIPTaskPayload](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	if len(payload.Items) == 0 || len(payload.Items) > 64 {
		return nil, 0, nil, workOrderParamError("地址调整任务明细数量须在 1 到 64 之间")
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		if item.DeviceID == uuid.Nil {
			return nil, 0, nil, workOrderParamError("地址调整明细缺少有效设备")
		}
		if seen[item.DeviceID] {
			return nil, 0, nil, workOrderParamError("同一地址调整任务不能包含重复设备")
		}
		seen[item.DeviceID] = true
		if len(item.Addresses) == 0 && len(item.ReleaseAddressIDs) == 0 {
			return nil, 0, nil, workOrderParamError("地址调整明细至少需规划新增地址或释放已有地址")
		}
		if err := validateAddressPlanList(item.Addresses, false); err != nil {
			return nil, 0, nil, err
		}
		devIDs = append(devIDs, item.DeviceID)
	}
	return encoded, len(payload.Items), devIDs, nil
}

func (managementIPTaskHandler) ParseDeviceIDs(task domain.WorkOrderTask) ([]uuid.UUID, error) {
	payload, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](task.Payload)
	if err != nil {
		return nil, err
	}
	out := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		out = append(out, item.DeviceID)
	}
	return deduplicateUUIDs(out), nil
}

func (managementIPTaskHandler) ValidateAndProject(task domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, reserved bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	payload, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](task.Payload)
	if err != nil {
		issue := proj.addIssue(task, nil, "payload", "INVALID_PAYLOAD", err.Error(), false)
		return domain.WorkOrderTaskPreview{TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence, Title: task.Title, State: task.State}, []ProjectionIssue{{Issue: issue}}
	}
	var all []ProjectionIssue
	taskIssues := make([]domain.MountIssue, 0)
	summary := make([]string, 0, len(payload.Items))
	add := func(devID *uuid.UUID, field, code, msg string, ext bool) {
		pi := proj.addIssue(task, devID, field, code, msg, ext)
		all = append(all, ProjectionIssue{Issue: pi, External: ext})
		taskIssues = append(taskIssues, pi)
	}

	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		devID := item.DeviceID
		if seen[devID] {
			add(&devID, "device_id", "DUPLICATE_DEVICE", "同一地址调整任务包含重复设备", false)
			continue
		}
		seen[devID] = true
		dp, ok := proj.Devices[devID]
		if !ok {
			add(&devID, "device_id", "DEVICE_NOT_FOUND", "设备不存在: "+devID.String(), false)
			continue
		}
		label := dp.DisplayLabel()
		if dp.HasOffboard {
			add(&devID, "device_id", "INCOMPATIBLE_TASKS", label+" 已规划下线，不可修改管理地址", false)
		}
		if dp.HasMount && task.StageOrder <= dp.MountStage {
			add(&devID, "stage_order", "WAVE_ORDER_VIOLATION", label+" 的管理地址调整必须在设备上架之后的波次执行", false)
		}
		if dp.HasRelocate && task.StageOrder <= dp.RelocateStage {
			add(&devID, "stage_order", "WAVE_ORDER_VIOLATION", label+" 的管理地址调整必须在位置调整之后的波次执行", false)
		}
		if claim, claimed := env.DeviceClaims[devID]; claimed && claim.OrderID != env.OrderID {
			add(&devID, "device_id", "DEVICE_CLAIMED", label+" 已被其他在途工单占用", true)
		}
		if dp.LifecycleState != domain.DeviceInService || dp.RackID == nil {
			add(&devID, "lifecycle_state", "INVALID_LIFECYCLE", label+" 需要处于已上架在服状态才能调整地址", false)
			continue
		}

		activeByID := make(map[uuid.UUID]ProjectedIP, len(dp.ActiveIPs))
		for _, ip := range dp.ActiveIPs {
			activeByID[ip.AddressID] = ip
		}
		releaseSet := make(map[uuid.UUID]bool)
		for _, relID := range item.ReleaseAddressIDs {
			if _, ok := activeByID[relID]; !ok {
				add(&devID, "release_address_ids", "INVALID_RELEASE_IP", label+" 待释放 IP 不在当前生效地址列表中", false)
			}
			releaseSet[relID] = true
		}
		plannedRoles := make(map[string]bool)
		plannedAddrs := make(map[string]bool, len(item.Addresses))
		for _, p := range item.Addresses {
			plannedAddrs[p.SubnetID.String()+"|"+p.Address] = true
			if isMountManagement(p.Role) {
				plannedRoles[p.Role] = true
			}
		}
		for _, ip := range dp.ActiveIPs {
			if plannedRoles[ip.Role] && !plannedAddrs[ip.SubnetID.String()+"|"+ip.Address] {
				releaseSet[ip.AddressID] = true
			}
		}

		plannedIPs := validatePlannedAddresses(task, devID, label, item.Addresses, dp.SecurityZoneID, env, proj, reserved, add)
		remaining := make([]ProjectedIP, 0, len(dp.ActiveIPs)+len(plannedIPs))
		for _, ip := range dp.ActiveIPs {
			if releaseSet[ip.AddressID] {
				delete(dp.PendingOldZoneIPs, ip.AddressID)
				proj.ReleasedAddrIDs[ip.AddressID] = true
				continue
			}
			remaining = append(remaining, ip)
		}
		dp.ActiveIPs = append(remaining, plannedIPs...)
		dp.IPStages = append(dp.IPStages, task.StageOrder)
		summary = append(summary, fmt.Sprintf("%s: 新配 %d 个 / 释放 %d 个 IP", label, len(item.Addresses), len(releaseSet)))
	}
	return domain.WorkOrderTaskPreview{
		TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence,
		Title: task.Title, State: task.State, ItemCount: len(payload.Items),
		Ready: len(taskIssues) == 0, Issues: taskIssues, SummaryLines: summary,
	}, all
}

func (managementIPTaskHandler) Reserve(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, _ *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	ipEvents := make([]domain.MountIPEvent, 0)
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))
	for _, item := range payload.Items {
		if err := repo.ClaimDevice(ctx, order.ID, task.ID, item.DeviceID, "management_ip"); err != nil {
			return err
		}
		reservedIPs, err := reserveTaskIPList(ctx, repo, env, order.ID, task.ID, action.ID, item.DeviceID, item.Addresses, now)
		if err != nil {
			return err
		}
		ipEvents = append(ipEvents, reservedIPs...)
		rawPayload, _ := json.Marshal(map[string]any{"device_id": item.DeviceID, "addresses": item.Addresses, "release_address_ids": item.ReleaseAddressIDs})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.management_ip.reserved", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	if err := repo.AppendIPHistory(ctx, ipEvents...); err != nil {
		return err
	}
	return repo.RecordOutbox(ctx, outbox...)
}

func (managementIPTaskHandler) ValidateFact(_ context.Context, _ domain.MountRepository, _ *domain.MountOrder, task domain.WorkOrderTask, _ uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, _ map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](task.Payload)
	if err != nil {
		return domain.MountExecutionFact{}, err
	}
	if input.DeviceID == nil {
		return domain.MountExecutionFact{}, workOrderParamError("地址调整执行结果必须指定设备")
	}
	var target *domain.ManagementIPTarget
	for i := range payload.Items {
		if payload.Items[i].DeviceID == *input.DeviceID {
			target = &payload.Items[i]
			break
		}
	}
	if target == nil {
		return domain.MountExecutionFact{}, workOrderParamError("设备不属于该地址调整任务")
	}
	if input.Outcome != "verified" && input.Outcome != "restored" {
		return domain.MountExecutionFact{}, workOrderParamError("地址调整结果仅支持 verified / restored")
	}
	if strings.TrimSpace(input.Evidence) == "" {
		return domain.MountExecutionFact{}, workOrderParamError("请填写现场核验说明")
	}
	if input.Outcome == "verified" && len(target.Addresses) > 0 && !input.NetworkVerified {
		return domain.MountExecutionFact{}, workOrderStateError("新分配地址必须通过网络可达验证")
	}
	eff := input.EffectiveAt
	if eff.IsZero() {
		eff = now
	}
	did := *input.DeviceID
	return domain.MountExecutionFact{
		OrderID: task.OrderID, TaskID: task.ID, DeviceID: &did, SubjectKey: did.String(),
		Outcome: input.Outcome, Evidence: strings.TrimSpace(input.Evidence),
		NetworkVerified: input.NetworkVerified, EffectiveAt: eff, RecordedBy: actor, RecordedAt: now,
		Payload: datatypes.JSON([]byte("{}")),
	}, nil
}

func (managementIPTaskHandler) IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool {
	payload, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](task.Payload)
	if err != nil || len(payload.Items) == 0 {
		return false
	}
	for _, item := range payload.Items {
		if f, ok := latest[factLookupKey(task.ID, item.DeviceID.String())]; !ok || f.Outcome != "verified" {
			return false
		}
	}
	return true
}

func (managementIPTaskHandler) CheckCancelable(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) error {
	payload, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		devIDs = append(devIDs, item.DeviceID)
	}
	return checkDeviceRestoredOrUntouched(task, devIDs, latest)
}

func (managementIPTaskHandler) Release(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, now time.Time) error {
	releasedIPs, err := repo.ReleaseTaskIPAllocations(ctx, order.ID, task.ID)
	if err != nil {
		return err
	}
	if err := recordReleasedIPHistory(ctx, repo, env, order.ID, task.ID, action.ID, releasedIPs, "reserved", now); err != nil {
		return err
	}
	return repo.ReleaseTaskClaims(ctx, order.ID, task.ID)
}

func (managementIPTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, latest map[string]domain.MountExecutionFact, proj *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	toRelease := make([]uuid.UUID, 0)
	metaByAddr := make(map[uuid.UUID]domain.WorkDeviceIP)
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))

	for _, item := range payload.Items {
		dev := env.Devices[item.DeviceID]
		dp := proj.Devices[item.DeviceID]
		roles := make(map[string]bool)
		for _, ip := range item.Addresses {
			if isMountManagement(ip.Role) {
				roles[ip.Role] = true
			}
		}
		releaseExplicit := make(map[uuid.UUID]bool, len(item.ReleaseAddressIDs))
		for _, rid := range item.ReleaseAddressIDs {
			releaseExplicit[rid] = true
		}
		for _, cur := range dev.AllocatedIPs {
			metaByAddr[cur.AddressID] = cur
			if releaseExplicit[cur.AddressID] || roles[cur.Role] {
				toRelease = append(toRelease, cur.AddressID)
			}
		}
		if err := repo.BumpDeviceVersion(ctx, item.DeviceID, dp.DeviceVersion); err != nil {
			return err
		}
		dp.DeviceVersion++
		rawPayload, _ := json.Marshal(map[string]any{"device_id": item.DeviceID, "addresses": item.Addresses})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.management_ip.completed", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	releasedRows, err := repo.ReleaseIPAllocationsByIDs(ctx, deduplicateUUIDs(toRelease), now)
	if err != nil {
		return err
	}
	relEvents := make([]domain.MountIPEvent, 0, len(releasedRows))
	for _, row := range releasedRows {
		meta := metaByAddr[row.AddressID]
		var fieldAt *time.Time
		if f, ok := latest[factLookupKey(task.ID, row.DeviceID.String())]; ok {
			t := f.EffectiveAt
			fieldAt = &t
		}
		relEvents = append(relEvents, domain.MountIPEvent{
			OrderID: order.ID, TaskID: task.ID, ActionID: action.ID, AddressID: row.AddressID,
			SubnetID: meta.SubnetID, DeviceID: row.DeviceID, Address: meta.Address, CIDR: meta.CIDR,
			Role: row.Role, Port: row.Port, FromState: "in_use", ToState: "free", FieldAt: fieldAt, EffectiveAt: now,
		})
	}
	if err := repo.AppendIPHistory(ctx, relEvents...); err != nil {
		return err
	}
	promotedRows, err := repo.PromoteTaskIPAllocations(ctx, order.ID, task.ID, now)
	if err != nil {
		return err
	}
	if err := recordPromotedIPHistory(ctx, repo, env, order.ID, task.ID, action.ID, promotedRows, latest, now); err != nil {
		return err
	}
	return repo.RecordOutbox(ctx, outbox...)
}

func reserveTaskIPList(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, orderID, taskID, actionID, devID uuid.UUID, plans []domain.MountAddressPlan, now time.Time) ([]domain.MountIPEvent, error) {
	events := make([]domain.MountIPEvent, 0, len(plans))
	for _, ipPlan := range plans {
		subnet := env.Subnets[ipPlan.SubnetID]
		num, err := poolNumber(&subnet, ipPlan.Address)
		if err != nil {
			return nil, err
		}
		addr := domain.IPAddress{SubnetID: subnet.ID, NetworkScopeID: subnet.NetworkScopeID, IPInteger: num}
		if existing, ok := env.AddressesByIP[domain.ScopeAddressKey{ScopeID: subnet.NetworkScopeID, IPInteger: num}]; ok {
			addr = existing
		}
		alloc := &domain.MountIPAllocation{
			OrderID: orderID, TaskID: taskID, DeviceID: devID, Role: ipPlan.Role, Port: ipPlan.Port,
		}
		if err := repo.UpsertAndReserveIPAddress(ctx, &addr, alloc); err != nil {
			return nil, err
		}
		events = append(events, domain.MountIPEvent{
			OrderID: orderID, TaskID: taskID, ActionID: actionID, AddressID: addr.ID,
			SubnetID: subnet.ID, DeviceID: devID, Address: ipPlan.Address, CIDR: subnet.CIDR,
			Role: ipPlan.Role, Port: ipPlan.Port, FromState: "free", ToState: "reserved", EffectiveAt: now,
		})
	}
	return events, nil
}

func validateRackSlots(
	task domain.WorkOrderTask,
	devID uuid.UUID,
	assetCode string,
	heightU int,
	rackID uuid.UUID,
	startUnit int,
	allowSameDeviceCurrent bool,
	env *ProjectionEnv,
	proj *OrderProjection,
	reserved bool,
	add func(*uuid.UUID, string, string, string, bool),
) (domain.MountRackOption, bool) {
	rack, ok := env.Racks[rackID]
	if !ok || !rack.Active {
		add(&devID, "rack_id", "RACK_UNAVAILABLE", "目标机柜不存在或已停用", false)
		return domain.MountRackOption{}, false
	}
	if startUnit < 1 || heightU < 1 || startUnit+heightU-1 > rack.HeightU {
		add(&devID, "start_unit", "RACK_OUT_OF_RANGE", fmt.Sprintf("%s 目标 U 位 %d–%d 超出机柜容量 (%dU)", assetCode, startUnit, startUnit+heightU-1, rack.HeightU), false)
		return rack, false
	}
	allocs := make(map[int]domain.RackUnitAllocation)
	for _, a := range env.RackAllocations[rackID] {
		allocs[a.Unit] = a
	}
	for u := startUnit; u < startUnit+heightU; u++ {
		key := RackUnitKey{RackID: rackID, Unit: u}
		if owner, taken := proj.ReservedUnits[key]; taken && owner != task.ID && !proj.ReleasedUnits[key] {
			add(&devID, "start_unit", "INTRA_ORDER_UNIT_CONFLICT", fmt.Sprintf("%s 规划的 %s U%d 与同工单其他任务冲突", assetCode, rack.Name, u), false)
			break
		}
		if existing, used := allocs[u]; used {
			ownedByTask := reserved && existing.OrderID != nil && *existing.OrderID == env.OrderID && existing.TaskID != nil && *existing.TaskID == task.ID
			ownedByDevice := allowSameDeviceCurrent && existing.State == "in_use" && existing.SubjectID == devID
			if !ownedByTask && !ownedByDevice {
				add(&devID, "start_unit", "UNIT_OCCUPIED", fmt.Sprintf("%s 规划的 %s U%d 已被占用", assetCode, rack.Name, u), true)
				break
			}
		}
	}
	return rack, true
}

func validatePlannedAddresses(
	task domain.WorkOrderTask,
	devID uuid.UUID,
	assetCode string,
	plans []domain.MountAddressPlan,
	rackZoneID *uuid.UUID,
	env *ProjectionEnv,
	proj *OrderProjection,
	reserved bool,
	add func(*uuid.UUID, string, string, string, bool),
) []ProjectedIP {
	out := make([]ProjectedIP, 0, len(plans))
	for _, plan := range plans {
		subnet, ok := env.Subnets[plan.SubnetID]
		if !ok || subnet.Status != 1 || !subnet.IsAllocatable || subnet.DeletedAt.Valid {
			add(&devID, "addresses", "SUBNET_UNAVAILABLE", assetCode+" 所选子网不存在或不可分配", false)
			continue
		}
		if rackZoneID == nil || subnet.SecurityZoneID != *rackZoneID {
			add(&devID, "addresses", "SUBNET_ZONE_MISMATCH", assetCode+" 所选子网 "+subnet.Name+" 不属于目标机柜安全区", false)
			continue
		}
		if !usableMountSubnet(plan.Role, subnet.UsageType) {
			add(&devID, "addresses", "SUBNET_USAGE_MISMATCH", assetCode+" 子网用途与角色 "+plan.Role+" 不匹配", false)
			continue
		}
		num, err := poolNumber(&subnet, plan.Address)
		if err != nil {
			add(&devID, "addresses", "INVALID_IP", err.Error(), false)
			continue
		}
		key := domain.ScopeAddressKey{ScopeID: subnet.NetworkScopeID, IPInteger: num}
		if prevTask, taken := proj.ReservedIPs[key]; taken && prevTask != task.ID {
			add(&devID, "addresses", "INTRA_ORDER_IP_CONFLICT", assetCode+" 规划的 IP "+plan.Address+" 在工单内重复", false)
			continue
		}
		var addrID uuid.UUID
		if existing, exists := env.AddressesByIP[key]; exists {
			addrID = existing.ID
			if env.ConflictedAddrIDs[existing.ID] {
				add(&devID, "addresses", "IP_CONFLICT", plan.Address+" 存在未解决的 IP 冲突", true)
			}
			if existing.ManuallyReserved {
				add(&devID, "addresses", "IP_MANUAL_RESERVED", plan.Address+" 已被手工保留", true)
			}
			if existing.AllocationState != "free" && !(reserved && env.OwnedIPTaskByAddrID[existing.ID] == task.ID) {
				add(&devID, "addresses", "IP_OCCUPIED", plan.Address+" 当前已被占用或预占", true)
			}
		}
		proj.ReservedIPs[key] = task.ID
		out = append(out, ProjectedIP{
			AddressID: addrID, SubnetID: subnet.ID, NetworkScopeID: subnet.NetworkScopeID,
			SecurityZoneID: &subnet.SecurityZoneID, IPInteger: num, Address: plan.Address, Role: plan.Role, Port: plan.Port,
		})
	}
	return out
}

func sameUUIDPtr(a, b *uuid.UUID) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func recordReleasedIPHistory(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, orderID, taskID, actionID uuid.UUID, rows []domain.MountIPAllocation, fromState string, now time.Time) error {
	if len(rows) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.AddressID)
	}
	addrs, err := repo.AddressesByIDs(ctx, ids)
	if err != nil {
		return err
	}
	events := make([]domain.MountIPEvent, 0, len(rows))
	for _, row := range rows {
		addr := addrs[row.AddressID]
		subnet := env.Subnets[addr.SubnetID]
		events = append(events, domain.MountIPEvent{
			OrderID: orderID, TaskID: taskID, ActionID: actionID, AddressID: row.AddressID,
			SubnetID: addr.SubnetID, DeviceID: row.DeviceID, Address: numberAddress(addr.IPInteger),
			CIDR: subnet.CIDR, Role: row.Role, Port: row.Port, FromState: fromState, ToState: "free", EffectiveAt: now,
		})
	}
	return repo.AppendIPHistory(ctx, events...)
}

func recordPromotedIPHistory(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, orderID, taskID, actionID uuid.UUID, rows []domain.MountIPAllocation, latest map[string]domain.MountExecutionFact, now time.Time) error {
	if len(rows) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.AddressID)
	}
	addrs, err := repo.AddressesByIDs(ctx, ids)
	if err != nil {
		return err
	}
	subIDs := make([]uuid.UUID, 0)
	for _, a := range addrs {
		if _, ok := env.Subnets[a.SubnetID]; !ok {
			subIDs = append(subIDs, a.SubnetID)
		}
	}
	extraSubs, err := repo.SubnetsByIDs(ctx, subIDs)
	if err != nil {
		return err
	}
	events := make([]domain.MountIPEvent, 0, len(rows))
	for _, row := range rows {
		addr := addrs[row.AddressID]
		subnet, ok := env.Subnets[addr.SubnetID]
		if !ok {
			subnet = extraSubs[addr.SubnetID]
		}
		var fieldAt *time.Time
		if f, ok := latest[factLookupKey(taskID, row.DeviceID.String())]; ok {
			t := f.EffectiveAt
			fieldAt = &t
		}
		events = append(events, domain.MountIPEvent{
			OrderID: orderID, TaskID: taskID, ActionID: actionID, AddressID: row.AddressID,
			SubnetID: addr.SubnetID, DeviceID: row.DeviceID, Address: numberAddress(addr.IPInteger),
			CIDR: subnet.CIDR, Role: row.Role, Port: row.Port, FromState: "reserved", ToState: "in_use",
			FieldAt: fieldAt, EffectiveAt: now,
		})
	}
	return repo.AppendIPHistory(ctx, events...)
}
