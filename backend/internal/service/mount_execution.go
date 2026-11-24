package service

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

func mountRequireReason(reason string) error {
	if reason == "" {
		return coreerrors.ErrParamInvalid.WithMessage("请填写原因")
	}
	return nil
}

func (s *mountService) transition(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, command domain.MountCommand, now time.Time) error {
	next := order.State
	switch command.Action {
	case "submit":
		if order.State != domain.MountDraft {
			return mountStateError("仅草稿可以提交审批")
		}
		if _, err := s.validatedPlan(ctx, order, false); err != nil {
			return err
		}
		next = domain.MountSubmitted
	case "withdraw":
		if order.State != domain.MountSubmitted {
			return mountStateError("仅待审批的工单可以撤回")
		}
		next = domain.MountDraft
	case "approve", "reject":
		if order.State != domain.MountSubmitted {
			return mountStateError("工单不在待审批状态")
		}
		if command.ActorID == order.ApplicantID {
			return coreerrors.ErrPermissionDenied.WithMessage("申请人不能审批自己的上架工单")
		}
		if command.Action == "approve" {
			return s.approve(ctx, order, event, command.ReservationExpiresAt, now)
		}
		if err := mountRequireReason(command.Reason); err != nil {
			return err
		}
		next = domain.MountDraft
	case "renew":
		if order.State != domain.MountApproved || order.ReservationExpiresAt == nil || !order.ReservationExpiresAt.After(now) {
			return mountStateError("仅未到期且尚未执行的预占可以延期")
		}
		if command.ReservationExpiresAt == nil || !command.ReservationExpiresAt.After(*order.ReservationExpiresAt) {
			return coreerrors.ErrParamInvalid.WithMessage("延期后的有效期须晚于原有效期")
		}
		if err := s.recheckReservation(ctx, order); err != nil {
			return err
		}
		order.ReservationExpiresAt = command.ReservationExpiresAt
	case "start":
		if order.State != domain.MountApproved || order.ReservationExpiresAt == nil || !order.ReservationExpiresAt.After(now) {
			return mountStateError("工单尚未批准或预占已到期")
		}
		if err := s.recheckReservation(ctx, order); err != nil {
			return err
		}
		order.StartedAt = &now
		next = domain.MountExecuting
	case "submit-acceptance":
		if order.State != domain.MountExecuting {
			return mountStateError("仅执行中工单可提交验收")
		}
		if _, err := s.requireFacts(ctx, order, "installed"); err != nil {
			return err
		}
		next = domain.MountAcceptancePending
	case "return":
		if order.State != domain.MountAcceptancePending {
			return mountStateError("工单不在待验收状态")
		}
		if err := mountRequireReason(command.Reason); err != nil {
			return err
		}
		next = domain.MountExecuting
	case "accept":
		if order.State != domain.MountAcceptancePending {
			return mountStateError("工单不在待验收状态")
		}
		return s.accept(ctx, order, event, now)
	case "cancel":
		return s.cancel(ctx, order, event)
	default:
		return coreerrors.ErrParamInvalid.WithMessage("工单动作无效")
	}
	order.State, event.State = next, next
	return s.repo.AddAction(ctx, event)
}

func (s *mountService) recheckReservation(ctx context.Context, order *domain.MountOrder) error {
	if err := s.repo.LockTopology(ctx); err != nil {
		return err
	}
	_, err := s.validatedPlan(ctx, order, true)
	return err
}

func (s *mountService) approve(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, expiresAt *time.Time, now time.Time) error {
	if expiresAt == nil {
		expiresAt = new(now.Add(72 * time.Hour))
	}
	if !expiresAt.After(now) {
		return coreerrors.ErrParamInvalid.WithMessage("预占有效期须晚于当前时间")
	}
	if err := s.repo.LockTopology(ctx); err != nil {
		return err
	}
	checked, err := s.validatedPlan(ctx, order, false)
	if err != nil {
		return err
	}
	checked.Resources.IPs, err = s.reservePlannedIPs(ctx, checked.IPs)
	if err != nil {
		return err
	}
	if err = s.repo.Reserve(ctx, checked.Resources); err != nil {
		return err
	}
	order.State, event.State, order.ReservationExpiresAt = domain.MountApproved, domain.MountApproved, expiresAt
	if err = s.repo.AddAction(ctx, event); err != nil {
		return err
	}
	return s.saveResourceEvents(ctx, order, event, checked.Resources.IPs, "free", "reserved", nil)
}

func (s *mountService) accept(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, now time.Time) error {
	facts, err := s.requireFacts(ctx, order, "installed")
	if err != nil {
		return err
	}
	if err = s.repo.LockTopology(ctx); err != nil {
		return err
	}
	checked, err := s.validatedPlan(ctx, order, true)
	if err != nil {
		return err
	}
	order.State, event.State, order.CompletedAt = domain.MountCompleted, domain.MountCompleted, &now
	return s.finish(ctx, order, event, checked.Resources, "in_use", facts)
}

func (s *mountService) cancel(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent) error {
	if err := mountRequireReason(event.Reason); err != nil {
		return err
	}
	var facts map[uuid.UUID]domain.MountFact
	switch order.State {
	case domain.MountDraft, domain.MountSubmitted:
		order.State, event.State = domain.MountCanceled, domain.MountCanceled
		return s.repo.AddAction(ctx, event)
	case domain.MountApproved:
	case domain.MountExecuting:
		var err error
		facts, err = s.requireFacts(ctx, order, "restored")
		if err != nil {
			return err
		}
	default:
		return mountStateError("仅未执行、或已在执行阶段确认全部设备复原的工单可以撤销")
	}
	order.State, event.State = domain.MountCanceled, domain.MountCanceled
	return s.release(ctx, order, event, facts)
}

func (s *mountService) release(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, facts map[uuid.UUID]domain.MountFact) error {
	if err := s.repo.LockTopology(ctx); err != nil {
		return err
	}
	owned, err := s.repo.Owned(ctx, order.ID)
	if err != nil {
		return err
	}
	units, ips := 0, 0
	for _, item := range order.Plan.Data() {
		units += item.HeightU
		ips += len(item.Addresses)
	}
	if len(owned.Claims) != order.ItemCount || len(owned.Units) != units || len(owned.IPs) != ips {
		return mountStateError("工单实际预占与计划数量不一致")
	}
	return s.finish(ctx, order, event, owned, "free", facts)
}

func (s *mountService) finish(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, owned domain.MountAllocationSet, state string, facts map[uuid.UUID]domain.MountFact) error {
	if err := s.repo.SetIPStates(ctx, workIPIDs(owned.IPs), "reserved", state); err != nil {
		return err
	}
	if err := s.repo.Finish(ctx, order.ID, owned, state == "in_use"); err != nil {
		return err
	}
	if err := s.repo.AddAction(ctx, event); err != nil {
		return err
	}
	return s.saveResourceEvents(ctx, order, event, owned.IPs, "reserved", state, facts)
}

func (s *mountService) saveResourceEvents(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, allocations []domain.MountIPAllocation, from, to string, facts map[uuid.UUID]domain.MountFact) error {
	positionState, eventType := to, "asset.mount.reserved"
	switch to {
	case "free":
		positionState, eventType = "released", "asset.mount.released"
	case "in_use":
		eventType = "asset.mount.completed"
	}
	fieldTime := func(device uuid.UUID) *time.Time {
		if fact, ok := facts[device]; ok {
			return &fact.EffectiveAt
		}
		return nil
	}
	positions := make([]domain.MountPositionEvent, 0, order.ItemCount)
	outbox := make([]domain.MountOutbox, 0, order.ItemCount)
	for _, item := range order.Plan.Data() {
		positions = append(positions, domain.MountPositionEvent{ID: uuid.New(), OrderID: order.ID, ActionID: event.ID, DeviceID: item.DeviceID,
			RackID: *item.RackID, SourceCustodyID: item.SourceCustodyID, RackPath: item.RackPath, StartUnit: item.StartUnit, HeightU: item.HeightU,
			State: positionState, EffectiveAt: event.RecordedAt, FieldAt: fieldTime(item.DeviceID)})
		outbox = append(outbox, domain.MountOutbox{ID: uuid.New(), ActionID: event.ID, OrderID: order.ID, DeviceID: item.DeviceID,
			OrderVersion: order.Version, SchemaVersion: 1, EventType: eventType, OccurredAt: event.RecordedAt})
	}
	return s.repo.AddResourceEvents(ctx, positions, workIPEvents(event, allocations, from, to, facts), outbox)
}

func (s *mountService) factLookup(ctx context.Context, order *domain.MountOrder) (map[uuid.UUID]domain.MountFact, error) {
	facts, err := s.repo.LatestFacts(ctx, order.ID, order.Version)
	out := make(map[uuid.UUID]domain.MountFact, len(facts))
	for _, fact := range facts {
		out[fact.DeviceID] = fact
	}
	return out, err
}

func (s *mountService) requireFacts(ctx context.Context, order *domain.MountOrder, outcome string) (map[uuid.UUID]domain.MountFact, error) {
	latest, err := s.factLookup(ctx, order)
	if err != nil {
		return nil, err
	}
	issues := make([]domain.MountIssue, 0)
	message := "待记录上架和现场核验结果"
	if outcome == "verified" {
		message = "待完成并核验设备变更"
	} else if outcome == "stored" {
		message = "待完成下线入库"
	}
	if outcome == "restored" {
		message = "待确认设备复原或从未执行，计划地址已撤回"
	}
	for _, item := range order.Plan.Data() {
		fact := latest[item.DeviceID]
		if fact.Outcome != outcome || len(item.Addresses) > 0 && !fact.NetworkVerified {
			issues = append(issues, domain.MountIssue{DeviceID: item.DeviceID, Field: "outcome", Message: message})
		}
	}
	if len(issues) > 0 {
		return nil, coreerrors.ErrResourceConflict.WithMessage("部分设备缺少所需的现场记录").WithData(struct {
			Issues []domain.MountIssue `json:"issues"`
		}{Issues: issues})
	}
	return latest, nil
}

func (s *mountService) record(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, input []domain.MountFactInput, now time.Time) error {
	if order.State != domain.MountExecuting || order.StartedAt == nil {
		return mountStateError("工单尚未进入现场执行")
	}
	if len(input) < 1 || len(input) > order.ItemCount {
		return coreerrors.ErrParamInvalid.WithMessage("请选择本工单的设备")
	}
	latest, err := s.factLookup(ctx, order)
	if err != nil {
		return err
	}
	items := make(map[uuid.UUID]domain.MountPlanItem, order.ItemCount)
	for _, item := range order.Plan.Data() {
		items[item.DeviceID] = item
	}
	seen := make(map[uuid.UUID]bool, len(input))
	rows := make([]domain.MountFact, 0, len(input))
	for _, fact := range input {
		item, exists := items[fact.DeviceID]
		if !exists || seen[fact.DeviceID] {
			return coreerrors.ErrParamInvalid.WithMessage("现场记录中有非本单或重复的设备")
		}
		seen[fact.DeviceID] = true
		switch fact.Outcome {
		case "installed", "restored":
			if len(item.Addresses) > 0 && !fact.NetworkVerified {
				return coreerrors.ErrParamInvalid.WithMessage("请先确认 " + item.AssetCode + " 的计划地址配置或撤回情况")
			}
		case "failed":
		default:
			return coreerrors.ErrParamInvalid.WithMessage("现场结果无效")
		}
		fact.NetworkVerified = fact.Outcome != "failed" && len(item.Addresses) > 0 && fact.NetworkVerified
		fact.Evidence = strings.TrimSpace(fact.Evidence)
		if fact.Evidence == "" || utf8.RuneCountInString(fact.Evidence) > 1024 {
			return coreerrors.ErrParamInvalid.WithMessage("请登记现场核验、异常或复原说明，最多 1024 个字符")
		}
		if fact.EffectiveAt.Before(order.StartedAt.Truncate(time.Second)) || fact.EffectiveAt.After(now) ||
			fact.EffectiveAt.Before(latest[fact.DeviceID].EffectiveAt) {
			return coreerrors.ErrParamInvalid.WithMessage("现场时间须在开始执行之后、当前时间之前，并且不早于上一条现场记录")
		}
		rows = append(rows, domain.MountFact{MountFactInput: fact, ID: uuid.New(), OrderID: order.ID, ActionID: event.ID,
			OrderVersion: order.Version, RecordedAt: now})
	}
	if err := s.repo.AddAction(ctx, event); err != nil {
		return err
	}
	return s.repo.AddFacts(ctx, rows)
}
