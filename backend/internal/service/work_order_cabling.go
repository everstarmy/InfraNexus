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

type cablingTaskHandler struct{}
type cabPlan struct {
	input            domain.CabWork
	end              domain.CabEnd
	summary, problem string
	claims           []domain.CabClaim
	release          uuid.UUID
}

func (cablingTaskHandler) Descriptor() domain.TaskTypeDescriptor {
	return domain.TaskTypeDescriptor{TaskType: domain.TaskCabling, Name: "线路变更", Category: "cabling", Description: "布线、改线、拆线及业务通道占用和释放", RequiresReservation: true, DefaultExecutionMode: domain.ExecutionModeManual, DefaultStageOrder: 1, SupportedOutcomes: []string{"completed", "failed"}, AllowedDeviceStates: []string{}}
}
func (cablingTaskHandler) RequiresChangePermission() bool                           { return true }
func (cablingTaskHandler) ParseDeviceIDs(domain.WorkOrderTask) ([]uuid.UUID, error) { return nil, nil }
func (cablingTaskHandler) NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error) {
	p, b, err := marshalTaskPayload[domain.CabWork](raw)
	if err != nil {
		return nil, 0, nil, err
	}
	valid := p.EndID != uuid.Nil && p.ExpectedVersion > 0
	switch p.Operation {
	case "connect", "move", "disconnect":
		valid = valid && p.Lane == 0 && !p.Pair && len(p.Versions) == 0
		if p.Operation == "disconnect" {
			valid = valid && p.Target == nil
		} else {
			valid = valid && p.Target != nil && *p.Target != uuid.Nil
		}
	case "activate", "release":
		valid = valid && p.Target == nil && p.Lane >= 1 && p.Lane <= 24 && ((!p.Pair && len(p.Versions) == 1) || (p.Pair && len(p.Versions) == 2 && p.Lane%2 == 1))
	default:
		valid = false
	}
	if !valid {
		return nil, 0, nil, workOrderParamError("请核对线路操作、插头版本、目标端面和通道版本")
	}
	return b, 1, nil, nil
}
func workTrace(ctx context.Context, r domain.CablingRepository, id uuid.UUID, lane int) (domain.CabTrace, error) {
	return traceCable(ctx, r, domain.ReceivingCall{ID: id, Query: map[string]string{"kind": "end", "lane": fmt.Sprint(lane)}})
}

// Lane zero locks a complete plug or face. Logical claims lock the same
// strand at every hop, so a breakout and its trunk cannot be sold twice.
func planCable(ctx context.Context, r domain.CablingRepository, t domain.WorkOrderTask) (cabPlan, error) {
	var p cabPlan
	in, _, err := marshalTaskPayload[domain.CabWork](t.Payload)
	if err != nil {
		return p, err
	}
	p.input = in
	end, err := r.End(ctx, in.EndID)
	if err != nil {
		return p, err
	}
	p.end = end
	p.summary = end.Label + " · " + end.Connector + " " + end.FaceLabel
	bad := func(msg string) (cabPlan, error) { p.problem = msg; return p, nil }
	if t.State == domain.TaskCompleted {
		p.summary = in.Label
		return p, nil
	}
	if end.Version != in.ExpectedVersion {
		return bad("插头版本已变化，请重新选择")
	}
	ids := []uuid.UUID{}
	add := func(id uuid.UUID, lane int) {
		ids = append(ids, id)
		p.claims = append(p.claims, domain.CabClaim{TaskID: t.ID, ResourceID: id, Lane: lane, GroupSize: len(in.Versions)})
	}
	if in.Lane == 0 {
		if (end.ConnectionID == nil) != (in.Operation == "connect") {
			return bad("插头连接状态与计划不符")
		}
		add(end.ID, 0)
		if end.TerminationID != nil {
			add(*end.TerminationID, 0)
		}
		if in.Target != nil {
			f, e := r.WorkFace(ctx, *in.Target)
			if e != nil {
				return p, e
			}
			if f.ID == uuid.Nil {
				return bad("目标端面已失效，请重新选择")
			}
			if f.ConnectionID != nil || !strings.EqualFold(f.Connector, end.Connector) || end.Kind == "trunk" && f.Side == "device" {
				return bad("目标端面已占用或接口不匹配")
			}
			add(f.ID, 0)
			p.summary += " → " + f.Label
		} else {
			p.summary += " → 拔出"
		}
	} else {
		if in.Lane+len(in.Versions)-1 > end.Lanes {
			return bad("通道超出插头范围")
		}
		for i, ver := range in.Versions {
			path, e := workTrace(ctx, r, end.ID, in.Lane+i)
			if e != nil {
				return p, e
			}
			if path.Left != "device" || path.Right != "device" || path.Version != ver {
				return bad("路径不完整或版本变化，请重新追踪")
			}

			p.summary += fmt.Sprintf(" · 通道 %d %s", in.Lane+i, ver[:12])
			for _, h := range path.Hops {
				add(h.ID, h.Lane)
			}
		}
	}
	existing, err := r.Claims(ctx, ids)
	if err != nil {
		return p, err
	}
	byID := make(map[uuid.UUID][]domain.CabClaim)
	for _, held := range existing {
		byID[held.ResourceID] = append(byID[held.ResourceID], held)
	}
	for _, want := range p.claims {
		found := false
		for _, held := range byID[want.ResourceID] {
			if want.Lane != 0 && held.Lane != 0 && want.Lane != held.Lane {
				continue
			}
			if in.Operation != "release" {
				if held.TaskID != t.ID || held.Active {
					return bad("插头、端面或纤芯已被预占或使用")
				}
				continue
			}
			if !held.Active || held.GroupSize != len(in.Versions) || held.ReleaseTaskID != nil && *held.ReleaseTaskID != t.ID || p.release != uuid.Nil && held.TaskID != p.release {
				return bad("请按原占用的整组通道释放")
			}
			// A later allocation may reuse exactly the same physical path.
			if t.ID != uuid.Nil && (in.Origin == nil || *in.Origin != held.TaskID) {
				return bad("原业务占用已变化，请重新核对")
			}
			p.release = held.TaskID
			found = true
		}
		if in.Operation == "release" && !found {
			return bad("该通道没有可释放的业务占用")
		}
	}
	return p, nil
}
func (cablingTaskHandler) ValidateAndProject(t domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, _ bool) (domain.WorkOrderTaskPreview, []ProjectionIssue) {
	p := env.CabPlans[t.ID]
	if proj.CableLanes == nil {
		proj.CableLanes = map[uuid.UUID]map[int]bool{}
	}
	for _, claim := range p.claims {
		lanes := proj.CableLanes[claim.ResourceID]
		if lanes == nil {
			lanes = map[int]bool{}
			proj.CableLanes[claim.ResourceID] = lanes
		}
		if lanes[0] || lanes[claim.Lane] || claim.Lane == 0 && len(lanes) > 0 {
			p.problem = "同一工单内重复使用了插头、端面或通道"
			break
		}
		lanes[claim.Lane] = true
	}
	v := domain.WorkOrderTaskPreview{TaskID: t.ID, TaskType: t.TaskType, StageOrder: t.StageOrder, Sequence: t.Sequence, Title: t.Title, State: t.State, ItemCount: 1, Ready: p.problem == "", Issues: []domain.MountIssue{}, SummaryLines: []string{p.summary}}
	if !v.Ready {
		issue := proj.addIssue(t, nil, "payload", "CABLING_CONFLICT", p.problem, true)
		v.Issues = append(v.Issues, issue)
		return v, []ProjectionIssue{{Issue: issue, External: true}}
	}
	return v, nil
}
func (cablingTaskHandler) Reserve(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, _ *domain.MountOrder, t domain.WorkOrderTask, _ *domain.MountAction, _ *OrderProjection, _ time.Time) error {
	r := repo.AssetRecords(ctx).Cabling
	if err := r.LockWork(ctx); err != nil {
		return err
	}
	p, err := planCable(ctx, r, t)
	if err != nil {
		return err
	}
	if p.problem != "" {
		return workOrderStateError(p.problem)
	}
	return r.ReserveWork(ctx, t.ID, p.claims, p.release)
}
func (cablingTaskHandler) ValidateFact(ctx context.Context, repo domain.MountRepository, _ *domain.MountOrder, t domain.WorkOrderTask, _ uuid.UUID, in domain.WorkOrderFactInput, actor uuid.UUID, existing map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error) {
	var f domain.MountExecutionFact
	if in.DeviceID != nil || in.SubjectKey != "line" || !cabNote(in.Evidence) || (in.Outcome != "completed" && in.Outcome != "failed") {
		return f, workOrderParamError("请填写线路执行结果与现场依据")
	}
	if existing[factLookupKey(t.ID, "line")].Outcome == "completed" {
		return f, workOrderStateError("已登记的插拔事实不能覆盖")
	}
	r := repo.AssetRecords(ctx).Cabling
	if err := r.LockWork(ctx); err != nil {
		return f, err
	}
	p, err := planCable(ctx, r, t)
	if err != nil {
		return f, err
	}
	if p.problem != "" {
		return f, workOrderStateError(p.problem)
	}
	if in.Outcome == "completed" && p.input.Lane == 0 {
		if p.end.ConnectionID != nil {
			ok, e := r.Disconnect(ctx, *p.end.ConnectionID, p.end.ID, actor, in.Evidence, &t.ID)
			if e != nil {
				return f, e
			}
			if !ok {
				return f, workOrderStateError("原插接已变化")
			}
		}
		if p.input.Target != nil {
			if err = r.Connect(ctx, newServiceUUID(), p.end.ID, *p.input.Target, actor, in.Evidence, &t.ID); err != nil {
				return f, err
			}
		}
	}
	if in.EffectiveAt.IsZero() {
		in.EffectiveAt = now
	}
	record, err := json.Marshal(p.end)
	if err != nil {
		return f, err
	}
	return domain.MountExecutionFact{OrderID: t.OrderID, TaskID: t.ID, SubjectKey: "line", Outcome: in.Outcome, Evidence: in.Evidence, RecordedBy: actor, RecordedAt: now, EffectiveAt: in.EffectiveAt, Payload: datatypes.JSON(record)}, nil
}
func (cablingTaskHandler) IsComplete(t domain.WorkOrderTask, m map[string]domain.MountExecutionFact) bool {
	return m[factLookupKey(t.ID, "line")].Outcome == "completed"
}
func (cablingTaskHandler) CheckCancelable(domain.WorkOrderTask, map[string]domain.MountExecutionFact) error {
	return nil
}
func (cablingTaskHandler) Release(ctx context.Context, repo domain.MountRepository, _ *ProjectionEnv, _ *domain.MountOrder, t domain.WorkOrderTask, _ *domain.MountAction, _ time.Time) error {
	return repo.AssetRecords(ctx).Cabling.FinishWork(ctx, t.ID, "", nil)
}
func (cablingTaskHandler) Apply(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, _ *domain.MountOrder, t domain.WorkOrderTask, _ *domain.MountAction, _ map[string]domain.MountExecutionFact, _ *OrderProjection, _ time.Time) error {
	r := repo.AssetRecords(ctx).Cabling
	if err := r.LockWork(ctx); err != nil {
		return err
	}
	p := env.CabPlans[t.ID]
	start, count := p.input.Lane, len(p.input.Versions)
	if start == 0 {
		start, count = 1, p.end.Lanes
	}
	var paths []domain.CabTrace
	for i := range count {
		path, err := workTrace(ctx, r, p.end.ID, start+i)
		if err != nil {
			return err
		}
		if p.input.Lane != 0 && path.Version != p.input.Versions[i] {
			return workOrderStateError("线路版本已变化")
		}
		paths = append(paths, path)
	}
	return r.FinishWork(ctx, t.ID, p.input.Operation, paths)
}
