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

func workCompletionOutcome(kind string) string {
	if kind == domain.WorkOrderOffboard {
		return "stored"
	}
	return "verified"
}

func (s *mountService) transitionWork(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, command domain.MountCommand, now time.Time) error {
	if err := s.repo.LockTopology(ctx); err != nil {
		return err
	}
	switch command.Action {
	case "withdraw", "reject", "return":
		return s.transition(ctx, order, event, command, now)
	case "submit":
		if order.State != domain.MountDraft {
			return mountStateError("仅草稿可以提交审批")
		}
		if _, err := s.validateWorkPlan(ctx, order, false); err != nil {
			return err
		}
		order.State = domain.MountSubmitted
	case "approve":
		if order.State != domain.MountSubmitted {
			return mountStateError("工单不在待审批状态")
		}
		if order.ApplicantID == command.ActorID {
			return coreerrors.ErrPermissionDenied.WithMessage("申请人不能审批自己的工单")
		}
		return s.approveWork(ctx, order, event, command.ReservationExpiresAt, now)
	case "start", "renew":
		if order.State != domain.MountApproved || order.ReservationExpiresAt == nil || !order.ReservationExpiresAt.After(now) {
			return mountStateError("工单尚未批准或预占已到期")
		}
		if _, err := s.validateWorkPlan(ctx, order, true); err != nil {
			return err
		}
		if command.Action == "start" {
			order.State, order.StartedAt = domain.MountExecuting, &now
		} else {
			if command.ReservationExpiresAt == nil || !command.ReservationExpiresAt.After(*order.ReservationExpiresAt) {
				return coreerrors.ErrParamInvalid.WithMessage("延期后的有效期须晚于原有效期")
			}
			order.ReservationExpiresAt = command.ReservationExpiresAt
		}
	case "submit-acceptance", "accept":
		want := domain.MountExecuting
		if command.Action == "accept" {
			want = domain.MountAcceptancePending
		}
		if order.State != want {
			return mountStateError("工单不在该动作允许的状态")
		}
		facts, err := s.requireFacts(ctx, order, workCompletionOutcome(order.Kind))
		if err != nil {
			return err
		}
		if command.Action == "accept" {
			return s.acceptWork(ctx, order, event, facts, now)
		}
		order.State = domain.MountAcceptancePending
	case "cancel":
		if err := mountRequireReason(command.Reason); err != nil {
			return err
		}
		switch order.State {
		case domain.MountDraft, domain.MountSubmitted:
			order.State, event.State = domain.MountCanceled, domain.MountCanceled
			return s.repo.AddAction(ctx, event)
		case domain.MountApproved:
		case domain.MountExecuting:
			if order.Kind == domain.WorkOrderOffboard {
				facts, err := s.factLookup(ctx, order)
				if err != nil {
					return err
				}
				if len(facts) > 0 {
					return mountStateError("已有现场下线记录，请处理剩余步骤后完成工单")
				}
			} else if _, err := s.requireFacts(ctx, order, "restored"); err != nil {
				return err
			}
		default:
			return mountStateError("当前工单不能撤销")
		}
		order.State, event.State = domain.MountCanceled, domain.MountCanceled
		return s.releaseWork(ctx, order, event)
	default:
		return coreerrors.ErrParamInvalid.WithMessage("工单动作无效")
	}
	event.State = order.State
	return s.repo.AddAction(ctx, event)
}

func (s *mountService) approveWork(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, expiry *time.Time, now time.Time) error {
	if expiry == nil {
		expiry = new(now.Add(72 * time.Hour))
	}
	if !expiry.After(now) {
		return coreerrors.ErrParamInvalid.WithMessage("批准有效期须晚于当前时间")
	}
	checked, err := s.validateWorkPlan(ctx, order, false)
	if err != nil {
		return err
	}
	ips, err := s.reservePlannedIPs(ctx, checked)
	if err != nil {
		return err
	}
	devices := make([]domain.MountClaim, 0, order.ItemCount)
	var parts []domain.WorkPartClaim
	for _, item := range order.Plan.Data() {
		devices = append(devices, domain.MountClaim{DeviceID: item.DeviceID, OrderID: order.ID})
		for _, part := range item.Parts {
			parts = append(parts, domain.WorkPartClaim{PartID: part.PartID, OrderID: order.ID})
		}
	}
	if err := s.repo.ReserveUpdates(ctx, devices, parts, ips); err != nil {
		return err
	}
	order.State, event.State, order.ReservationExpiresAt = domain.MountApproved, domain.MountApproved, expiry
	if err := s.repo.AddAction(ctx, event); err != nil {
		return err
	}
	return s.repo.AddResourceEvents(ctx, nil, workIPEvents(event, ips, "free", "reserved", nil), nil)
}

func (s *mountService) releaseWork(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent) error {
	owned, err := s.repo.Owned(ctx, order.ID)
	if err != nil {
		return err
	}
	if err := s.repo.AddAction(ctx, event); err != nil {
		return err
	}
	if err := s.releaseIPs(ctx, owned.IPs, "reserved"); err != nil {
		return err
	}
	if err := s.repo.AddResourceEvents(ctx, nil, workIPEvents(event, owned.IPs, "reserved", "free", nil), nil); err != nil {
		return err
	}
	return s.repo.ClearUpdateClaims(ctx, order.ID)
}

func (s *mountService) acceptWork(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, facts map[uuid.UUID]domain.MountFact, now time.Time) error {
	if order.Kind != domain.WorkOrderOffboard {
		if _, err := s.validateWorkPlan(ctx, order, true); err != nil {
			return err
		}
	}
	order.State, event.State, order.CompletedAt = domain.MountCompleted, domain.MountCompleted, &now
	if err := s.repo.AddAction(ctx, event); err != nil {
		return err
	}
	r := s.repo.AssetRecords(ctx)
	options := order.Options.Data()
	if order.Kind == domain.WorkOrderManagementIP {
		if err := s.acceptManagementIPs(ctx, order, event, facts); err != nil {
			return err
		}
	}
	outbox := make([]domain.MountOutbox, 0, order.ItemCount)
	for _, item := range order.Plan.Data() {
		fact := facts[item.DeviceID]
		switch order.Kind {
		case domain.WorkOrderConfiguration:
			if err := applyWorkParts(ctx, r, event, item, options.Destination, fact.EffectiveAt); err != nil {
				return err
			}
		case domain.WorkOrderWarranty:
			if err := applyWorkWarranty(ctx, r, event, item, *options.Warranty, now); err != nil {
				return err
			}
		}
		outbox = append(outbox, domain.MountOutbox{ID: uuid.New(), ActionID: event.ID, OrderID: order.ID,
			DeviceID: item.DeviceID, OrderVersion: order.Version, SchemaVersion: 1,
			EventType: "asset." + order.Kind + ".completed", OccurredAt: now})
	}
	if err := s.repo.AddResourceEvents(ctx, nil, nil, outbox); err != nil {
		return err
	}
	return s.repo.ClearUpdateClaims(ctx, order.ID)
}

func applyWorkWarranty(ctx context.Context, r domain.ReceivingRepositories, event *domain.MountEvent, item domain.MountPlanItem, warranty domain.WarrantyTerms, now time.Time) error {
	d, err := r.AssetDevices.Get(ctx, item.DeviceID, true)
	if err != nil {
		return err
	}
	if d.Version != item.DeviceVersion {
		return mountStateError(item.AssetCode + " 的状态已变化，请重新保存计划")
	}
	warranty.Provider = strings.TrimSpace(warranty.Provider)
	if warranty.Provider == "" {
		warranty.Provider = d.Warranty.Provider
	}
	terms := acceptedWarranty(warranty, now)
	if _, err := workAssetAudit(ctx, r, event, d.ID, "device_warranty_change",
		d.Warranty, map[string]any{"order_id": event.OrderID, "warranty": terms}); err != nil {
		return err
	}
	d.Warranty = terms
	d.Version++
	return r.AssetDevices.Save(ctx, d)
}

func (s *mountService) recordWork(ctx context.Context, order *domain.MountOrder, event *domain.MountEvent, input []domain.MountFactInput, now time.Time) error {
	if order.State != domain.MountExecuting || order.StartedAt == nil {
		return mountStateError("工单尚未进入执行")
	}
	if len(input) == 0 || len(input) > order.ItemCount {
		return coreerrors.ErrParamInvalid.WithMessage("请选择本工单的设备")
	}
	if err := s.repo.LockTopology(ctx); err != nil {
		return err
	}
	latest, err := s.factLookup(ctx, order)
	if err != nil {
		return err
	}
	items := make(map[uuid.UUID]domain.MountPlanItem, order.ItemCount)
	for _, item := range order.Plan.Data() {
		items[item.DeviceID] = item
	}
	rows := make([]domain.MountFact, 0, len(input))
	for _, fact := range input {
		item, ok := items[fact.DeviceID]
		if !ok {
			return coreerrors.ErrParamInvalid.WithMessage("设备不在本工单中或重复登记")
		}
		delete(items, fact.DeviceID)
		fact.Evidence = strings.TrimSpace(fact.Evidence)
		if fact.Evidence == "" || utf8.RuneCountInString(fact.Evidence) > 1024 {
			return coreerrors.ErrParamInvalid.WithMessage("请填写现场或办理说明，最多 1024 个字符")
		}
		previous := latest[fact.DeviceID]
		if fact.EffectiveAt.Before(order.StartedAt.Truncate(time.Second)) || fact.EffectiveAt.After(now) || fact.EffectiveAt.Before(previous.EffectiveAt) {
			return coreerrors.ErrParamInvalid.WithMessage("登记时间须在开始执行之后、当前时间之前，且不早于上一条记录")
		}
		if order.Kind == domain.WorkOrderOffboard {
			if fact.Outcome != nextOffboardOutcome(previous.Outcome) || fact.Outcome == "" {
				return mountStateError(item.AssetCode + " 未完成下线工单的上一环节")
			}
		} else if fact.Outcome != "verified" && fact.Outcome != "restored" && fact.Outcome != "failed" {
			return coreerrors.ErrParamInvalid.WithMessage("登记结果无效")
		}
		if ((order.Kind == domain.WorkOrderManagementIP && fact.Outcome != "failed") || fact.Outcome == "ips_released") && !fact.NetworkVerified {
			return coreerrors.ErrParamInvalid.WithMessage("请确认现场网络地址已核验")
		}
		rows = append(rows, domain.MountFact{MountFactInput: fact, ID: uuid.New(), OrderID: order.ID, ActionID: event.ID,
			OrderVersion: order.Version, RecordedAt: now})
	}
	if err := s.repo.AddAction(ctx, event); err != nil {
		return err
	}
	if order.Kind == domain.WorkOrderOffboard {
		if err := s.applyOffboardSteps(ctx, order, event, rows); err != nil {
			return err
		}
	}
	return s.repo.AddFacts(ctx, rows)
}
