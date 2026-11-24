package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type mountService struct {
	repo      domain.MountRepository
	uow       domain.ManagedUnitOfWork
	inventory domain.LocationInventoryRepository
	pool      domain.AddressPoolRepository
}

func NewMountService(repo domain.MountRepository, uow domain.ManagedUnitOfWork, inventory domain.LocationInventoryRepository, pool domain.AddressPoolRepository) domain.MountService {
	return &mountService{repo: repo, uow: uow, inventory: inventory, pool: pool}
}

func (s *mountService) List(ctx context.Context, state string, q domain.ManagedQuery) ([]domain.MountOrderSummary, int64, error) {
	switch state {
	case "", domain.MountDraft, domain.MountSubmitted, domain.MountApproved, domain.MountExecuting, domain.MountAcceptancePending, domain.MountCompleted, domain.MountCanceled:
		return s.repo.List(ctx, state, q)
	default:
		return nil, 0, coreerrors.ErrParamInvalid.WithMessage("工单状态无效")
	}
}

func (s *mountService) Detail(ctx context.Context, id uuid.UUID) (domain.MountOrderDetail, error) {
	order, err := s.repo.Order(ctx, id)
	if err != nil {
		return domain.MountOrderDetail{}, err
	}
	facts, err := s.repo.LatestFacts(ctx, id, order.Version)
	return domain.MountOrderDetail{MountOrder: order, LatestFacts: facts}, err
}

func (s *mountService) Devices(ctx context.Context, q domain.ManagedQuery) ([]domain.MountDeviceOption, int64, error) {
	return s.repo.Devices(ctx, nil, q)
}

func (s *mountService) WorkParts(ctx context.Context, device uuid.UUID, q domain.ManagedQuery) ([]domain.WorkPartOption, int64, error) {
	return s.repo.WorkParts(ctx, device, q)
}

func (s *mountService) Racks(ctx context.Context, q domain.ManagedQuery) ([]domain.MountRackOption, int64, error) {
	return s.repo.Racks(ctx, nil, q)
}

func (s *mountService) Units(ctx context.Context, id uuid.UUID) (domain.RackUnitView, error) {
	racks, _, err := s.repo.Racks(ctx, []uuid.UUID{id}, domain.ManagedQuery{})
	if err != nil {
		return domain.RackUnitView{}, err
	}
	if len(racks) == 0 {
		return domain.RackUnitView{}, domain.ErrManagedNotFound
	}
	units, err := s.inventory.RackUnits(ctx, id)
	return rackUnitView(id, racks[0].HeightU, domain.StatusEnabled, units), err
}

func (s *mountService) Subnets(ctx context.Context, q domain.ManagedQuery) ([]domain.Subnet, int64, error) {
	return s.repo.Subnets(ctx, nil, q)
}

func (s *mountService) History(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountEvent, int64, error) {
	if _, err := s.repo.Order(ctx, id); err != nil {
		return nil, 0, err
	}
	return s.repo.History(ctx, id, q)
}

func (s *mountService) Facts(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountFact, int64, error) {
	if _, err := s.repo.Order(ctx, id); err != nil {
		return nil, 0, err
	}
	return s.repo.Facts(ctx, id, q)
}

func (s *mountService) Positions(ctx context.Context, device uuid.UUID, q domain.ManagedQuery) ([]domain.MountPositionEvent, int64, error) {
	return s.repo.Positions(ctx, device, q)
}

func (s *mountService) IPHistory(ctx context.Context, device uuid.UUID, q domain.ManagedQuery) ([]domain.MountIPEvent, int64, error) {
	return s.repo.IPHistory(ctx, device, q)
}

func (s *mountService) Preview(ctx context.Context, id uuid.UUID) ([]domain.MountIssue, error) {
	order, err := s.repo.Order(ctx, id)
	if err != nil {
		return nil, err
	}
	if order.Kind != domain.WorkOrderMount {
		return s.previewWork(ctx, &order)
	}
	switch order.State {
	case domain.MountDraft, domain.MountSubmitted:
		_, issues, err := s.checkPlan(ctx, &order, false)
		return issues, err
	case domain.MountApproved, domain.MountExecuting, domain.MountAcceptancePending:
		_, issues, err := s.checkPlan(ctx, &order, true)
		return issues, err
	default:
		return nil, mountStateError("当前工单已结束")
	}
}

func mountStateError(message string) error {
	return coreerrors.ErrResourceConflict.WithMessage(message)
}

func (s *mountService) Apply(ctx context.Context, command domain.MountCommand) (out domain.MountOrder, err error) {
	if command.ActorID == uuid.Nil {
		return out, coreerrors.ErrPermissionDenied
	}
	if command.Action != "create" && command.ExpectedVersion <= 0 {
		return out, coreerrors.ErrParamInvalid.WithMessage("缺少工单版本")
	}
	command.Reason = strings.TrimSpace(command.Reason)
	if utf8.RuneCountInString(command.Reason) > 1024 {
		return out, coreerrors.ErrParamInvalid.WithMessage("事由最多 1024 个字符")
	}
	err = s.uow.Write(ctx, func(tx context.Context) error {
		if err := s.authorizeWorkCommand(tx, command); err != nil {
			return err
		}
		operation := "mount:" + command.Action + ":" + command.OrderID.String()
		out, err = managedReplay(tx, s.uow, command.ActorID, operation, command.Key, command.MountChange, func() (domain.MountOrder, error) {
			return s.apply(tx, command)
		})
		return err
	})
	return out, err
}

func (s *mountService) apply(ctx context.Context, command domain.MountCommand) (order domain.MountOrder, err error) {
	now := time.Now().UTC()
	if command.Action == "create" {
		kind := command.Kind
		if kind == "" {
			kind = domain.WorkOrderMount
		}
		if !isWorkOrderKind(kind) {
			return order, coreerrors.ErrParamInvalid.WithMessage("工单类型无效")
		}
		order = domain.MountOrder{MountOrderSummary: domain.MountOrderSummary{
			AssetRecord: domain.AssetRecord{ID: uuid.New(), Version: 1}, Number: assetNumber("MNT"),
			State: domain.MountDraft, ApplicantID: command.ActorID, Kind: kind,
		}}
		if kind != domain.WorkOrderMount {
			order.Number = assetNumber("WRK")
		}
		if err = s.saveDraft(ctx, &order, command.MountChange); err != nil {
			return order, err
		}
		if err = s.repo.Create(ctx, &order); err != nil {
			return order, err
		}
		err = s.repo.AddAction(ctx, newMountEvent(ctx, &order, command, now))
		return order, err
	}
	order, err = s.repo.Order(ctx, command.OrderID)
	if err != nil {
		return order, err
	}
	if order.Version != command.ExpectedVersion {
		return order, domain.ErrEditRevisionConflict
	}
	if command.Kind != "" && command.Kind != order.Kind {
		return order, coreerrors.ErrParamInvalid.WithMessage("已有工单类型不可更改")
	}
	order.Version++
	event := newMountEvent(ctx, &order, command, now)
	switch command.Action {
	case "update":
		if order.State != domain.MountDraft {
			return order, mountStateError("仅草稿可编辑")
		}
		if err = s.saveDraft(ctx, &order, command.MountChange); err == nil {
			err = s.repo.AddAction(ctx, event)
		}
	case "record":
		if order.Kind == domain.WorkOrderMount {
			err = s.record(ctx, &order, event, command.Facts, now)
		} else {
			err = s.recordWork(ctx, &order, event, command.Facts, now)
		}
	default:
		if order.Kind == domain.WorkOrderMount {
			err = s.transition(ctx, &order, event, command, now)
		} else {
			err = s.transitionWork(ctx, &order, event, command, now)
		}
	}
	if err != nil {
		return order, err
	}
	return order, s.repo.Save(ctx, &order)
}

func newMountEvent(ctx context.Context, order *domain.MountOrder, command domain.MountCommand, now time.Time) *domain.MountEvent {
	event := &domain.MountEvent{ID: uuid.New(), OrderID: order.ID, Version: order.Version, Action: command.Action,
		State: order.State, Reason: command.Reason, RequestID: requestmeta.RequestID(ctx), RecordedAt: now}
	if command.ActorID != uuid.Nil {
		event.ActorID = &command.ActorID
	}
	return event
}

func (s *mountService) Expire(ctx context.Context) error {
	ids, err := s.repo.Expired(requestmeta.WithSQLPoll(ctx), time.Now().UTC())
	if err != nil {
		return err
	}
	var failures []error
	for _, id := range ids {
		if err = s.uow.Write(ctx, func(tx context.Context) error {
			order, err := s.repo.Order(tx, id)
			if err != nil {
				return err
			}
			now := time.Now().UTC()
			if order.State != domain.MountApproved || order.StartedAt != nil || order.ReservationExpiresAt == nil || order.ReservationExpiresAt.After(now) {
				return nil
			}
			order.Version++
			order.State, order.ReservationExpiresAt = domain.MountDraft, nil
			event := newMountEvent(tx, &order, domain.MountCommand{Action: "expire", MountChange: domain.MountChange{Reason: "未开始执行，预占到期"}}, now)
			if order.Kind == domain.WorkOrderMount {
				err = s.release(tx, &order, event, nil)
			} else {
				err = s.releaseWork(tx, &order, event)
			}
			if err != nil {
				return err
			}
			return s.repo.Save(tx, &order)
		}); err != nil {
			failures = append(failures, fmt.Errorf("expire mount order %s: %w", id, err))
			if ctx.Err() != nil {
				break
			}
		}
	}
	return errors.Join(failures...)
}

func RunMountReservationExpiry(ctx context.Context, svc domain.MountService, log *slog.Logger) {
	ticks := time.Tick(time.Minute)
	for {
		run := requestmeta.WithTask(ctx, uuid.NewString(), "")
		if err := svc.Expire(run); err != nil && ctx.Err() == nil {
			fields := []any{"event", "mount.expiration_failed", "component", "asset_work_orders"}
			log.ErrorContext(run, "Mount reservation expiration failed", append(fields, logger.SafeError(err)...)...)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticks:
		}
	}
}

func (s *mountService) saveDraft(ctx context.Context, order *domain.MountOrder, input domain.MountChange) error {
	title, notes := strings.TrimSpace(input.Title), strings.TrimSpace(input.Notes)
	if title == "" || utf8.RuneCountInString(title) > 128 || utf8.RuneCountInString(notes) > 2048 {
		return coreerrors.ErrParamInvalid.WithMessage("填写 1 至 128 个字符的工单名称，说明最多 2048 个字符")
	}
	if order.Kind != domain.WorkOrderMount {
		order.Title, order.Notes = title, notes
		return s.saveWorkDraft(ctx, order, input)
	}
	if input.Options != nil {
		return coreerrors.ErrParamInvalid.WithMessage("上架工单不接受其他变更参数")
	}
	plan, err := s.draftPlan(ctx, input.Items)
	if err != nil {
		return err
	}
	order.Title, order.Notes, order.ItemCount = title, notes, len(plan)
	order.Plan = datatypes.NewJSONType(plan)
	return nil
}
