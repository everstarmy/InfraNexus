package service

import (
	"context"
	json "encoding/json/v2"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

func TestDefaultTaskRegistryIncludesAllSevenHandlers(t *testing.T) {
	reg := DefaultTaskRegistry()
	descriptors := reg.Descriptors()
	want := []string{
		domain.TaskDeviceMount,
		domain.TaskDeviceRelocate,
		domain.TaskDeviceManagementIP,
		domain.TaskDeviceConfiguration,
		domain.TaskDeviceWarranty,
		domain.TaskDeviceOffboard,
		domain.TaskGenericManual,
		domain.TaskCabling,
	}
	if len(descriptors) != len(want) {
		t.Fatalf("descriptor count = %d, want %d", len(descriptors), len(want))
	}
	for i, w := range want {
		if descriptors[i].TaskType != w {
			t.Fatalf("descriptor[%d] = %s, want %s", i, descriptors[i].TaskType, w)
		}
		h, ok := reg.Get(w)
		if !ok {
			t.Fatalf("missing handler for %s", w)
		}
		switch w {
		case domain.TaskDeviceMount, domain.TaskGenericManual:
			if h.RequiresChangePermission() {
				t.Fatalf("%s unexpectedly requires change permission", w)
			}
		default:
			if !h.RequiresChangePermission() {
				t.Fatalf("%s must require change permission", w)
			}
		}
		switch w {
		case domain.TaskDeviceWarranty, domain.TaskDeviceOffboard, domain.TaskGenericManual:
			if h.Descriptor().RequiresReservation {
				t.Fatalf("%s must not require reservation", w)
			}
		default:
			if !h.Descriptor().RequiresReservation {
				t.Fatalf("%s must require reservation", w)
			}
		}
	}
}

type projectionFixture struct {
	orderID   uuid.UUID
	zoneA     uuid.UUID
	zoneB     uuid.UUID
	scopeID   uuid.UUID
	rackA     uuid.UUID
	rackB     uuid.UUID
	subMgmA   uuid.UUID
	subMgmB   uuid.UUID
	subBizA   uuid.UUID
	stockDev  uuid.UUID
	svcDev    uuid.UUID
	svcDev2   uuid.UUID
	partSpare uuid.UUID
	oldIPID   uuid.UUID
	bizIPID   uuid.UUID
	env       *ProjectionEnv
}

func newProjectionFixture() *projectionFixture {
	f := &projectionFixture{
		orderID:   uuid.New(),
		zoneA:     uuid.New(),
		zoneB:     uuid.New(),
		scopeID:   uuid.New(),
		rackA:     uuid.New(),
		rackB:     uuid.New(),
		subMgmA:   uuid.New(),
		subMgmB:   uuid.New(),
		subBizA:   uuid.New(),
		stockDev:  uuid.New(),
		svcDev:    uuid.New(),
		svcDev2:   uuid.New(),
		partSpare: uuid.New(),
		oldIPID:   uuid.New(),
		bizIPID:   uuid.New(),
	}
	startU := 1
	startU2 := 10
	devRev := uuid.New()
	partRev := uuid.New()
	f.env = &ProjectionEnv{
		OrderID: f.orderID,
		Devices: map[uuid.UUID]domain.MountDeviceOption{
			f.stockDev: {
				ID: f.stockDev, AssetCode: "DEV-STOCK-01", HeightU: 2, LifecycleState: domain.DeviceInStock, Version: 1,
			},
			f.svcDev: {
				ID: f.svcDev, AssetCode: "DEV-SVC-01", HeightU: 2, LifecycleState: domain.DeviceInService,
				RackID: &f.rackA, RackName: "RACK-A", RackPath: "DC1 / RACK-A", StartUnit: &startU,
				SecurityZoneID: &f.zoneA, SecurityZoneName: "Zone-A", Version: 3, ConfigurationVersion: 1,
				AllocatedIPs: []domain.WorkDeviceIP{
					{
						AddressID: f.oldIPID, SubnetID: f.subMgmA, NetworkScopeID: f.scopeID,
						SecurityZoneID: &f.zoneA, Address: "10.10.0.10", UsageType: "bmc", Role: "primary_management", Port: "BMC",
					},
				},
			},
			f.svcDev2: {
				ID: f.svcDev2, AssetCode: "DEV-SVC-02", HeightU: 2, LifecycleState: domain.DeviceInService,
				RackID: &f.rackA, RackName: "RACK-A", RackPath: "DC1 / RACK-A", StartUnit: &startU2,
				SecurityZoneID: &f.zoneA, SecurityZoneName: "Zone-A", Version: 2,
			},
		},
		Racks: map[uuid.UUID]domain.MountRackOption{
			f.rackA: {ID: f.rackA, Name: "RACK-A", Path: "DC1 / RACK-A", HeightU: 42, FreeUnits: 38, SecurityZoneID: &f.zoneA, Active: true},
			f.rackB: {ID: f.rackB, Name: "RACK-B", Path: "DC1 / RACK-B", HeightU: 42, FreeUnits: 42, SecurityZoneID: &f.zoneB, Active: true},
		},
		RackAllocations: map[uuid.UUID][]domain.RackUnitAllocation{
			f.rackA: {
				{RackID: f.rackA, Unit: 1, SubjectID: f.svcDev, State: "in_use"},
				{RackID: f.rackA, Unit: 2, SubjectID: f.svcDev, State: "in_use"},
				{RackID: f.rackA, Unit: 10, SubjectID: f.svcDev2, State: "in_use"},
				{RackID: f.rackA, Unit: 11, SubjectID: f.svcDev2, State: "in_use"},
			},
		},
		Subnets: map[uuid.UUID]domain.Subnet{
			f.subMgmA: {
				ManagedBase:    domain.ManagedBase{ID: f.subMgmA, Name: "MGM-A", Status: 1},
				NetworkScopeID: f.scopeID, SecurityZoneID: f.zoneA, CIDR: "10.10.0.0/24", Gateway: "10.10.0.1",
				PrefixLength: 24, NetworkStart: 168427520, NetworkEnd: 168427775, UsageType: "bmc", IsAllocatable: true,
			},
			f.subMgmB: {
				ManagedBase:    domain.ManagedBase{ID: f.subMgmB, Name: "MGM-B", Status: 1},
				NetworkScopeID: f.scopeID, SecurityZoneID: f.zoneB, CIDR: "10.20.0.0/24", Gateway: "10.20.0.1",
				PrefixLength: 24, NetworkStart: 169082880, NetworkEnd: 169083135, UsageType: "bmc", IsAllocatable: true,
			},
			f.subBizA: {
				ManagedBase:    domain.ManagedBase{ID: f.subBizA, Name: "BIZ-A", Status: 1},
				NetworkScopeID: f.scopeID, SecurityZoneID: f.zoneA, CIDR: "172.16.0.0/24", Gateway: "172.16.0.1",
				PrefixLength: 24, NetworkStart: 2886729728, NetworkEnd: 2886729983, UsageType: "production", IsAllocatable: true,
			},
		},
		AddressesByIP:       map[domain.ScopeAddressKey]domain.IPAddress{},
		AddressesByID:       map[uuid.UUID]domain.IPAddress{},
		ConflictedAddrIDs:   map[uuid.UUID]bool{},
		OwnedIPTaskByAddrID: map[uuid.UUID]uuid.UUID{},
		DeviceClaims:        map[uuid.UUID]domain.MountDeviceClaim{},
		Parts: map[uuid.UUID]domain.WorkPartOption{
			f.partSpare: {
				ID: f.partSpare, InternalCode: "PART-DIMM-01", PartModelRevisionID: partRev,
				ModelName: "32GB ECC", Kind: "memory", Placement: "stored",
			},
		},
		PartClaims:         map[uuid.UUID]domain.WorkPartClaim{},
		InstalledPartSlots: map[uuid.UUID]map[uuid.UUID]string{f.svcDev: {}, f.stockDev: {}},
		DeviceRevisionIDs:  map[uuid.UUID]uuid.UUID{f.svcDev: devRev, f.stockDev: devRev},
		CompatibleParts:    map[CompatPairKey]bool{{DeviceRevisionID: devRev, PartRevisionID: partRev}: true},
		ValidLocations:     map[LocationCheckKey]string{},
	}
	return f
}

func makeTestTask(taskType string, stage, seq int, payload any) domain.WorkOrderTask {
	raw, _ := json.Marshal(payload)
	return domain.WorkOrderTask{
		ID:         uuid.New(),
		TaskType:   taskType,
		StageOrder: stage,
		Sequence:   seq,
		Title:      taskType,
		Payload:    datatypes.JSON(raw),
		State:      domain.TaskPending,
	}
}

func TestOrderProjectionCompositionMatrix(t *testing.T) {
	reg := DefaultTaskRegistry()

	t.Run("ValidCrossZoneRelocateWithWave2IPAndConfigAndManual", func(t *testing.T) {
		f := newProjectionFixture()
		tasks := []domain.WorkOrderTask{
			makeTestTask(domain.TaskDeviceRelocate, 1, 1, domain.RelocateTaskPayload{
				Items: []domain.RelocateTarget{{DeviceID: f.svcDev, RackID: f.rackB, StartUnit: 1}},
			}),
			makeTestTask(domain.TaskDeviceManagementIP, 2, 1, domain.ManagementIPTaskPayload{
				Items: []domain.ManagementIPTarget{{
					DeviceID:  f.svcDev,
					Addresses: []domain.MountAddressPlan{{SubnetID: f.subMgmB, Address: "10.20.0.10", Role: "primary_management", Port: "BMC"}},
				}},
			}),
			makeTestTask(domain.TaskDeviceConfiguration, 2, 2, domain.ConfigurationTaskPayload{
				Items: []domain.ConfigurationTarget{{
					DeviceID: f.svcDev,
					Parts:    []domain.WorkPartChange{{PartID: f.partSpare, Operation: "install", SlotKey: "DIMM_A1"}},
				}},
			}),
			makeTestTask(domain.TaskGenericManual, 3, 1, domain.ManualTaskPayload{
				Instructions: "核对业务告警面板",
				Items:        []domain.ManualChecklistItem{{ItemKey: "alert_check", Label: "确认监控告警静默已解除", Required: true}},
			}),
		}
		_, preview := EvaluateProjection(reg, domain.MountDraft, tasks, f.env, nil, false)
		if !preview.Ready || len(preview.Issues) != 0 {
			t.Fatalf("expected valid 3-wave composition, got issues: %+v", preview.Issues)
		}
		if !preview.Tasks[0].CrossZoneMoved {
			t.Fatal("expected CrossZoneMoved flag on relocate task preview")
		}
	})

	t.Run("ValidSameRackOverlappingShift", func(t *testing.T) {
		f := newProjectionFixture()
		tasks := []domain.WorkOrderTask{
			makeTestTask(domain.TaskDeviceRelocate, 1, 1, domain.RelocateTaskPayload{
				Items: []domain.RelocateTarget{{DeviceID: f.svcDev, RackID: f.rackA, StartUnit: 2}}, // U1-U2 -> U2-U3 same rack!
			}),
		}
		_, preview := EvaluateProjection(reg, domain.MountDraft, tasks, f.env, nil, false)
		if !preview.Ready || len(preview.Issues) != 0 {
			t.Fatalf("overlapping same-rack shift failed: %+v", preview.Issues)
		}
	})

	t.Run("CrossZoneRejectsMissingLaterIPAndNonMgmtIP", func(t *testing.T) {
		f := newProjectionFixture()
		tasks := []domain.WorkOrderTask{
			makeTestTask(domain.TaskDeviceRelocate, 1, 1, domain.RelocateTaskPayload{
				Items: []domain.RelocateTarget{{DeviceID: f.svcDev, RackID: f.rackB, StartUnit: 1}},
			}),
		}
		_, preview := EvaluateProjection(reg, domain.MountDraft, tasks, f.env, nil, false)
		if preview.Ready || len(preview.Issues) == 0 || preview.Issues[0].Code != "CROSS_ZONE_REQUIRES_IP_CHANGE" {
			t.Fatalf("expected CROSS_ZONE_REQUIRES_IP_CHANGE, got %+v", preview.Issues)
		}

		// Add non-management business IP in Zone A -> must reject relocate immediately
		dev := f.env.Devices[f.svcDev]
		dev.AllocatedIPs = append(dev.AllocatedIPs, domain.WorkDeviceIP{
			AddressID: f.bizIPID, SubnetID: f.subBizA, NetworkScopeID: f.scopeID,
			SecurityZoneID: &f.zoneA, Address: "172.16.0.10", UsageType: "production", Role: "business",
		})
		f.env.Devices[f.svcDev] = dev
		tasksWithWave2 := append(tasks, makeTestTask(domain.TaskDeviceManagementIP, 2, 1, domain.ManagementIPTaskPayload{
			Items: []domain.ManagementIPTarget{{
				DeviceID:  f.svcDev,
				Addresses: []domain.MountAddressPlan{{SubnetID: f.subMgmB, Address: "10.20.0.10", Role: "primary_management", Port: "BMC"}},
			}},
		}))
		_, preview = EvaluateProjection(reg, domain.MountDraft, tasksWithWave2, f.env, nil, false)
		if preview.Ready || !hasIssueCode(preview.Issues, "CROSS_ZONE_NON_MGMT_IP") {
			t.Fatalf("expected CROSS_ZONE_NON_MGMT_IP, got %+v", preview.Issues)
		}
	})

	t.Run("WaveViolationManagementIPInSameWaveAsRelocate", func(t *testing.T) {
		f := newProjectionFixture()
		tasks := []domain.WorkOrderTask{
			makeTestTask(domain.TaskDeviceRelocate, 1, 1, domain.RelocateTaskPayload{
				Items: []domain.RelocateTarget{{DeviceID: f.svcDev, RackID: f.rackB, StartUnit: 1}},
			}),
			makeTestTask(domain.TaskDeviceManagementIP, 1, 2, domain.ManagementIPTaskPayload{
				Items: []domain.ManagementIPTarget{{
					DeviceID:  f.svcDev,
					Addresses: []domain.MountAddressPlan{{SubnetID: f.subMgmB, Address: "10.20.0.10", Role: "primary_management"}},
				}},
			}),
		}
		_, preview := EvaluateProjection(reg, domain.MountDraft, tasks, f.env, nil, false)
		if preview.Ready || !hasIssueCode(preview.Issues, "WAVE_ORDER_VIOLATION") {
			t.Fatalf("expected WAVE_ORDER_VIOLATION, got %+v", preview.Issues)
		}
	})

	t.Run("IncompatibleMountAndOffboard", func(t *testing.T) {
		f := newProjectionFixture()
		tasks := []domain.WorkOrderTask{
			makeTestTask(domain.TaskDeviceMount, 1, 1, domain.MountTaskPayload{
				Items: []domain.MountTarget{{DeviceID: f.stockDev, RackID: f.rackA, StartUnit: 20}},
			}),
			makeTestTask(domain.TaskDeviceOffboard, 2, 1, domain.OffboardTaskPayload{
				Destination: &domain.AssetLocation{WarehouseID: uuid.New()},
				Items:       []domain.OffboardTarget{{DeviceID: f.stockDev}},
			}),
		}
		_, preview := EvaluateProjection(reg, domain.MountDraft, tasks, f.env, nil, false)
		if preview.Ready || !hasIssueCode(preview.Issues, "INCOMPATIBLE_TASKS") {
			t.Fatalf("expected INCOMPATIBLE_TASKS, got %+v", preview.Issues)
		}
	})

	t.Run("ReservedMountAllowsStackedConfigurationAndWarranty", func(t *testing.T) {
		f := newProjectionFixture()
		dev := f.env.Devices[f.stockDev]
		dev.LifecycleState = domain.DevicePreMount
		f.env.Devices[f.stockDev] = dev
		f.env.DeviceClaims[f.stockDev] = domain.MountDeviceClaim{OrderID: f.orderID, DeviceID: f.stockDev}

		mountTask := makeTestTask(domain.TaskDeviceMount, 1, 1, domain.MountTaskPayload{
			Items: []domain.MountTarget{{
				DeviceID: f.stockDev, RackID: f.rackA, StartUnit: 20,
				Addresses: []domain.MountAddressPlan{{SubnetID: f.subMgmA, Address: "10.10.0.50", Role: "primary_management"}},
			}},
		})
		f.env.RackAllocations[f.rackA] = append(f.env.RackAllocations[f.rackA],
			domain.RackUnitAllocation{OrderID: &f.orderID, TaskID: &mountTask.ID, RackID: f.rackA, Unit: 20, SubjectID: f.stockDev, State: "reserved"},
			domain.RackUnitAllocation{OrderID: &f.orderID, TaskID: &mountTask.ID, RackID: f.rackA, Unit: 21, SubjectID: f.stockDev, State: "reserved"},
		)
		cfgTask := makeTestTask(domain.TaskDeviceConfiguration, 1, 2, domain.ConfigurationTaskPayload{
			Items: []domain.ConfigurationTarget{{
				DeviceID: f.stockDev,
				Parts:    []domain.WorkPartChange{{PartID: f.partSpare, Operation: "install", SlotKey: "DIMM_B1"}},
			}},
		})
		warTask := makeTestTask(domain.TaskDeviceWarranty, 2, 1, domain.WarrantyTaskPayload{
			Warranty: &domain.WarrantyTerms{Months: 36, Provider: "原厂"},
			Items:    []domain.WarrantyTarget{{DeviceID: f.stockDev}},
		})
		_, preview := EvaluateProjection(reg, domain.MountApproved, []domain.WorkOrderTask{mountTask, cfgTask, warTask}, f.env, nil, true)
		if !preview.Ready || len(preview.Issues) != 0 {
			t.Fatalf("reserved stacked pre_mount failed: %+v", preview.Issues)
		}
	})
}

func TestGenericManualValidationAndCompletion(t *testing.T) {
	reg := DefaultTaskRegistry()
	h, ok := reg.Get(domain.TaskGenericManual)
	if !ok {
		t.Fatal("missing generic.manual handler")
	}
	task := makeTestTask(domain.TaskGenericManual, 1, 1, domain.ManualTaskPayload{
		Items: []domain.ManualChecklistItem{
			{ItemKey: "req_item", Label: "确认链路双活", Required: true},
			{ItemKey: "opt_item", Label: "可选巡检备注", Required: false},
		},
	})

	actor := uuid.New()
	now := time.Now().UTC()
	badDev := uuid.New()
	if _, err := h.ValidateFact(context.Background(), nil, &domain.MountOrder{}, task, uuid.New(), domain.WorkOrderFactInput{
		TaskID: task.ID, DeviceID: &badDev, SubjectKey: "req_item", Outcome: "completed", Evidence: "done",
	}, actor, nil, now); err == nil {
		t.Fatal("expected error when binding device_id to generic.manual fact")
	}

	if _, err := h.ValidateFact(context.Background(), nil, &domain.MountOrder{}, task, uuid.New(), domain.WorkOrderFactInput{
		TaskID: task.ID, SubjectKey: "req_item", Outcome: "skipped", Evidence: "skip required",
	}, actor, nil, now); err == nil {
		t.Fatal("expected error skipping required checklist item")
	}

	f1, err := h.ValidateFact(context.Background(), nil, &domain.MountOrder{}, task, uuid.New(), domain.WorkOrderFactInput{
		TaskID: task.ID, SubjectKey: "req_item", Outcome: "completed", Evidence: "已核验通过",
	}, actor, nil, now)
	if err != nil {
		t.Fatalf("unexpected error recording required item: %v", err)
	}
	f2, err := h.ValidateFact(context.Background(), nil, &domain.MountOrder{}, task, uuid.New(), domain.WorkOrderFactInput{
		TaskID: task.ID, SubjectKey: "opt_item", Outcome: "skipped", Evidence: "本次无需执行",
	}, actor, nil, now)
	if err != nil {
		t.Fatalf("unexpected error skipping optional item: %v", err)
	}
	latest := buildFactMap([]domain.MountExecutionFact{f1, f2})
	if !h.IsComplete(task, latest) {
		t.Fatal("expected generic.manual task to be complete")
	}
	if err := h.CheckCancelable(task, latest); err != nil {
		t.Fatalf("generic.manual should be cancelable cleanly, got %v", err)
	}
}

func TestCancelTaskCascadeAndGuards(t *testing.T) {
	reg := DefaultTaskRegistry()
	f := newProjectionFixture()

	t1 := makeTestTask(domain.TaskDeviceRelocate, 1, 1, domain.RelocateTaskPayload{
		Items: []domain.RelocateTarget{{DeviceID: f.svcDev, RackID: f.rackB, StartUnit: 1}},
	})
	t2 := makeTestTask(domain.TaskDeviceManagementIP, 2, 1, domain.ManagementIPTaskPayload{
		Items: []domain.ManagementIPTarget{{
			DeviceID:  f.svcDev,
			Addresses: []domain.MountAddressPlan{{SubnetID: f.subMgmB, Address: "10.20.0.10", Role: "primary_management"}},
		}},
	})
	tOther := makeTestTask(domain.TaskDeviceWarranty, 2, 2, domain.WarrantyTaskPayload{
		Warranty: &domain.WarrantyTerms{Months: 12},
		Items:    []domain.WarrantyTarget{{DeviceID: f.svcDev2}},
	})
	tManual := makeTestTask(domain.TaskGenericManual, 3, 1, domain.ManualTaskPayload{
		Items: []domain.ManualChecklistItem{{ItemKey: "k1", Label: "复核", Required: true}},
	})
	tasks := []domain.WorkOrderTask{t1, t2, tOther, tManual}
	taskDevices := map[uuid.UUID][]uuid.UUID{
		t1.ID:     {f.svcDev},
		t2.ID:     {f.svcDev},
		tOther.ID: {f.svcDev2},
	}

	cascade := ComputeCancelCascade(tasks, t1.ID, taskDevices)
	if len(cascade) != 2 || cascade[0] != t1.ID || cascade[1] != t2.ID {
		t.Fatalf("unexpected cascade list: %+v (want t1 and t2, preserving tOther & tManual)", cascade)
	}

	// Touched device task without restored fact cannot cancel; with restored fact it can cancel.
	hRelocate, _ := reg.Get(domain.TaskDeviceRelocate)
	touched := buildFactMap([]domain.MountExecutionFact{{
		TaskID: t1.ID, DeviceID: &f.svcDev, SubjectKey: f.svcDev.String(), Outcome: "relocated",
	}})
	if err := hRelocate.CheckCancelable(t1, touched); err == nil || !strings.Contains(err.Error(), "restored") {
		t.Fatalf("expected cancel block without restored fact, got %v", err)
	}
	restored := buildFactMap([]domain.MountExecutionFact{{
		TaskID: t1.ID, DeviceID: &f.svcDev, SubjectKey: f.svcDev.String(), Outcome: "restored",
	}})
	if err := hRelocate.CheckCancelable(t1, restored); err != nil {
		t.Fatalf("expected cancelable after restored fact, got %v", err)
	}

	// Started offboard task cannot be partially canceled.
	hOffboard, _ := reg.Get(domain.TaskDeviceOffboard)
	tOff := makeTestTask(domain.TaskDeviceOffboard, 1, 1, domain.OffboardTaskPayload{
		Destination: &domain.AssetLocation{WarehouseID: uuid.New()},
		Items:       []domain.OffboardTarget{{DeviceID: f.svcDev}},
	})
	offFacts := buildFactMap([]domain.MountExecutionFact{{
		TaskID: tOff.ID, DeviceID: &f.svcDev, SubjectKey: f.svcDev.String(), Outcome: "powered_off",
	}})
	if err := hOffboard.CheckCancelable(tOff, offFacts); err == nil {
		t.Fatal("expected started device.offboard task cancel to be rejected")
	}
}

func TestEvaluateProjectionConcurrentRaceFree(t *testing.T) {
	reg := DefaultTaskRegistry()
	f := newProjectionFixture()
	tasks := []domain.WorkOrderTask{
		makeTestTask(domain.TaskDeviceRelocate, 1, 1, domain.RelocateTaskPayload{
			Items: []domain.RelocateTarget{{DeviceID: f.svcDev, RackID: f.rackB, StartUnit: 1}},
		}),
		makeTestTask(domain.TaskDeviceManagementIP, 2, 1, domain.ManagementIPTaskPayload{
			Items: []domain.ManagementIPTarget{{
				DeviceID:  f.svcDev,
				Addresses: []domain.MountAddressPlan{{SubnetID: f.subMgmB, Address: "10.20.0.10", Role: "primary_management"}},
			}},
		}),
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			_, p := EvaluateProjection(reg, domain.MountDraft, tasks, f.env, nil, false)
			if !p.Ready {
				t.Errorf("concurrent EvaluateProjection failed: %+v", p.Issues)
			}
		})
	}
	wg.Wait()
}

func hasIssueCode(issues []domain.MountIssue, code string) bool {
	for _, i := range issues {
		if i.Code == code {
			return true
		}
	}
	return false
}

func TestResolveStepApprovalSemantics(t *testing.T) {
	actorA := uuid.New()
	actorB := uuid.New()
	adminID := uuid.New()

	// single mode with empty approver roles allows any eligible actor.
	singleFree := domain.WorkOrderApprovalStep{Mode: "single"}
	res, err := resolveStepApproval(singleFree, nil, actorA, nil, false, "")
	if err != nil || !res.StepCompleted {
		t.Fatalf("expected open single step completion, got res=%+v err=%v", res, err)
	}

	// any mode requires matching role, allows admin break-glass.
	anyStep := domain.WorkOrderApprovalStep{
		Mode:          "any",
		ApproverRoles: datatypes.NewJSONSlice([]string{"role-ops", "role-net"}),
	}
	if _, err := resolveStepApproval(anyStep, nil, actorA, []string{"role-other"}, false, ""); err == nil || !strings.Contains(err.Error(), "未匹配") {
		t.Fatalf("expected permission denial for non-matching role in any mode, got %v", err)
	}
	res, err = resolveStepApproval(anyStep, nil, actorA, []string{"role-net"}, false, "")
	if err != nil || !res.StepCompleted || res.RoleCode != "role-net" {
		t.Fatalf("expected any-mode completion by role-net, got res=%+v err=%v", res, err)
	}
	res, err = resolveStepApproval(anyStep, nil, adminID, nil, true, "")
	if err != nil || !res.StepCompleted || res.RoleCode != "role-ops" {
		t.Fatalf("expected admin break-glass in any mode, got res=%+v err=%v", res, err)
	}

	// all mode requires distinct actors covering each role, blocks duplicate votes & already-satisfied roles.
	allStep := domain.WorkOrderApprovalStep{
		Mode:          "all",
		ApproverRoles: datatypes.NewJSONSlice([]string{"role-ops", "role-net"}),
	}
	res1, err := resolveStepApproval(allStep, nil, actorA, []string{"role-ops"}, false, "")
	if err != nil || res1.StepCompleted || res1.RoleCode != "role-ops" {
		t.Fatalf("expected first vote to stay incomplete, got res=%+v err=%v", res1, err)
	}
	existing := []domain.WorkOrderApprovalDecision{{
		ActorID:  actorA,
		RoleCode: "role-ops",
		Decision: "approved",
	}}
	// Same actor cannot vote twice even if holding both roles.
	if _, err := resolveStepApproval(allStep, existing, actorA, []string{"role-ops", "role-net"}, false, "role-net"); err == nil || !strings.Contains(err.Error(), "不能重复审批") {
		t.Fatalf("expected duplicate actor vote rejection, got %v", err)
	}
	// Another user trying to sign already-satisfied role-ops fails.
	if _, err := resolveStepApproval(allStep, existing, actorB, []string{"role-ops", "role-net"}, false, "role-ops"); err == nil || !strings.Contains(err.Error(), "已完成审批") {
		t.Fatalf("expected already-satisfied role rejection, got %v", err)
	}
	// Another user signing remaining role-net completes step.
	res2, err := resolveStepApproval(allStep, existing, actorB, []string{"role-net"}, false, "role-net")
	if err != nil || !res2.StepCompleted || res2.RoleCode != "role-net" {
		t.Fatalf("expected second vote to complete all step, got res=%+v err=%v", res2, err)
	}
	// Admin break-glass satisfies exactly 1 unsatisfied role at a time.
	resAdmin, err := resolveStepApproval(allStep, nil, adminID, nil, true, "")
	if err != nil || resAdmin.StepCompleted || resAdmin.RoleCode != "role-ops" {
		t.Fatalf("expected admin break-glass to satisfy 1 role per call, got res=%+v err=%v", resAdmin, err)
	}
}

func TestValidateWorkflowCommand(t *testing.T) {
	svc := &workOrderService{registry: DefaultTaskRegistry()}
	ctx := context.Background()

	// Valid none workflow with default_tasks
	norm, err := svc.validateWorkflowCommand(ctx, domain.WorkflowTemplateCommand{
		Code:         "fast-manual",
		Name:         "快速免审批人工检查",
		TaskTypes:    []string{domain.TaskGenericManual, domain.TaskGenericManual},
		ApprovalMode: "none",
		DefaultTasks: []domain.WorkflowDefaultTask{{
			TaskType:     domain.TaskGenericManual,
			StageOrder:   1,
			Title:        "现场核验",
			Instructions: "按清单核验",
			Items:        []domain.ManualChecklistItem{{Label: "标签完好", Required: true}},
		}},
		AutoExecute: true,
		AutoAccept:  true,
	}, true)
	if err != nil {
		t.Fatalf("valid none workflow failed validation: %v", err)
	}
	if len(norm.TaskTypes) != 1 || len(norm.ApprovalSteps) != 0 || len(norm.DefaultTasks) != 1 {
		t.Fatalf("unexpected normalized workflow: %+v", norm)
	}

	cases := []struct {
		name string
		cmd  domain.WorkflowTemplateCommand
		want string
	}{
		{
			name: "invalid code",
			cmd: domain.WorkflowTemplateCommand{
				Code: "Bad Code!", Name: "x", TaskTypes: []string{domain.TaskDeviceMount}, ApprovalMode: "none",
			},
			want: "模板编码",
		},
		{
			name: "empty task types",
			cmd: domain.WorkflowTemplateCommand{
				Code: "empty-tasks", Name: "x", TaskTypes: nil, ApprovalMode: "none",
			},
			want: "允许的任务类型",
		},
		{
			name: "unknown task type",
			cmd: domain.WorkflowTemplateCommand{
				Code: "unknown-task", Name: "x", TaskTypes: []string{"device.unknown"}, ApprovalMode: "none",
			},
			want: "未注册的任务类型",
		},
		{
			name: "all without approver roles",
			cmd: domain.WorkflowTemplateCommand{
				Code: "no-roles", Name: "x", TaskTypes: []string{domain.TaskDeviceMount}, ApprovalMode: "all",
				ApprovalSteps: []domain.WorkflowStepDefinition{{StepOrder: 1, StepName: "会签", Mode: "all", ApproverRoles: nil}},
			},
			want: "至少须指定 1 个审批角色",
		},
		{
			name: "default task outside task_types whitelist",
			cmd: domain.WorkflowTemplateCommand{
				Code: "bad-blueprint", Name: "x", TaskTypes: []string{domain.TaskDeviceMount}, ApprovalMode: "single",
				ApprovalSteps: []domain.WorkflowStepDefinition{{StepOrder: 1, StepName: "初审", Mode: "single"}},
				DefaultTasks:  []domain.WorkflowDefaultTask{{TaskType: domain.TaskDeviceRelocate, StageOrder: 1}},
			},
			want: "不在允许任务白名单",
		},
	}

	for _, tc := range cases {
		if _, err := svc.validateWorkflowCommand(ctx, tc.cmd, true); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("%s: expected error containing %q, got %v", tc.name, tc.want, err)
		}
	}
}

func TestActorMatchesAnyRoleAndWorkflowRolesNormalization(t *testing.T) {
	if !actorMatchesAnyRole([]string{"a"}, nil) {
		t.Fatal("empty allowed role list should permit any actor")
	}
	if actorMatchesAnyRole([]string{"ops"}, []string{"net", "qa"}) {
		t.Fatal("unexpected match for disjoint roles")
	}
	if !actorMatchesAnyRole([]string{" ops ", "net"}, []string{"qa", "ops"}) {
		t.Fatal("expected trimmed match for ops")
	}

	svc := &workOrderService{registry: DefaultTaskRegistry()}
	norm, err := svc.validateWorkflowCommand(context.Background(), domain.WorkflowTemplateCommand{
		Code:          "dispatch-blueprint",
		Name:          "派单蓝图模板",
		TaskTypes:     []string{domain.TaskDeviceRelocate, domain.TaskDeviceManagementIP},
		ApprovalMode:  "none",
		AcceptorRoles: []string{" qa-lead ", "qa-lead", ""},
		DefaultTasks: []domain.WorkflowDefaultTask{
			{
				TaskType:      domain.TaskDeviceRelocate,
				StageOrder:    1,
				Title:         "主机搬迁",
				ExecutorRoles: []string{" dc-ops ", "dc-ops", ""},
			},
			{
				TaskType:      domain.TaskDeviceManagementIP,
				StageOrder:    2,
				Title:         "切换管理IP",
				ExecutorRoles: []string{"net-ops"},
			},
		},
	}, true)
	if err != nil {
		t.Fatalf("valid dispatch blueprint failed: %v", err)
	}
	if len(norm.AcceptorRoles) != 1 || norm.AcceptorRoles[0] != "qa-lead" {
		t.Fatalf("unexpected acceptor roles normalization: %+v", norm.AcceptorRoles)
	}
	if len(norm.DefaultTasks[0].ExecutorRoles) != 1 || norm.DefaultTasks[0].ExecutorRoles[0] != "dc-ops" {
		t.Fatalf("unexpected default task executor roles normalization: %+v", norm.DefaultTasks[0].ExecutorRoles)
	}
}

func TestSanitizeEmptyUUIDStringsAndAutoDescriptors(t *testing.T) {
	reg := DefaultTaskRegistry()
	war, ok := reg.Get(domain.TaskDeviceWarranty)
	if !ok {
		t.Fatal("missing warranty handler")
	}
	if !war.Descriptor().SupportsAutoExecute || war.Descriptor().DefaultExecutionMode != domain.ExecutionModeAuto {
		t.Fatalf("expected warranty to default to auto execution, got %+v", war.Descriptor())
	}
	if _, ok := war.(AutoTaskExecutor); !ok {
		t.Fatal("warranty handler must implement AutoTaskExecutor")
	}
	mountH, ok := reg.Get(domain.TaskDeviceMount)
	if !ok || mountH.Descriptor().SupportsAutoExecute || mountH.Descriptor().DefaultExecutionMode != domain.ExecutionModeManual {
		t.Fatalf("expected mount to default to manual execution, got %+v", mountH.Descriptor())
	}

	raw := map[string]any{
		"items": []any{
			map[string]any{
				"device_id":  uuid.NewString(),
				"rack_id":    "",
				"start_unit": 1,
			},
		},
	}
	payload, _, err := marshalTaskPayload[domain.MountTaskPayload](raw)
	if err != nil {
		t.Fatalf("empty rack_id should unmarshal to zero UUID cleanly, got %v", err)
	}
	if len(payload.Items) != 1 || payload.Items[0].RackID != uuid.Nil {
		t.Fatalf("unexpected unmarshaled mount payload: %+v", payload)
	}
}
