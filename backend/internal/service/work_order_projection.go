package service

import (
	"fmt"
	"slices"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type RackUnitKey struct {
	RackID uuid.UUID
	Unit   int
}

type CompatPairKey struct {
	DeviceRevisionID uuid.UUID
	PartRevisionID   uuid.UUID
}

type LocationCheckKey struct {
	WarehouseID uuid.UUID
	BinID       uuid.UUID
}

type ProjectedIP struct {
	AddressID      uuid.UUID
	SubnetID       uuid.UUID
	NetworkScopeID uuid.UUID
	SecurityZoneID *uuid.UUID
	IPInteger      int64
	Address        string
	Role           string
	Port           string
}

type DeviceProjection struct {
	DeviceID             uuid.UUID
	AssetCode            string
	SerialNumber         string
	ManufacturerName     string
	ModelName            string
	HeightU              int
	LifecycleState       string
	RackID               *uuid.UUID
	RackPath             string
	StartUnit            *int
	SecurityZoneID       *uuid.UUID
	ActiveIPs            []ProjectedIP
	DeviceVersion        int64
	ConfigurationVersion int64

	HasMount          bool
	MountStage        int
	MountTaskID       uuid.UUID
	HasRelocate       bool
	RelocateStage     int
	RelocateTaskID    uuid.UUID
	RelocateTaskType  string
	CrossZoneRelocate bool
	OldZoneID         *uuid.UUID
	PendingOldZoneIPs map[uuid.UUID]ProjectedIP
	HasOffboard       bool
	OffboardStage     int
	IPStages          []int
	ConfigStages      []int
	WarrantyStages    []int
}

func (dp *DeviceProjection) DisplayLabel() string {
	if dp == nil {
		return ""
	}
	model := dp.ModelName
	if dp.ManufacturerName != "" && model != "" {
		model = dp.ManufacturerName + " " + model
	}
	if model != "" && dp.SerialNumber != "" {
		return fmt.Sprintf("%s (SN: %s)", model, dp.SerialNumber)
	}
	if dp.SerialNumber != "" {
		return "SN: " + dp.SerialNumber
	}
	if model != "" {
		return model
	}
	return dp.AssetCode
}

type ProjectionIssue struct {
	Issue    domain.MountIssue
	External bool
}

type ProjectionEnv struct {
	Wiring              map[uuid.UUID][]domain.CabWiring
	CabPlans            map[uuid.UUID]cabPlan
	OrderID             uuid.UUID
	Devices             map[uuid.UUID]domain.MountDeviceOption
	Racks               map[uuid.UUID]domain.MountRackOption
	RackAllocations     map[uuid.UUID][]domain.RackUnitAllocation
	Subnets             map[uuid.UUID]domain.Subnet
	AddressesByIP       map[domain.ScopeAddressKey]domain.IPAddress
	AddressesByID       map[uuid.UUID]domain.IPAddress
	ConflictedAddrIDs   map[uuid.UUID]bool
	OwnedIPTaskByAddrID map[uuid.UUID]uuid.UUID
	DeviceClaims        map[uuid.UUID]domain.MountDeviceClaim
	Parts               map[uuid.UUID]domain.WorkPartOption
	PartClaims          map[uuid.UUID]domain.WorkPartClaim
	InstalledPartSlots  map[uuid.UUID]map[uuid.UUID]string
	CompatibleParts     map[CompatPairKey]bool
	DeviceRevisionIDs   map[uuid.UUID]uuid.UUID
	ValidLocations      map[LocationCheckKey]string
}

type OrderProjection struct {
	CableLanes      map[uuid.UUID]map[int]bool
	OrderID         uuid.UUID
	Devices         map[uuid.UUID]*DeviceProjection
	ReservedUnits   map[RackUnitKey]uuid.UUID
	ReleasedUnits   map[RackUnitKey]bool
	ReservedIPs     map[domain.ScopeAddressKey]uuid.UUID
	ReleasedAddrIDs map[uuid.UUID]bool
	ReservedParts   map[uuid.UUID]uuid.UUID
	InstalledSlots  map[uuid.UUID]map[string]bool
	TaskDevices     map[uuid.UUID][]uuid.UUID
	Issues          []ProjectionIssue
	ExternalIssues  []domain.MountIssue
	InternalIssues  []domain.MountIssue
}

func NewOrderProjection(orderID uuid.UUID, env *ProjectionEnv) *OrderProjection {
	proj := &OrderProjection{
		OrderID:         orderID,
		Devices:         make(map[uuid.UUID]*DeviceProjection, len(env.Devices)),
		ReservedUnits:   make(map[RackUnitKey]uuid.UUID),
		ReleasedUnits:   make(map[RackUnitKey]bool),
		ReservedIPs:     make(map[domain.ScopeAddressKey]uuid.UUID),
		ReleasedAddrIDs: make(map[uuid.UUID]bool),
		ReservedParts:   make(map[uuid.UUID]uuid.UUID),
		InstalledSlots:  make(map[uuid.UUID]map[string]bool),
		TaskDevices:     make(map[uuid.UUID][]uuid.UUID),
	}
	for id, dev := range env.Devices {
		ips := make([]ProjectedIP, 0, len(dev.AllocatedIPs))
		for _, ip := range dev.AllocatedIPs {
			ips = append(ips, ProjectedIP{
				AddressID:      ip.AddressID,
				SubnetID:       ip.SubnetID,
				NetworkScopeID: ip.NetworkScopeID,
				SecurityZoneID: ip.SecurityZoneID,
				IPInteger:      ip.IPInteger,
				Address:        ip.Address,
				Role:           ip.Role,
				Port:           ip.Port,
			})
		}
		dp := &DeviceProjection{
			DeviceID:             id,
			AssetCode:            dev.AssetCode,
			SerialNumber:         dev.SerialNumber,
			ManufacturerName:     dev.ManufacturerName,
			ModelName:            dev.ModelName,
			HeightU:              dev.HeightU,
			LifecycleState:       dev.LifecycleState,
			RackID:               dev.RackID,
			RackPath:             dev.RackPath,
			StartUnit:            dev.StartUnit,
			SecurityZoneID:       dev.SecurityZoneID,
			ActiveIPs:            ips,
			DeviceVersion:        dev.Version,
			ConfigurationVersion: dev.ConfigurationVersion,
			PendingOldZoneIPs:    make(map[uuid.UUID]ProjectedIP),
		}
		proj.Devices[id] = dp
		if rawSlots, ok := env.InstalledPartSlots[id]; ok {
			slotCopy := make(map[string]bool, len(rawSlots))
			for _, s := range rawSlots {
				if s != "" {
					slotCopy[s] = true
				}
			}
			proj.InstalledSlots[id] = slotCopy
		}
	}
	return proj
}

func sortTasks(tasks []domain.WorkOrderTask) []domain.WorkOrderTask {
	out := slices.Clone(tasks)
	slices.SortStableFunc(out, func(a, b domain.WorkOrderTask) int {
		if a.StageOrder != b.StageOrder {
			return a.StageOrder - b.StageOrder
		}
		if a.Sequence != b.Sequence {
			return a.Sequence - b.Sequence
		}
		return stringsCompareUUID(a.ID, b.ID)
	})
	return out
}

func stringsCompareUUID(a, b uuid.UUID) int {
	sa, sb := a.String(), b.String()
	if sa < sb {
		return -1
	}
	if sa > sb {
		return 1
	}
	return 0
}

func EvaluateProjection(
	registry *TaskRegistry,
	orderState string,
	tasks []domain.WorkOrderTask,
	env *ProjectionEnv,
	latestFacts map[string]domain.MountExecutionFact,
	reserved bool,
) (*OrderProjection, domain.WorkOrderPreview) {
	proj := NewOrderProjection(env.OrderID, env)
	sorted := sortTasks(tasks)
	active := make([]domain.WorkOrderTask, 0, len(sorted))
	minIncompleteStage := 0
	for _, t := range sorted {
		if t.State == domain.TaskCanceled {
			continue
		}
		active = append(active, t)
		if t.State != domain.TaskCompleted && (minIncompleteStage == 0 || t.StageOrder < minIncompleteStage) {
			minIncompleteStage = t.StageOrder
		}
	}

	previews := make([]domain.WorkOrderTaskPreview, 0, len(sorted))
	allIssues := make([]domain.MountIssue, 0)
	previewIdxByTaskID := make(map[uuid.UUID]int, len(sorted))

	for _, t := range sorted {
		if t.State == domain.TaskCanceled {
			previews = append(previews, domain.WorkOrderTaskPreview{
				TaskID: t.ID, TaskType: t.TaskType, StageOrder: t.StageOrder, Sequence: t.Sequence,
				Title: t.Title, State: t.State, Ready: true, Issues: []domain.MountIssue{}, SummaryLines: []string{"已取消"},
			})
			previewIdxByTaskID[t.ID] = len(previews) - 1
			continue
		}
		handler, ok := registry.Get(t.TaskType)
		if !ok {
			issue := domain.MountIssue{
				TaskID: &t.ID, TaskType: t.TaskType, Field: "task_type", Code: "UNKNOWN_TASK_TYPE",
				Message: "未注册的任务类型: " + t.TaskType,
			}
			proj.InternalIssues = append(proj.InternalIssues, issue)
			allIssues = append(allIssues, issue)
			previews = append(previews, domain.WorkOrderTaskPreview{
				TaskID: t.ID, TaskType: t.TaskType, StageOrder: t.StageOrder, Sequence: t.Sequence,
				Title: t.Title, State: t.State, Ready: false, Issues: []domain.MountIssue{issue}, SummaryLines: []string{},
			})
			previewIdxByTaskID[t.ID] = len(previews) - 1
			continue
		}
		if devIDs, err := handler.ParseDeviceIDs(t); err == nil {
			proj.TaskDevices[t.ID] = devIDs
		}
		tp, issues := handler.ValidateAndProject(t, env, proj, reserved)
		if t.TaskType == domain.TaskDeviceRelocate || t.TaskType == domain.TaskDeviceOffboard {
			for _, dev := range proj.TaskDevices[t.ID] {
				for _, line := range env.Wiring[dev] {
					note := "核对设备侧插头，未拆远端和主干保留"
					if line.Held {
						note = "有业务占用或预占，先核实释放工单，保留远端和主干"
					}
					tp.SummaryLines = append(tp.SummaryLines, line.Label+" · "+note)
				}
			}
		}
		tp.WaveLocked = orderState == domain.MountExecuting && minIncompleteStage > 0 && t.StageOrder > minIncompleteStage
		for _, pi := range issues {
			proj.Issues = append(proj.Issues, pi)
			if pi.External {
				proj.ExternalIssues = append(proj.ExternalIssues, pi.Issue)
			} else {
				proj.InternalIssues = append(proj.InternalIssues, pi.Issue)
			}
			allIssues = append(allIssues, pi.Issue)
		}
		previews = append(previews, tp)
		previewIdxByTaskID[t.ID] = len(previews) - 1
	}

	// Finalize cross-zone relocation invariants after all later waves have projected.
	for _, dp := range proj.Devices {
		if dp.CrossZoneRelocate && len(dp.PendingOldZoneIPs) > 0 {
			devID := dp.DeviceID
			taskID := dp.RelocateTaskID
			msg := fmt.Sprintf("%s 跨安全区迁移必须包含后续波次的「修改管理地址」任务以替换或释放旧区管理 IP", dp.DisplayLabel())
			issue := domain.MountIssue{
				TaskID: &taskID, TaskType: domain.TaskDeviceRelocate, DeviceID: &devID,
				Field: "cross_zone", Code: "CROSS_ZONE_REQUIRES_IP_CHANGE", Message: msg,
			}
			proj.InternalIssues = append(proj.InternalIssues, issue)
			allIssues = append(allIssues, issue)
			if idx, ok := previewIdxByTaskID[taskID]; ok {
				previews[idx].Issues = append(previews[idx].Issues, issue)
				previews[idx].Ready = false
			}
		}
	}

	if orderState == domain.MountApproved || orderState == domain.MountExecuting {
		taskByID := make(map[uuid.UUID]domain.WorkOrderTask, len(active))
		for _, t := range active {
			taskByID[t.ID] = t
		}
		for i := range previews {
			t, ok := taskByID[previews[i].TaskID]
			if !ok {
				continue
			}
			cascadeIDs := ComputeCancelCascade(active, t.ID, proj.TaskDevices)
			canCancel := true
			for _, cid := range cascadeIDs {
				ct := taskByID[cid]
				if ch, exists := registry.Get(ct.TaskType); exists {
					if err := ch.CheckCancelable(ct, latestFacts); err != nil {
						canCancel = false
						break
					}
				}
			}
			previews[i].CanCancel = canCancel
		}
	}

	preview := domain.WorkOrderPreview{
		Ready:  len(allIssues) == 0 && len(active) > 0,
		Issues: allIssues,
		Tasks:  previews,
	}
	if preview.Issues == nil {
		preview.Issues = []domain.MountIssue{}
	}
	if preview.Tasks == nil {
		preview.Tasks = []domain.WorkOrderTaskPreview{}
	}
	return proj, preview
}

// ComputeCancelCascade finds targetID plus all active same-device downstream tasks (stage_order > current).
func ComputeCancelCascade(tasks []domain.WorkOrderTask, targetID uuid.UUID, taskDevices map[uuid.UUID][]uuid.UUID) []uuid.UUID {
	sorted := sortTasks(tasks)
	stageByID := make(map[uuid.UUID]int, len(sorted))
	for _, t := range sorted {
		if t.State != domain.TaskCanceled {
			stageByID[t.ID] = t.StageOrder
		}
	}
	if _, ok := stageByID[targetID]; !ok {
		return nil
	}
	canceledSet := map[uuid.UUID]bool{targetID: true}
	canceledOrder := []uuid.UUID{targetID}

	changed := true
	for changed {
		changed = false
		for _, candidate := range sorted {
			if candidate.State == domain.TaskCanceled || canceledSet[candidate.ID] {
				continue
			}
			candDevices := taskDevices[candidate.ID]
			if len(candDevices) == 0 {
				continue
			}
			for _, cid := range canceledOrder {
				if candidate.StageOrder > stageByID[cid] && sharesAnyDevice(taskDevices[cid], candDevices) {
					canceledSet[candidate.ID] = true
					canceledOrder = append(canceledOrder, candidate.ID)
					changed = true
					break
				}
			}
		}
	}
	return canceledOrder
}

func sharesAnyDevice(a, b []uuid.UUID) bool {
	for _, id := range a {
		if slices.Contains(b, id) {
			return true
		}
	}
	return false
}

func (p *OrderProjection) addIssue(task domain.WorkOrderTask, deviceID *uuid.UUID, field, code, message string, external bool) domain.MountIssue {
	tid := task.ID
	issue := domain.MountIssue{
		TaskID:   &tid,
		TaskType: task.TaskType,
		DeviceID: deviceID,
		Field:    field,
		Code:     code,
		Message:  message,
	}
	return issue
}
