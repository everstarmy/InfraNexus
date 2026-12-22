package service

import (
	"context"
	json "encoding/json/v2"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

type configurationTaskHandler struct{}

func (configurationTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{
		TaskType:             domain.TaskDeviceConfiguration,
		Name:                 "硬件配置变更",
		Category:             "device_hardware",
		Description:          "对在库、待上架预占或已上架在服服务器执行硬件组件安装与拆除并留存配置履历",
		RequiresReservation:  true,
		SupportsAutoExecute:  false,
		DefaultExecutionMode: domain.ExecutionModeManual,
		AllowedDeviceStates:  []string{domain.DeviceInStock, domain.DeviceInService},
		SupportedOutcomes:    []string{"verified", "restored"},
		DefaultStageOrder:    2,
		SupportsDeviceReuse:  true,
	}
}

func (configurationTaskHandler) RequiresChangePermission() bool { return true }

func (configurationTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	payload, encoded, err := marshalTaskPayload[domain.ConfigurationTaskPayload](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	if len(payload.Items) == 0 || len(payload.Items) > 64 {
		return nil, 0, nil, workOrderParamError("配置变更任务明细数量须在 1 到 64 之间")
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	seenDev := make(map[uuid.UUID]bool, len(payload.Items))
	hasRemove := false
	for _, item := range payload.Items {
		if item.DeviceID == uuid.Nil || len(item.Parts) == 0 {
			return nil, 0, nil, workOrderParamError("配置变更明细必须指定设备与至少一条组件变更")
		}
		if seenDev[item.DeviceID] {
			return nil, 0, nil, workOrderParamError("同一配置变更任务不能包含重复设备")
		}
		if err := validateRepairParts(item.Parts); err != nil {
			return nil, 0, nil, err
		}
		seenDev[item.DeviceID] = true
		seenParts := make(map[uuid.UUID]bool, len(item.Parts))
		for _, p := range item.Parts {
			if p.PartID == uuid.Nil || (p.Operation != "install" && p.Operation != "remove") {
				return nil, 0, nil, workOrderParamError("组件变更仅支持 install / remove 操作")
			}
			if seenParts[p.PartID] {
				return nil, 0, nil, workOrderParamError("同一设备配置变更包含重复组件")
			}
			seenParts[p.PartID] = true
			if needsReturnLocation(p) {
				hasRemove = true
			}
		}
		devIDs = append(devIDs, item.DeviceID)
	}
	if hasRemove && (payload.Destination == nil || payload.Destination.WarehouseID == uuid.Nil) {
		return nil, 0, nil, workOrderParamError("拆除组件时必须指定回库目标位置")
	}
	return encoded, len(payload.Items), devIDs, nil
}

func (configurationTaskHandler) ParseDeviceIDs(task domain.WorkOrderTask) ([]uuid.UUID, error) {
	payload, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](task.Payload)
	if err != nil {
		return nil, err
	}
	out := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		out = append(out, item.DeviceID)
	}
	return deduplicateUUIDs(out), nil
}

func (configurationTaskHandler) ValidateAndProject(task domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, reserved bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	payload, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](task.Payload)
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

	hasRemove := false
	for _, item := range payload.Items {
		for _, p := range item.Parts {
			if needsReturnLocation(p) {
				hasRemove = true
				break
			}
		}
	}
	if hasRemove {
		if payload.Destination == nil {
			add(nil, "destination", "DESTINATION_REQUIRED", "存在拆下组件时必须指定回库位置", false)
		} else {
			key := locationKey(payload.Destination)
			if reason, exists := env.ValidLocations[key]; exists && reason != "" {
				add(nil, "destination", "INVALID_DESTINATION", reason, false)
			}
		}
	}

	for _, item := range payload.Items {
		devID := item.DeviceID
		dp, ok := proj.Devices[devID]
		if !ok {
			add(&devID, "device_id", "DEVICE_NOT_FOUND", "设备不存在: "+devID.String(), false)
			continue
		}
		label := dp.DisplayLabel()
		if dp.HasMount && task.StageOrder < dp.MountStage {
			add(&devID, "stage_order", "WAVE_ORDER_VIOLATION", label+" 的配置变更波次不能早于上架波次", false)
		}
		if claim, claimed := env.DeviceClaims[devID]; claimed && claim.OrderID != env.OrderID {
			add(&devID, "device_id", "DEVICE_CLAIMED", label+" 已被其他在途工单占用", true)
		}
		selfPreMount := reserved && dp.LifecycleState == domain.DevicePreMount && env.DeviceClaims[devID].OrderID == env.OrderID
		if dp.LifecycleState != domain.DeviceInStock && dp.LifecycleState != domain.DeviceInService && !selfPreMount {
			add(&devID, "lifecycle_state", "INVALID_LIFECYCLE", label+" 当前生命周期状态不支持配置变更", false)
		}

		slots := proj.InstalledSlots[devID]
		if slots == nil {
			slots = make(map[string]bool)
			proj.InstalledSlots[devID] = slots
		}
		installedParts := env.InstalledPartSlots[devID]
		devRevID := env.DeviceRevisionIDs[devID]

		for _, ch := range item.Parts {
			if prevTask, taken := proj.ReservedParts[ch.PartID]; taken && prevTask != task.ID {
				add(&devID, "parts", "INTRA_ORDER_PART_CONFLICT", "组件 "+ch.PartID.String()+" 在同一工单中被重复规划", false)
				continue
			}
			if claim, claimed := env.PartClaims[ch.PartID]; claimed && (claim.OrderID != env.OrderID || (reserved && claim.TaskID != task.ID)) {
				add(&devID, "parts", "PART_CLAIMED", "组件已被其他在途工单或任务占用", true)
			}
			part, ok := env.Parts[ch.PartID]
			if !ok {
				add(&devID, "parts", "PART_NOT_FOUND", "组件不存在: "+ch.PartID.String(), false)
				continue
			}
			if ch.Repair != nil && ch.Repair.StockPartID != nil {
				stock, found := env.Parts[*ch.Repair.StockPartID]
				if found && stock.PartModelRevisionID != part.PartModelRevisionID {
					add(&devID, "parts", "REPAIR_MODEL_MISMATCH", "维修垫件须与故障件型号版本一致", false)
				}
			}
			if ch.Operation == "remove" {
				if part.Placement != "installed" || part.DeviceID == nil || *part.DeviceID != devID {
					add(&devID, "parts", "PART_NOT_INSTALLED", part.InternalCode+" 当前未安装在该设备上", false)
				} else if slot, hasSlot := installedParts[ch.PartID]; hasSlot && slot != "" {
					if err := repairSlot(item.Parts, ch, slot); err != nil {
						add(&devID, "parts", "REPAIR_SLOT_MISMATCH", "维修垫件必须安装到故障件原槽位", false)
					}
					if ch.Repair == nil || ch.Repair.Source != "vendor" {
						delete(slots, slot)
					}
				}
			} else {
				if part.Placement != "stored" {
					add(&devID, "parts", "PART_NOT_STORED", part.InternalCode+" 当前不在库", false)
				}
				if env.CompatibleParts != nil && devRevID != uuid.Nil {
					if !env.CompatibleParts[CompatPairKey{DeviceRevisionID: devRevID, PartRevisionID: part.PartModelRevisionID}] {
						add(&devID, "parts", "INCOMPATIBLE_COMPONENT", part.InternalCode+" 缺少已确认的机型兼容关系", false)
					}
				}
				if ch.SlotKey != "" {
					if slots[ch.SlotKey] {
						add(&devID, "parts", "SLOT_OCCUPIED", label+" 的槽位 "+ch.SlotKey+" 已占用", false)
					}
					slots[ch.SlotKey] = true
				}
			}
			proj.ReservedParts[ch.PartID] = task.ID
		}
		dp.ConfigStages = append(dp.ConfigStages, task.StageOrder)
		summary = append(summary, fmt.Sprintf("%s: %d 项组件变更", label, len(item.Parts)))
	}
	return domain.WorkOrderTaskPreview{
		TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence,
		Title: task.Title, State: task.State, ItemCount: len(payload.Items),
		Ready: len(taskIssues) == 0, Issues: taskIssues, SummaryLines: summary,
	}, all
}

func (configurationTaskHandler) Reserve(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	for _, item := range payload.Items {
		if err := repo.ClaimDevice(ctx, order.ID, task.ID, item.DeviceID, "configuration"); err != nil {
			return err
		}
		for _, ch := range item.Parts {
			if err := repo.ClaimPart(ctx, &domain.WorkPartClaim{
				OrderID: order.ID, TaskID: task.ID, DeviceID: item.DeviceID, PartID: ch.PartID, Operation: ch.Operation, CreatedAt: now,
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (configurationTaskHandler) ValidateFact(_ context.Context, _ domain.MountRepository, _ *domain.MountOrder, task domain.WorkOrderTask, _ uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, _ map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](task.Payload)
	if err != nil {
		return domain.MountExecutionFact{}, err
	}
	if input.DeviceID == nil {
		return domain.MountExecutionFact{}, workOrderParamError("配置变更执行结果必须指定设备")
	}
	found := false
	for _, item := range payload.Items {
		if item.DeviceID == *input.DeviceID {
			found = true
			break
		}
	}
	if !found {
		return domain.MountExecutionFact{}, workOrderParamError("设备不属于该配置变更任务")
	}
	if input.Outcome != "verified" && input.Outcome != "restored" {
		return domain.MountExecutionFact{}, workOrderParamError("配置变更结果仅支持 verified / restored")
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

func (configurationTaskHandler) IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool {
	payload, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](task.Payload)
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

func (configurationTaskHandler) CheckCancelable(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) error {
	payload, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		devIDs = append(devIDs, item.DeviceID)
	}
	return checkDeviceRestoredOrUntouched(task, devIDs, latest)
}

func (configurationTaskHandler) Release(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ time.Time) error {
	if err := repo.ReleaseTaskPartClaims(ctx, order.ID, task.ID); err != nil {
		return err
	}
	return repo.ReleaseTaskClaims(ctx, order.ID, task.ID)
}

func (configurationTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, latest map[string]domain.MountExecutionFact, proj *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	r := repo.AssetRecords(ctx)
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))
	for _, item := range payload.Items {
		fieldAt := now
		if f, ok := latest[factLookupKey(task.ID, item.DeviceID.String())]; ok {
			fieldAt = f.EffectiveAt
		}
		dp := proj.Devices[item.DeviceID]
		if err := applyWorkParts(ctx, r, order.ID, action.ActorID, item.DeviceID, item.Parts, payload.Destination, dp, fieldAt, now); err != nil {
			return err
		}
		rawPayload, _ := json.Marshal(map[string]any{"device_id": item.DeviceID, "parts": item.Parts})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.configuration.completed", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	return repo.RecordOutbox(ctx, outbox...)
}

type warrantyTaskHandler struct{}

func (warrantyTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{
		TaskType:             domain.TaskDeviceWarranty,
		Name:                 "批量更新维保",
		Category:             "device_service",
		Description:          "批量调整服务器维保周期、起止日期及服务商信息",
		RequiresReservation:  false,
		SupportsAutoExecute:  true,
		DefaultExecutionMode: domain.ExecutionModeAuto,
		AllowedDeviceStates:  []string{domain.DeviceInStock, domain.DeviceInService},
		SupportedOutcomes:    []string{"verified", "restored"},
		DefaultStageOrder:    2,
		SupportsDeviceReuse:  true,
	}
}

func (warrantyTaskHandler) RequiresChangePermission() bool { return true }

func (warrantyTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	payload, encoded, err := marshalTaskPayload[domain.WarrantyTaskPayload](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	if payload.Warranty == nil {
		return nil, 0, nil, workOrderParamError("必须提供维保条款")
	}
	if payload.Warranty != nil && payload.Warranty.Months == 0 && payload.Warranty.StartDate == nil {
		return nil, 0, nil, workOrderParamError("维保合同须指定维保月数或固定日期")
	}
	if err := validateWarrantyInput(payload.Warranty); err != nil {
		return nil, 0, nil, err
	}
	if len(payload.Items) == 0 || len(payload.Items) > 64 {
		return nil, 0, nil, workOrderParamError("维保变更明细数量须在 1 到 64 之间")
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		if item.DeviceID == uuid.Nil {
			return nil, 0, nil, workOrderParamError("维保变更明细缺少有效设备")
		}
		if seen[item.DeviceID] {
			return nil, 0, nil, workOrderParamError("同一维保变更任务不能包含重复设备")
		}
		seen[item.DeviceID] = true
		devIDs = append(devIDs, item.DeviceID)
	}
	return encoded, len(payload.Items), devIDs, nil
}

func (warrantyTaskHandler) ParseDeviceIDs(task domain.WorkOrderTask) ([]uuid.UUID, error) {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
	if err != nil {
		return nil, err
	}
	out := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		out = append(out, item.DeviceID)
	}
	return deduplicateUUIDs(out), nil
}

func (warrantyTaskHandler) ValidateAndProject(task domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, reserved bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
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
	if payload.Warranty == nil {
		add(nil, "warranty", "MISSING_WARRANTY", "缺少维保条款", false)
	} else if err := validateWarrantyInput(payload.Warranty); err != nil {
		add(nil, "warranty", "INVALID_WARRANTY", err.Error(), false)
	}

	for _, item := range payload.Items {
		devID := item.DeviceID
		dp, ok := proj.Devices[devID]
		if !ok {
			add(&devID, "device_id", "DEVICE_NOT_FOUND", "设备不存在: "+devID.String(), false)
			continue
		}
		label := dp.DisplayLabel()
		if dp.HasMount && task.StageOrder < dp.MountStage {
			add(&devID, "stage_order", "WAVE_ORDER_VIOLATION", label+" 的维保调整波次不能早于上架波次", false)
		}
		if claim, claimed := env.DeviceClaims[devID]; claimed && claim.OrderID != env.OrderID {
			add(&devID, "device_id", "DEVICE_CLAIMED", label+" 已被其他在途工单占用", true)
		}
		selfPreMount := reserved && dp.LifecycleState == domain.DevicePreMount && env.DeviceClaims[devID].OrderID == env.OrderID
		if dp.LifecycleState != domain.DeviceInStock && dp.LifecycleState != domain.DeviceInService && !selfPreMount {
			add(&devID, "lifecycle_state", "INVALID_LIFECYCLE", label+" 当前生命周期状态不支持更新维保", false)
		}
		dp.WarrantyStages = append(dp.WarrantyStages, task.StageOrder)
		summary = append(summary, label+" → 维保更新")
	}
	return domain.WorkOrderTaskPreview{
		TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence,
		Title: task.Title, State: task.State, ItemCount: len(payload.Items),
		Ready: len(taskIssues) == 0, Issues: taskIssues, SummaryLines: summary,
	}, all
}

func (warrantyTaskHandler) Reserve(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ *OrderProjection, _ time.Time) error {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	for _, item := range payload.Items {
		if err := repo.ClaimDevice(ctx, order.ID, task.ID, item.DeviceID, "warranty"); err != nil {
			return err
		}
	}
	return nil
}

func (warrantyTaskHandler) ValidateFact(_ context.Context, _ domain.MountRepository, _ *domain.MountOrder, task domain.WorkOrderTask, _ uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, _ map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
	if err != nil {
		return domain.MountExecutionFact{}, err
	}
	if input.DeviceID == nil {
		return domain.MountExecutionFact{}, workOrderParamError("维保变更执行结果必须指定设备")
	}
	found := false
	for _, item := range payload.Items {
		if item.DeviceID == *input.DeviceID {
			found = true
			break
		}
	}
	if !found {
		return domain.MountExecutionFact{}, workOrderParamError("设备不属于该维保变更任务")
	}
	if input.Outcome != "verified" && input.Outcome != "restored" {
		return domain.MountExecutionFact{}, workOrderParamError("维保变更结果仅支持 verified / restored")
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

func (warrantyTaskHandler) IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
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

func (warrantyTaskHandler) CheckCancelable(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) error {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		devIDs = append(devIDs, item.DeviceID)
	}
	return checkDeviceRestoredOrUntouched(task, devIDs, latest)
}

func (warrantyTaskHandler) Release(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ time.Time) error {
	return repo.ReleaseTaskClaims(ctx, order.ID, task.ID)
}

func (warrantyTaskHandler) AutoExecute(_ context.Context, _ domain.MountRepository, _ *ProjectionEnv, _ *domain.MountOrder, task domain.WorkOrderTask, actionID uuid.UUID, actor uuid.UUID, _ map[string]domain.MountExecutionFact, now time.Time) ([]domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
	if err != nil {
		return nil, err
	}
	facts := make([]domain.MountExecutionFact, 0, len(payload.Items))
	for _, item := range payload.Items {
		did := item.DeviceID
		facts = append(facts, domain.MountExecutionFact{
			OrderID:         task.OrderID,
			TaskID:          task.ID,
			DeviceID:        &did,
			SubjectKey:      did.String(),
			Outcome:         "verified",
			Evidence:        "系统自动执行：维保变更方案已核验并生成归档事实",
			NetworkVerified: false,
			EffectiveAt:     now,
			RecordedBy:      actor,
			RecordedAt:      now,
			Payload:         datatypes.JSON([]byte("{}")),
		})
	}
	return facts, nil
}

func (warrantyTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, _ map[string]domain.MountExecutionFact, proj *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	if payload.Warranty == nil {
		return workOrderParamError("缺少维保条款")
	}
	terms := acceptedWarranty(*payload.Warranty, now)
	r := repo.AssetRecords(ctx)
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))
	for _, item := range payload.Items {
		dp := proj.Devices[item.DeviceID]
		prev := env.Devices[item.DeviceID].Warranty
		if err := repo.UpdateDeviceWarranty(ctx, item.DeviceID, task.ID, order.ID, terms, dp.DeviceVersion); err != nil {
			return err
		}
		dp.DeviceVersion++
		if _, err := workAssetAudit(ctx, r, order.ID, action.ActorID, item.DeviceID, "device_warranty_change",
			map[string]any{"warranty": prev}, map[string]any{"order_id": order.ID, "warranty": terms}); err != nil {
			return err
		}
		rawPayload, _ := json.Marshal(map[string]any{"device_id": item.DeviceID, "warranty": terms})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.warranty.completed", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	return repo.RecordOutbox(ctx, outbox...)
}

type offboardTaskHandler struct{}

func (offboardTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{
		TaskType:             domain.TaskDeviceOffboard,
		Name:                 "设备下线",
		Category:             "device_lifecycle",
		Description:          "按断电->释放IP->拆机出柜->回库验收入序执行在服设备下线退网",
		RequiresReservation:  false,
		SupportsAutoExecute:  false,
		DefaultExecutionMode: domain.ExecutionModeManual,
		AllowedDeviceStates:  []string{domain.DeviceInService},
		SupportedOutcomes:    []string{"powered_off", "ips_released", "dismounted", "stored"},
		DefaultStageOrder:    1,
		SupportsDeviceReuse:  true,
	}
}

func (offboardTaskHandler) RequiresChangePermission() bool { return true }

func (offboardTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	payload, encoded, err := marshalTaskPayload[domain.OffboardTaskPayload](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	if payload.Destination == nil || payload.Destination.WarehouseID == uuid.Nil {
		return nil, 0, nil, workOrderParamError("设备下线必须指定回库目标位置")
	}
	if len(payload.Items) == 0 || len(payload.Items) > 64 {
		return nil, 0, nil, workOrderParamError("设备下线明细数量须在 1 到 64 之间")
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	seen := make(map[uuid.UUID]bool, len(payload.Items))
	for _, item := range payload.Items {
		if item.DeviceID == uuid.Nil {
			return nil, 0, nil, workOrderParamError("设备下线明细缺少有效设备")
		}
		if seen[item.DeviceID] {
			return nil, 0, nil, workOrderParamError("同一设备下线任务不能包含重复设备")
		}
		seen[item.DeviceID] = true
		devIDs = append(devIDs, item.DeviceID)
	}
	return encoded, len(payload.Items), devIDs, nil
}

func (offboardTaskHandler) ParseDeviceIDs(task domain.WorkOrderTask) ([]uuid.UUID, error) {
	payload, _, err := marshalTaskPayload[domain.OffboardTaskPayload](task.Payload)
	if err != nil {
		return nil, err
	}
	out := make([]uuid.UUID, 0, len(payload.Items))
	for _, item := range payload.Items {
		out = append(out, item.DeviceID)
	}
	return deduplicateUUIDs(out), nil
}

func (offboardTaskHandler) ValidateAndProject(task domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, _ bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	payload, _, err := marshalTaskPayload[domain.OffboardTaskPayload](task.Payload)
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

	if payload.Destination == nil {
		add(nil, "destination", "DESTINATION_REQUIRED", "设备下线必须指定回库目标位置", false)
	} else if reason, exists := env.ValidLocations[locationKey(payload.Destination)]; exists && reason != "" {
		add(nil, "destination", "INVALID_DESTINATION", reason, false)
	}

	for _, item := range payload.Items {
		devID := item.DeviceID
		dp, ok := proj.Devices[devID]
		if !ok {
			add(&devID, "device_id", "DEVICE_NOT_FOUND", "设备不存在: "+devID.String(), false)
			continue
		}
		label := dp.DisplayLabel()
		if dp.HasOffboard {
			add(&devID, "device_id", "DUPLICATE_OFFBOARD", label+" 在同一工单中不能安排多次下线", false)
		}
		if dp.HasMount {
			add(&devID, "device_id", "INCOMPATIBLE_TASKS", label+" 不能在同一工单同时上架与下线", false)
		}
		if dp.HasRelocate || len(dp.IPStages) > 0 {
			add(&devID, "device_id", "INCOMPATIBLE_TASKS", label+" 不能将下线与迁柜或改管理地址合并到同一工单", false)
		}
		if claim, claimed := env.DeviceClaims[devID]; claimed && claim.OrderID != env.OrderID {
			add(&devID, "device_id", "DEVICE_CLAIMED", label+" 已被其他在途工单占用", true)
		}
		if dp.LifecycleState != domain.DeviceInService {
			add(&devID, "lifecycle_state", "INVALID_LIFECYCLE", label+" 仅在服设备支持下线", false)
		}
		dp.HasOffboard = true
		dp.OffboardStage = task.StageOrder
		dp.LifecycleState = domain.DeviceInStock
		dp.RackID = nil
		dp.StartUnit = nil
		dp.ActiveIPs = nil
		summary = append(summary, label+" → 下线回库")
	}
	return domain.WorkOrderTaskPreview{
		TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence,
		Title: task.Title, State: task.State, ItemCount: len(payload.Items),
		Ready: len(taskIssues) == 0, Issues: taskIssues, SummaryLines: summary,
	}, all
}

func (offboardTaskHandler) Reserve(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ *OrderProjection, _ time.Time) error {
	payload, _, err := marshalTaskPayload[domain.OffboardTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	for _, item := range payload.Items {
		if err := repo.ClaimDevice(ctx, order.ID, task.ID, item.DeviceID, "offboard"); err != nil {
			return err
		}
	}
	return nil
}

func (offboardTaskHandler) ValidateFact(ctx context.Context, repo domain.MountRepository, order *domain.MountOrder, task domain.WorkOrderTask, actionID uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, existing map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.OffboardTaskPayload](task.Payload)
	if err != nil {
		return domain.MountExecutionFact{}, err
	}
	if input.DeviceID == nil {
		return domain.MountExecutionFact{}, workOrderParamError("下线执行结果必须指定设备")
	}
	did := *input.DeviceID
	found := false
	for _, item := range payload.Items {
		if item.DeviceID == did {
			found = true
			break
		}
	}
	if !found {
		return domain.MountExecutionFact{}, workOrderParamError("设备不属于该下线任务")
	}
	if strings.TrimSpace(input.Evidence) == "" {
		return domain.MountExecutionFact{}, workOrderParamError("请填写现场核验说明")
	}
	eff := input.EffectiveAt
	if eff.IsZero() {
		eff = now
	}
	prev, hasPrev := existing[factLookupKey(task.ID, did.String())]
	requiredPrev := map[string]string{
		"powered_off":  "",
		"ips_released": "powered_off",
		"dismounted":   "ips_released",
		"stored":       "dismounted",
	}
	wantPrev, validOutcome := requiredPrev[input.Outcome]
	if !validOutcome {
		return domain.MountExecutionFact{}, workOrderParamError("下线结果仅支持 powered_off / ips_released / dismounted / stored")
	}
	if (wantPrev == "" && hasPrev) || (wantPrev != "" && (!hasPrev || prev.Outcome != wantPrev)) {
		return domain.MountExecutionFact{}, workOrderStateError("未完成下线工单的上一环节，不能跳过步骤")
	}
	if input.Outcome == "ips_released" {
		ipMap, err := repo.DeviceIPsByDevices(ctx, []uuid.UUID{did})
		if err != nil {
			return domain.MountExecutionFact{}, err
		}
		curIPs := ipMap[did]
		addrIDs := make([]uuid.UUID, 0, len(curIPs))
		metaByAddr := make(map[uuid.UUID]domain.WorkDeviceIP, len(curIPs))
		for _, ip := range curIPs {
			addrIDs = append(addrIDs, ip.AddressID)
			metaByAddr[ip.AddressID] = ip
		}
		releasedRows, err := repo.ReleaseIPAllocationsByIDs(ctx, addrIDs, now)
		if err != nil {
			return domain.MountExecutionFact{}, err
		}
		events := make([]domain.MountIPEvent, 0, len(releasedRows))
		for _, row := range releasedRows {
			meta := metaByAddr[row.AddressID]
			events = append(events, domain.MountIPEvent{
				OrderID: order.ID, TaskID: task.ID, ActionID: actionID, AddressID: row.AddressID,
				SubnetID: meta.SubnetID, DeviceID: row.DeviceID, Address: meta.Address, CIDR: meta.CIDR,
				Role: row.Role, Port: row.Port, FromState: "in_use", ToState: "free", FieldAt: &eff, EffectiveAt: now,
			})
		}
		if err := repo.AppendIPHistory(ctx, events...); err != nil {
			return domain.MountExecutionFact{}, err
		}
	} else if input.Outcome == "dismounted" {
		deleted, err := repo.DeleteRackUnitsByDevice(ctx, did)
		if err != nil {
			return domain.MountExecutionFact{}, err
		}
		if len(deleted) > 0 {
			rackID := deleted[0].RackID
			minUnit := deleted[0].Unit
			for _, u := range deleted {
				if u.Unit < minUnit {
					minUnit = u.Unit
				}
			}
			racks, err := repo.RackInfos(ctx, []uuid.UUID{rackID})
			if err != nil {
				return domain.MountExecutionFact{}, err
			}
			if err := repo.AppendPositionHistory(ctx, domain.MountPositionEvent{
				OrderID: order.ID, TaskID: task.ID, ActionID: actionID, DeviceID: did,
				RackID: rackID, RackPath: racks[rackID].Path, StartUnit: minUnit, HeightU: len(deleted),
				State: "released", FieldAt: &eff, EffectiveAt: now,
			}); err != nil {
				return domain.MountExecutionFact{}, err
			}
		}
	}
	return domain.MountExecutionFact{
		OrderID: task.OrderID, TaskID: task.ID, DeviceID: &did, SubjectKey: did.String(),
		Outcome: input.Outcome, Evidence: strings.TrimSpace(input.Evidence),
		NetworkVerified: input.NetworkVerified, EffectiveAt: eff, RecordedBy: actor, RecordedAt: now,
		Payload: datatypes.JSON([]byte("{}")),
	}, nil
}

func (offboardTaskHandler) IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool {
	payload, _, err := marshalTaskPayload[domain.OffboardTaskPayload](task.Payload)
	if err != nil || len(payload.Items) == 0 {
		return false
	}
	for _, item := range payload.Items {
		if f, ok := latest[factLookupKey(task.ID, item.DeviceID.String())]; !ok || f.Outcome != "stored" {
			return false
		}
	}
	return true
}

func (offboardTaskHandler) CheckCancelable(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) error {
	payload, _, err := marshalTaskPayload[domain.OffboardTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	for _, item := range payload.Items {
		if _, touched := latest[factLookupKey(task.ID, item.DeviceID.String())]; touched {
			return workOrderStateError("已有现场下线记录，不可局部撤销，请继续完成剩余下线步骤")
		}
	}
	return nil
}

func (offboardTaskHandler) Release(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, _ *domain.MountAction, _ time.Time) error {
	return repo.ReleaseTaskClaims(ctx, order.ID, task.ID)
}

func (offboardTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, _ map[string]domain.MountExecutionFact, proj *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.OffboardTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	r := repo.AssetRecords(ctx)
	custody, err := assetLocation(ctx, r, payload.Destination)
	if err != nil {
		return err
	}
	devIDs := make([]uuid.UUID, 0, len(payload.Items))
	versions := make(map[uuid.UUID]int64, len(payload.Items))
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))
	for _, item := range payload.Items {
		dp := proj.Devices[item.DeviceID]
		devIDs = append(devIDs, item.DeviceID)
		versions[item.DeviceID] = dp.DeviceVersion
		if _, err := workAssetAudit(ctx, r, order.ID, action.ActorID, item.DeviceID, "device_offboard",
			map[string]any{"lifecycle_state": domain.DeviceInService},
			map[string]any{"order_id": order.ID, "lifecycle_state": domain.DeviceInStock, "custody_location_id": custody}); err != nil {
			return err
		}
		rawPayload, _ := json.Marshal(map[string]any{"device_id": item.DeviceID, "custody_location_id": custody})
		tid, did := task.ID, item.DeviceID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: &did,
			SubjectKey: did.String(), EventType: "asset.offboard.completed", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	if err := repo.SetDevicesLifecycle(ctx, devIDs, domain.DeviceInService, domain.DeviceInStock, false, custody, versions); err != nil {
		return err
	}
	for _, id := range devIDs {
		proj.Devices[id].DeviceVersion++
	}
	return repo.RecordOutbox(ctx, outbox...)
}

type manualTaskHandler struct{}

func (manualTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{
		TaskType:             domain.TaskGenericManual,
		Name:                 "通用人工检查",
		Category:             "manual_checklist",
		Description:          "不绑定特定设备资源，用于变更窗口通知、联调确认、合规放行等自定义检查清单",
		RequiresReservation:  false,
		SupportsAutoExecute:  false,
		DefaultExecutionMode: domain.ExecutionModeManual,
		AllowedDeviceStates:  []string{},
		SupportedOutcomes:    []string{"completed", "skipped", "restored"},
		DefaultStageOrder:    3,
		SupportsDeviceReuse:  false,
	}
}

func (manualTaskHandler) RequiresChangePermission() bool { return false }

func (manualTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	payload, encoded, err := marshalTaskPayload[domain.ManualTaskPayload](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	if len(payload.Items) == 0 || len(payload.Items) > 64 {
		return nil, 0, nil, workOrderParamError("人工检查任务至少包含 1 项且不超过 64 项检查内容")
	}
	seen := make(map[string]bool, len(payload.Items))
	for _, item := range payload.Items {
		key := strings.TrimSpace(item.ItemKey)
		if key == "" || utf8.RuneCountInString(key) > 64 {
			return nil, 0, nil, workOrderParamError("检查项编码 item_key 不能为空且不超过 64 字符")
		}
		if strings.TrimSpace(item.Label) == "" || utf8.RuneCountInString(item.Label) > 256 {
			return nil, 0, nil, workOrderParamError("检查项名称不能为空且不超过 256 字符")
		}
		if seen[key] {
			return nil, 0, nil, workOrderParamError("人工检查项 item_key 不能重复: " + key)
		}
		seen[key] = true
	}
	return encoded, len(payload.Items), nil, nil
}

func (manualTaskHandler) ParseDeviceIDs(_ domain.WorkOrderTask) ([]uuid.UUID, error) {
	return nil, nil
}

func (manualTaskHandler) ValidateAndProject(task domain.WorkOrderTask, _ *ProjectionEnv, proj *OrderProjection, _ bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	payload, _, err := marshalTaskPayload[domain.ManualTaskPayload](task.Payload)
	if err != nil {
		issue := proj.addIssue(task, nil, "payload", "INVALID_PAYLOAD", err.Error(), false)
		return domain.WorkOrderTaskPreview{TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence, Title: task.Title, State: task.State}, []ProjectionIssue{{Issue: issue}}
	}
	summary := make([]string, 0, len(payload.Items))
	for _, item := range payload.Items {
		req := "可选"
		if item.Required {
			req = "必检"
		}
		summary = append(summary, fmt.Sprintf("[%s] %s", req, item.Label))
	}
	return domain.WorkOrderTaskPreview{
		TaskID: task.ID, TaskType: task.TaskType, StageOrder: task.StageOrder, Sequence: task.Sequence,
		Title: task.Title, State: task.State, ItemCount: len(payload.Items),
		Ready: len(payload.Items) > 0, Issues: []domain.MountIssue{}, SummaryLines: summary,
	}, nil
}

func (manualTaskHandler) Reserve(_ context.Context, _ domain.MountRepository, _ *ProjectionEnv, _ *domain.MountOrder, _ domain.WorkOrderTask, _ *domain.MountAction, _ *OrderProjection, _ time.Time) error {
	return nil
}

func (manualTaskHandler) ValidateFact(ctx context.Context, repo domain.MountRepository, order *domain.MountOrder, task domain.WorkOrderTask, _ uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, _ map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	payload, _, err := marshalTaskPayload[domain.ManualTaskPayload](task.Payload)
	if err != nil {
		return domain.MountExecutionFact{}, err
	}
	if input.DeviceID != nil && *input.DeviceID != uuid.Nil {
		return domain.MountExecutionFact{}, workOrderParamError("通用人工检查任务不应绑定设备 ID")
	}
	key := strings.TrimSpace(input.SubjectKey)
	var target *domain.ManualChecklistItem
	for i := range payload.Items {
		if payload.Items[i].ItemKey == key {
			target = &payload.Items[i]
			break
		}
	}
	if target == nil {
		return domain.MountExecutionFact{}, workOrderParamError("未找到对应的检查项编码: " + key)
	}
	if input.Outcome != "completed" && input.Outcome != "skipped" && input.Outcome != "restored" {
		return domain.MountExecutionFact{}, workOrderParamError("人工检查结果仅支持 completed / skipped / restored")
	}
	if input.Outcome == "skipped" && target.Required {
		return domain.MountExecutionFact{}, workOrderStateError("必检项目「" + target.Label + "」不能跳过")
	}
	if strings.TrimSpace(input.Evidence) == "" {
		return domain.MountExecutionFact{}, workOrderParamError("请填写人工确认或跳过说明")
	}
	record := datatypes.JSON([]byte("{}"))
	if target.CorrectionMode != "" && input.Outcome == "completed" {
		_, record, err = verifyDiskCorrection(ctx, repo, order, key, input.Payload)
		if err != nil {
			return domain.MountExecutionFact{}, err
		}
	}
	eff := input.EffectiveAt
	if eff.IsZero() {
		eff = now
	}
	return domain.MountExecutionFact{
		OrderID: task.OrderID, TaskID: task.ID, DeviceID: nil, SubjectKey: key,
		Outcome: input.Outcome, Evidence: strings.TrimSpace(input.Evidence),
		NetworkVerified: false, EffectiveAt: eff, RecordedBy: actor, RecordedAt: now,
		Payload: record,
	}, nil
}

func (manualTaskHandler) IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool {
	payload, _, err := marshalTaskPayload[domain.ManualTaskPayload](task.Payload)
	if err != nil || len(payload.Items) == 0 {
		return false
	}
	for _, item := range payload.Items {
		f, ok := latest[factLookupKey(task.ID, item.ItemKey)]
		if !ok {
			return false
		}
		if item.Required && f.Outcome != "completed" {
			return false
		}
		if !item.Required && f.Outcome != "completed" && f.Outcome != "skipped" {
			return false
		}
	}
	return true
}

func (manualTaskHandler) CheckCancelable(_ domain.WorkOrderTask, _ map[string]domain.MountExecutionFact) error {
	return nil
}

func (manualTaskHandler) Release(_ context.Context, _ domain.MountRepository, _ *ProjectionEnv, _ *domain.MountOrder, _ domain.WorkOrderTask, _ *domain.MountAction, _ time.Time) error {
	return nil
}

func (manualTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, latest map[string]domain.MountExecutionFact, _ *OrderProjection, now time.Time) error {
	payload, _, err := marshalTaskPayload[domain.ManualTaskPayload](task.Payload)
	if err != nil {
		return err
	}
	outbox := make([]domain.LifecycleOutbox, 0, len(payload.Items))
	for _, item := range payload.Items {
		if item.CorrectionMode != "" {
			if err := applyDiskCorrection(ctx, repo, order, latest[factLookupKey(task.ID, item.ItemKey)], action, now); err != nil {
				return err
			}
		}
		rawPayload, _ := json.Marshal(map[string]any{"item_key": item.ItemKey, "label": item.Label})
		tid := task.ID
		outbox = append(outbox, domain.LifecycleOutbox{
			OrderID: order.ID, TaskID: &tid, ActionID: action.ID, DeviceID: nil,
			SubjectKey: item.ItemKey, EventType: "work_order.manual.completed", Payload: datatypes.JSON(rawPayload), CreatedAt: now,
		})
	}
	return repo.RecordOutbox(ctx, outbox...)
}

func locationKey(loc *domain.AssetLocation) LocationCheckKey {
	var binID uuid.UUID
	if loc != nil && loc.BinID != nil {
		binID = *loc.BinID
	}
	var whID uuid.UUID
	if loc != nil {
		whID = loc.WarehouseID
	}
	return LocationCheckKey{WarehouseID: whID, BinID: binID}
}

func validateWarrantyInput(w *domain.WarrantyTerms) error {
	if w == nil {
		return workOrderParamError("维保条款不能为空")
	}
	if w.Months < 0 || w.Months > 600 || (w.StartDate == nil) != (w.EndDate == nil) || (w.StartDate != nil && w.Months != 0) {
		return workOrderParamError("请选择验收起算月数或合同固定日期")
	}
	if w.StartDate != nil {
		start, err := time.Parse(time.DateOnly, string(*w.StartDate))
		if err != nil {
			return workOrderParamError("维保开始日期无效")
		}
		end, err := time.Parse(time.DateOnly, string(*w.EndDate))
		if err != nil || end.Before(start) {
			return workOrderParamError("维保结束日期无效")
		}
	}
	if err := assetText(w.ContractNo, 128, false); err != nil {
		return err
	}
	if err := assetText(w.SLA, 256, false); err != nil {
		return err
	}
	if utf8.RuneCountInString(w.Provider) > 128 {
		return workOrderParamError("维保服务商名称不能超过 128 字符")
	}
	return nil
}
