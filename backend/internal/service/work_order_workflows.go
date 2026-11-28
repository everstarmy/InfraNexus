package service

import (
	"context"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

var workflowCodePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,63}$`)

func (s *workOrderService) ListWorkflowTemplates(ctx context.Context, q domain.ManagedQuery, includeDisabled bool) ([]domain.WorkflowTemplate, int64, error) {
	return s.repo.ListWorkflowTemplates(ctx, q, includeDisabled)
}

func (s *workOrderService) GetWorkflowTemplate(ctx context.Context, id uuid.UUID) (*domain.WorkflowTemplate, error) {
	return s.repo.WorkflowTemplateDetail(ctx, id)
}

func (s *workOrderService) runWorkflowTx(
	ctx context.Context,
	actor uuid.UUID,
	op, key string,
	input any,
	fn func(tx context.Context) (*domain.WorkflowTemplate, error),
) (*domain.WorkflowTemplate, error) {
	var out *domain.WorkflowTemplate
	err := s.uow.Write(ctx, func(tx context.Context) error {
		var innerErr error
		out, innerErr = managedReplay(tx, s.uow, actor, op, key, input, func() (*domain.WorkflowTemplate, error) {
			return fn(tx)
		})
		return innerErr
	})
	return out, err
}

func (s *workOrderService) CreateWorkflowTemplate(ctx context.Context, actor uuid.UUID, key string, cmd domain.WorkflowTemplateCommand) (*domain.WorkflowTemplate, error) {
	return s.runWorkflowTx(ctx, actor, "work_orders.workflows.create", key, cmd, func(ctx context.Context) (*domain.WorkflowTemplate, error) {
		normalized, err := s.validateWorkflowCommand(ctx, cmd, true)
		if err != nil {
			return nil, err
		}
		enabled := true
		if cmd.IsEnabled != nil {
			enabled = *cmd.IsEnabled
		}
		now := time.Now().UTC()
		row := &domain.WorkflowTemplate{
			ID:            newServiceUUID(),
			Code:          normalized.Code,
			Name:          normalized.Name,
			Description:   normalized.Description,
			TaskTypes:     datatypes.NewJSONSlice(normalized.TaskTypes),
			ApprovalMode:  normalized.ApprovalMode,
			ApprovalSteps: datatypes.NewJSONSlice(normalized.ApprovalSteps),
			DefaultTasks:  datatypes.NewJSONSlice(normalized.DefaultTasks),
			AcceptorRoles: datatypes.NewJSONSlice(normalized.AcceptorRoles),
			AutoExecute:   normalized.AutoExecute,
			AutoAccept:    normalized.AutoAccept,
			IsBuiltin:     false,
			IsEnabled:     enabled,
			Version:       1,
			CreatedAt:     now,
			UpdatedAt:     now,
		}
		if err := s.repo.CreateWorkflowTemplate(ctx, row); err != nil {
			return nil, err
		}
		return s.repo.WorkflowTemplateDetail(ctx, row.ID)
	})
}

func (s *workOrderService) UpdateWorkflowTemplate(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkflowTemplateCommand) (*domain.WorkflowTemplate, error) {
	return s.runWorkflowTx(ctx, actor, "work_orders.workflows.update", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.WorkflowTemplate, error) {
		current, err := s.repo.WorkflowTemplateDetail(ctx, id)
		if err != nil {
			return nil, err
		}
		if current.IsBuiltin {
			return nil, coreerrors.ErrPermissionDenied.WithMessage("内置流程模板受保护，请使用复制新建")
		}
		if err := checkExpectedVersion(current.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		normalized, err := s.validateWorkflowCommand(ctx, cmd, false)
		if err != nil {
			return nil, err
		}
		fields := map[string]any{
			"name":           normalized.Name,
			"description":    normalized.Description,
			"task_types":     datatypes.NewJSONSlice(normalized.TaskTypes),
			"approval_mode":  normalized.ApprovalMode,
			"approval_steps": datatypes.NewJSONSlice(normalized.ApprovalSteps),
			"default_tasks":  datatypes.NewJSONSlice(normalized.DefaultTasks),
			"acceptor_roles": datatypes.NewJSONSlice(normalized.AcceptorRoles),
			"auto_execute":   normalized.AutoExecute,
			"auto_accept":    normalized.AutoAccept,
		}
		if cmd.IsEnabled != nil {
			fields["is_enabled"] = *cmd.IsEnabled
		}
		return s.repo.UpdateWorkflowTemplate(ctx, id, current.Version, fields)
	})
}

func (s *workOrderService) SetWorkflowTemplateStatus(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkflowTemplateStatusCommand) (*domain.WorkflowTemplate, error) {
	return s.runWorkflowTx(ctx, actor, "work_orders.workflows.status", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.WorkflowTemplate, error) {
		current, err := s.repo.WorkflowTemplateDetail(ctx, id)
		if err != nil {
			return nil, err
		}
		if current.IsBuiltin {
			return nil, coreerrors.ErrPermissionDenied.WithMessage("内置流程模板不可停用或修改")
		}
		if err := checkExpectedVersion(current.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		return s.repo.UpdateWorkflowTemplate(ctx, id, current.Version, map[string]any{
			"is_enabled": cmd.IsEnabled,
		})
	})
}

func (s *workOrderService) DeleteWorkflowTemplate(ctx context.Context, actor, id uuid.UUID, key string) error {
	return s.uow.Write(ctx, func(tx context.Context) error {
		_, err := managedReplay(tx, s.uow, actor, "work_orders.workflows.delete", key, map[string]any{"id": id}, func() (jsontext.Value, error) {
			current, err := s.repo.WorkflowTemplateDetail(tx, id)
			if err != nil {
				return nil, err
			}
			if current.IsBuiltin {
				return nil, coreerrors.ErrPermissionDenied.WithMessage("内置流程模板不可删除")
			}
			if current.OrderCount > 0 {
				return nil, workOrderStateError("该流程模板已被现有工单引用，请改用停用")
			}
			if err := s.repo.DeleteWorkflowTemplate(tx, id); err != nil {
				return nil, err
			}
			b, _ := json.Marshal(map[string]bool{"deleted": true})
			return jsontext.Value(b), nil
		})
		return err
	})
}

type normalizedWorkflowCommand struct {
	Code          string
	Name          string
	Description   string
	TaskTypes     []string
	ApprovalMode  string
	ApprovalSteps []domain.WorkflowStepDefinition
	DefaultTasks  []domain.WorkflowDefaultTask
	AcceptorRoles []string
	AutoExecute   bool
	AutoAccept    bool
}

func (s *workOrderService) validateWorkflowCommand(ctx context.Context, cmd domain.WorkflowTemplateCommand, checkCode bool) (normalizedWorkflowCommand, error) {
	code := strings.ToLower(strings.TrimSpace(cmd.Code))
	if checkCode {
		if !workflowCodePattern.MatchString(code) {
			return normalizedWorkflowCommand{}, workOrderParamError("模板编码须由 2-64 位小写字母、数字、中划线或下划线组成")
		}
	}
	name := strings.TrimSpace(cmd.Name)
	if name == "" || utf8.RuneCountInString(name) > 128 {
		return normalizedWorkflowCommand{}, workOrderParamError("模板名称不能为空且不超过 128 个字符")
	}
	desc := strings.TrimSpace(cmd.Description)
	if utf8.RuneCountInString(desc) > 1024 {
		return normalizedWorkflowCommand{}, workOrderParamError("模板说明不能超过 1024 个字符")
	}

	taskTypes := make([]string, 0, len(cmd.TaskTypes))
	seenType := make(map[string]bool, len(cmd.TaskTypes))
	for _, raw := range cmd.TaskTypes {
		tt := strings.TrimSpace(raw)
		if tt == "" || seenType[tt] {
			continue
		}
		if _, ok := s.registry.Get(tt); !ok {
			return normalizedWorkflowCommand{}, workOrderParamError("包含未注册的任务类型: " + tt)
		}
		seenType[tt] = true
		taskTypes = append(taskTypes, tt)
	}
	if len(taskTypes) == 0 {
		return normalizedWorkflowCommand{}, workOrderParamError("请至少勾选一种允许的任务类型")
	}

	mode := strings.TrimSpace(cmd.ApprovalMode)
	switch mode {
	case "none", "single", "any", "all":
	default:
		return normalizedWorkflowCommand{}, workOrderParamError("不支持的审批模式: " + mode)
	}

	var steps []domain.WorkflowStepDefinition
	var roleCodesToCheck []string
	if mode == "none" {
		steps = []domain.WorkflowStepDefinition{}
	} else {
		if len(cmd.ApprovalSteps) == 0 || len(cmd.ApprovalSteps) > 10 {
			return normalizedWorkflowCommand{}, workOrderParamError("审批步骤数量须在 1 到 10 之间")
		}
		steps = make([]domain.WorkflowStepDefinition, 0, len(cmd.ApprovalSteps))
		for idx, st := range cmd.ApprovalSteps {
			stepName := strings.TrimSpace(st.StepName)
			if stepName == "" || utf8.RuneCountInString(stepName) > 128 {
				return normalizedWorkflowCommand{}, workOrderParamError(fmt.Sprintf("第 %d 级审批步骤名称无效", idx+1))
			}
			stepMode := strings.TrimSpace(st.Mode)
			if stepMode == "" {
				stepMode = mode
			}
			if stepMode != "single" && stepMode != "any" && stepMode != "all" {
				return normalizedWorkflowCommand{}, workOrderParamError(fmt.Sprintf("第 %d 级审批模式无效", idx+1))
			}
			roles := make([]string, 0, len(st.ApproverRoles))
			seenRole := make(map[string]bool, len(st.ApproverRoles))
			for _, rawRole := range st.ApproverRoles {
				rc := strings.TrimSpace(rawRole)
				if rc == "" || seenRole[rc] {
					continue
				}
				seenRole[rc] = true
				roles = append(roles, rc)
				roleCodesToCheck = append(roleCodesToCheck, rc)
			}
			if (stepMode == "any" || stepMode == "all") && len(roles) == 0 {
				return normalizedWorkflowCommand{}, workOrderParamError(fmt.Sprintf("第 %d 级（%s）至少须指定 1 个审批角色", idx+1, stepMode))
			}
			steps = append(steps, domain.WorkflowStepDefinition{
				StepOrder:     idx + 1,
				StepName:      stepName,
				Mode:          stepMode,
				ApproverRoles: roles,
			})
		}
	}

	if len(roleCodesToCheck) > 0 && s.repo != nil {
		existing, err := s.repo.ExistingRoleCodes(ctx, deduplicateStrings(roleCodesToCheck))
		if err != nil {
			return normalizedWorkflowCommand{}, err
		}
		for _, rc := range roleCodesToCheck {
			if !existing[rc] {
				return normalizedWorkflowCommand{}, workOrderParamError("审批角色不存在或已删除: " + rc)
			}
		}
	}

	if len(cmd.DefaultTasks) > 20 {
		return normalizedWorkflowCommand{}, workOrderParamError("预置任务蓝图最多支持 20 项")
	}
	acceptorRoles := make([]string, 0, len(cmd.AcceptorRoles))
	seenAcceptorRole := make(map[string]bool, len(cmd.AcceptorRoles))
	for _, rawRole := range cmd.AcceptorRoles {
		rc := strings.TrimSpace(rawRole)
		if rc == "" || seenAcceptorRole[rc] {
			continue
		}
		seenAcceptorRole[rc] = true
		acceptorRoles = append(acceptorRoles, rc)
	}
	var extraRoleCodes []string
	extraRoleCodes = append(extraRoleCodes, acceptorRoles...)

	defaults := make([]domain.WorkflowDefaultTask, 0, len(cmd.DefaultTasks))
	for idx, dt := range cmd.DefaultTasks {
		tt := strings.TrimSpace(dt.TaskType)
		if !seenType[tt] {
			return normalizedWorkflowCommand{}, workOrderParamError(fmt.Sprintf("第 %d 项预置任务类型「%s」不在允许任务白名单中", idx+1, tt))
		}
		stage := dt.StageOrder
		if stage < 1 || stage > 20 {
			return normalizedWorkflowCommand{}, workOrderParamError(fmt.Sprintf("第 %d 项预置任务波次须在 1 到 20 之间", idx+1))
		}
		title := strings.TrimSpace(dt.Title)
		if utf8.RuneCountInString(title) > 256 {
			return normalizedWorkflowCommand{}, workOrderParamError(fmt.Sprintf("第 %d 项预置任务标题不能超过 256 字", idx+1))
		}
		execRoles := make([]string, 0, len(dt.ExecutorRoles))
		seenExec := make(map[string]bool, len(dt.ExecutorRoles))
		for _, rawExec := range dt.ExecutorRoles {
			rc := strings.TrimSpace(rawExec)
			if rc == "" || seenExec[rc] {
				continue
			}
			seenExec[rc] = true
			execRoles = append(execRoles, rc)
			extraRoleCodes = append(extraRoleCodes, rc)
		}
		execMode := strings.TrimSpace(dt.ExecutionMode)
		h, _ := s.registry.Get(tt)
		desc := h.Descriptor()
		if execMode == "" {
			execMode = desc.DefaultExecutionMode
		}
		if execMode != domain.ExecutionModeManual && execMode != domain.ExecutionModeAuto {
			return normalizedWorkflowCommand{}, workOrderParamError("不支持的任务执行方式: " + execMode)
		}
		if execMode == domain.ExecutionModeAuto && !desc.SupportsAutoExecute {
			return normalizedWorkflowCommand{}, workOrderParamError(fmt.Sprintf("任务类型「%s」仅支持人工执行", desc.Name))
		}
		item := domain.WorkflowDefaultTask{
			TaskType:      tt,
			StageOrder:    stage,
			Title:         title,
			ExecutorRoles: execRoles,
			ExecutionMode: execMode,
		}
		if tt == domain.TaskGenericManual {
			item.Instructions = strings.TrimSpace(dt.Instructions)
			if len(dt.Items) > 64 {
				return normalizedWorkflowCommand{}, workOrderParamError("预置人工检查清单最多 64 项")
			}
			for j, chk := range dt.Items {
				key := strings.TrimSpace(chk.ItemKey)
				if key == "" {
					key = fmt.Sprintf("check_%d", j+1)
				}
				lbl := strings.TrimSpace(chk.Label)
				if lbl == "" {
					return normalizedWorkflowCommand{}, workOrderParamError("预置人工检查项描述不能为空")
				}
				item.Items = append(item.Items, domain.ManualChecklistItem{
					ItemKey:     key,
					Label:       lbl,
					Description: strings.TrimSpace(chk.Description),
					Required:    chk.Required,
				})
			}
		}
		defaults = append(defaults, item)
	}
	if len(extraRoleCodes) > 0 && s.repo != nil {
		existing, err := s.repo.ExistingRoleCodes(ctx, deduplicateStrings(extraRoleCodes))
		if err != nil {
			return normalizedWorkflowCommand{}, err
		}
		for _, rc := range extraRoleCodes {
			if !existing[rc] {
				return normalizedWorkflowCommand{}, workOrderParamError("指定执行或验收角色不存在或已删除: " + rc)
			}
		}
	}

	return normalizedWorkflowCommand{
		Code:          code,
		Name:          name,
		Description:   desc,
		TaskTypes:     taskTypes,
		ApprovalMode:  mode,
		ApprovalSteps: steps,
		DefaultTasks:  defaults,
		AcceptorRoles: acceptorRoles,
		AutoExecute:   cmd.AutoExecute,
		AutoAccept:    cmd.AutoAccept,
	}, nil
}

type approvalResolution struct {
	RoleCode      string
	StepCompleted bool
}

// resolveStepApproval validates whether actor may approve/decide the active step
// under single/any/all semantics, preventing duplicate votes and supporting admin
// single-role break-glass override.
func resolveStepApproval(
	step domain.WorkOrderApprovalStep,
	existing []domain.WorkOrderApprovalDecision,
	actor uuid.UUID,
	actorRoles []string,
	isAdmin bool,
	requestedRole string,
) (approvalResolution, error) {
	for _, dec := range existing {
		if dec.ActorID == actor {
			return approvalResolution{}, workOrderStateError("您已在本审批步骤签署过意见，不能重复审批")
		}
	}
	roleSet := make(map[string]bool, len(actorRoles))
	for _, r := range actorRoles {
		if trimmed := strings.TrimSpace(r); trimmed != "" {
			roleSet[trimmed] = true
		}
	}
	reqRole := strings.TrimSpace(requestedRole)

	switch step.Mode {
	case "single", "any":
		if len(step.ApproverRoles) == 0 {
			if reqRole != "" && !roleSet[reqRole] && !isAdmin {
				return approvalResolution{}, coreerrors.ErrPermissionDenied.WithMessage("当前账号不具备所选审批角色")
			}
			return approvalResolution{RoleCode: reqRole, StepCompleted: true}, nil
		}
		if reqRole != "" {
			if !slices.Contains([]string(step.ApproverRoles), reqRole) {
				return approvalResolution{}, workOrderParamError("所选审批角色不属于本步骤要求范围")
			}
			if !roleSet[reqRole] && !isAdmin {
				return approvalResolution{}, coreerrors.ErrPermissionDenied.WithMessage("当前账号不具备所选审批角色")
			}
			return approvalResolution{RoleCode: reqRole, StepCompleted: true}, nil
		}
		for _, allowed := range step.ApproverRoles {
			if roleSet[allowed] {
				return approvalResolution{RoleCode: allowed, StepCompleted: true}, nil
			}
		}
		if isAdmin {
			return approvalResolution{RoleCode: step.ApproverRoles[0], StepCompleted: true}, nil
		}
		return approvalResolution{}, coreerrors.ErrPermissionDenied.WithMessage("当前账号未匹配本步骤所需的审批角色")

	case "all":
		if len(step.ApproverRoles) == 0 {
			return approvalResolution{RoleCode: reqRole, StepCompleted: true}, nil
		}
		satisfied := make(map[string]bool)
		for _, dec := range existing {
			if dec.Decision == "approved" && dec.RoleCode != "" {
				satisfied[dec.RoleCode] = true
			}
		}
		remaining := make([]string, 0, len(step.ApproverRoles))
		seenReq := make(map[string]bool, len(step.ApproverRoles))
		for _, role := range step.ApproverRoles {
			if seenReq[role] {
				continue
			}
			seenReq[role] = true
			if !satisfied[role] {
				remaining = append(remaining, role)
			}
		}
		if len(remaining) == 0 {
			return approvalResolution{RoleCode: reqRole, StepCompleted: true}, nil
		}

		chosen := ""
		if reqRole != "" {
			if !seenReq[reqRole] {
				return approvalResolution{}, workOrderParamError("所选审批角色不属于本步骤会签角色")
			}
			if satisfied[reqRole] {
				return approvalResolution{}, workOrderStateError("该会签角色已完成审批，请选择其他待签角色")
			}
			if !roleSet[reqRole] && !isAdmin {
				return approvalResolution{}, coreerrors.ErrPermissionDenied.WithMessage("当前账号不具备所选会签角色")
			}
			chosen = reqRole
		} else {
			for _, role := range remaining {
				if roleSet[role] {
					chosen = role
					break
				}
			}
			if chosen == "" && isAdmin {
				chosen = remaining[0]
			}
			if chosen == "" {
				return approvalResolution{}, coreerrors.ErrPermissionDenied.WithMessage("当前账号未匹配本步骤尚待会签的审批角色")
			}
		}
		return approvalResolution{
			RoleCode:      chosen,
			StepCompleted: len(remaining) == 1,
		}, nil

	default:
		return approvalResolution{}, workOrderStateError("未知审批步骤模式: " + step.Mode)
	}
}

func activePendingApprovalStep(steps []domain.WorkOrderApprovalStep) (int, *domain.WorkOrderApprovalStep) {
	for i := range steps {
		if steps[i].State == "pending" {
			return i, &steps[i]
		}
	}
	return -1, nil
}

func deduplicateStrings(items []string) []string {
	out := make([]string, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, item := range items {
		if item == "" || seen[item] {
			continue
		}
		seen[item] = true
		out = append(out, item)
	}
	return out
}
