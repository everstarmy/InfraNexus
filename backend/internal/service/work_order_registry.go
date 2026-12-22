package service

import (
	"context"
	json "encoding/json/v2"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

type TaskHandler interface {
	Descriptor() domain.TaskTypeDescriptor
	RequiresChangePermission() bool
	NormalizeInput(raw any) (datatypes.JSON, int, []uuid.UUID, error)
	ParseDeviceIDs(task domain.WorkOrderTask) ([]uuid.UUID, error)
	ValidateAndProject(task domain.WorkOrderTask, env *ProjectionEnv, proj *OrderProjection, reserved bool) (domain.WorkOrderTaskPreview, []ProjectionIssue)
	Reserve(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, proj *OrderProjection, now time.Time) error
	ValidateFact(ctx context.Context, repo domain.MountRepository, order *domain.MountOrder, task domain.WorkOrderTask, actionID uuid.UUID, input domain.WorkOrderFactInput, actor uuid.UUID, existing map[string]domain.MountExecutionFact, now time.Time) (domain.MountExecutionFact, error)
	IsComplete(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) bool
	CheckCancelable(task domain.WorkOrderTask, latest map[string]domain.MountExecutionFact) error
	Release(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, now time.Time) error
	Apply(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, action *domain.MountAction, latest map[string]domain.MountExecutionFact, proj *OrderProjection, now time.Time) error
}

// AutoTaskExecutor is implemented by task handlers that support unattended auto execution.
type AutoTaskExecutor interface {
	AutoExecute(ctx context.Context, repo domain.MountRepository, env *ProjectionEnv, order *domain.MountOrder, task domain.WorkOrderTask, actionID uuid.UUID, actor uuid.UUID, existing map[string]domain.MountExecutionFact, now time.Time) ([]domain.MountExecutionFact, error)
}

type TaskRegistry struct {
	handlers map[string]TaskHandler
	order    []string
}

func NewTaskRegistry(handlers ...TaskHandler) *TaskRegistry {
	r := &TaskRegistry{
		handlers: make(map[string]TaskHandler, len(handlers)),
		order:    make([]string, 0, len(handlers)),
	}
	for _, h := range handlers {
		desc := h.Descriptor()
		if _, exists := r.handlers[desc.TaskType]; !exists {
			r.order = append(r.order, desc.TaskType)
		}
		r.handlers[desc.TaskType] = h
	}
	return r
}

func DefaultTaskRegistry() *TaskRegistry {
	return NewTaskRegistry(
		mountTaskHandler{},
		relocateTaskHandler{},
		managementIPTaskHandler{},
		configurationTaskHandler{},
		warrantyTaskHandler{},
		offboardTaskHandler{},
		manualTaskHandler{}, cablingTaskHandler{},
	)
}

func (r *TaskRegistry) Get(taskType string) (TaskHandler, bool) {
	h, ok := r.handlers[taskType]
	return h, ok
}

func (r *TaskRegistry) Descriptors() []domain.TaskTypeDescriptor {
	out := make([]domain.TaskTypeDescriptor, 0, len(r.order))
	for _, k := range r.order {
		out = append(out, r.handlers[k].Descriptor())
	}
	return out
}

func workOrderParamError(message string) error {
	return &domain.ReceivingError{Reason: "VALIDATION_FAILED", Message: message}
}

func workOrderStateError(message string) error {
	return &domain.ReceivingError{Reason: "STATE_CONFLICT", Message: message}
}

var emptyUUIDZeroKeys = map[string]bool{
	"device_id":    true,
	"rack_id":      true,
	"subnet_id":    true,
	"warehouse_id": true,
	"part_id":      true,
}

func sanitizeEmptyUUIDStrings(node any) any {
	switch typed := node.(type) {
	case map[string]any:
		for k, v := range typed {
			if s, ok := v.(string); ok && strings.TrimSpace(s) == "" {
				if k == "bin_id" {
					typed[k] = nil
					continue
				}
				if emptyUUIDZeroKeys[k] {
					typed[k] = uuid.Nil.String()
					continue
				}
			}
			typed[k] = sanitizeEmptyUUIDStrings(v)
		}
		return typed
	case []any:
		for i, item := range typed {
			typed[i] = sanitizeEmptyUUIDStrings(item)
		}
		return typed
	default:
		return node
	}
}

func marshalTaskPayload[T any](raw any) (T, datatypes.JSON, error) {
	var zero T
	var bytes []byte
	switch v := raw.(type) {
	case datatypes.JSON:
		bytes = v
	case []byte:
		bytes = v
	default:
		encoded, err := json.Marshal(v)
		if err != nil {
			return zero, nil, workOrderParamError("任务载荷编码失败")
		}
		bytes = encoded
	}
	if len(bytes) == 0 {
		return zero, nil, workOrderParamError("任务载荷不能为空")
	}
	var generic any
	if err := json.Unmarshal(bytes, &generic); err == nil {
		if sanitized, err := json.Marshal(sanitizeEmptyUUIDStrings(generic)); err == nil {
			bytes = sanitized
		}
	}
	var parsed T
	if err := json.Unmarshal(bytes, &parsed); err != nil {
		return zero, nil, workOrderParamError("任务载荷格式无效")
	}
	normalized, err := json.Marshal(parsed)
	if err != nil {
		return zero, nil, workOrderParamError("任务载荷序列化失败")
	}
	return parsed, datatypes.JSON(normalized), nil
}

func validMountRole(role string) bool {
	switch role {
	case "primary_management", "backup_management", "business", "heartbeat":
		return true
	}
	return false
}

func isMountManagement(role string) bool {
	return role == "primary_management" || role == "backup_management"
}

func usableMountSubnet(role, usage string) bool {
	if isMountManagement(role) {
		return usage == "bmc" || usage == "storage_management" || usage == "business_management"
	}
	switch role {
	case "business":
		return usage == "production" || usage == "other"
	case "heartbeat":
		return usage == "heartbeat"
	}
	return false
}

func validateAddressPlanList(items []domain.MountAddressPlan, managementOnly bool) error {
	seenRoles := make(map[string]bool)
	seenAddr := make(map[string]bool)
	for _, ip := range items {
		if ip.SubnetID == uuid.Nil {
			return workOrderParamError("IP 规划必须指定子网")
		}
		if !validMountRole(ip.Role) {
			return workOrderParamError("不支持的 IP 用途角色: " + ip.Role)
		}
		if managementOnly && !isMountManagement(ip.Role) {
			return workOrderParamError("修改管理地址仅支持 primary_management / backup_management")
		}
		if strings.TrimSpace(ip.Address) == "" || len(ip.Address) > 45 {
			return workOrderParamError("IP 地址格式无效")
		}
		if utf8.RuneCountInString(ip.Port) > 64 {
			return workOrderParamError("端口名称长度不能超过 64 个字符")
		}
		if isMountManagement(ip.Role) {
			if seenRoles[ip.Role] {
				return workOrderParamError("同一设备同一管理角色只能规划一个地址")
			}
			seenRoles[ip.Role] = true
		}
		key := ip.SubnetID.String() + "|" + strings.TrimSpace(ip.Address)
		if seenAddr[key] {
			return workOrderParamError("同一设备存在重复的地址规划")
		}
		seenAddr[key] = true
	}
	return nil
}

func validateWorkDestination(ctx context.Context, r domain.ReceivingRepositories, location *domain.AssetLocation) error {
	if location == nil || location.WarehouseID == uuid.Nil {
		return workOrderParamError("必须指定有效库房")
	}
	w, err := r.Warehouses.Get(ctx, location.WarehouseID, false)
	if err != nil {
		return workOrderParamError("目标库房不存在")
	}
	if w.Status != 1 {
		return workOrderStateError("目标库房已停用")
	}
	if location.BinID != nil && *location.BinID != uuid.Nil {
		b, err := r.Bins.Get(ctx, *location.BinID, false)
		if err != nil {
			return workOrderParamError("目标库位不存在")
		}
		s, err := r.Shelves.Get(ctx, b.ShelfID, false)
		if err != nil {
			return workOrderParamError("目标货架不存在")
		}
		if b.Status != 1 || s.Status != 1 || s.WarehouseID != w.ID {
			return workOrderStateError("目标库位不属于所选库房或已停用")
		}
	}
	return nil
}

func subjectKeyForDevice(deviceID uuid.UUID) string {
	return deviceID.String()
}

func checkDeviceRestoredOrUntouched(task domain.WorkOrderTask, deviceIDs []uuid.UUID, latest map[string]domain.MountExecutionFact) error {
	for _, id := range deviceIDs {
		key := task.ID.String() + ":" + id.String()
		fact, ok := latest[key]
		if ok && fact.Outcome != "restored" {
			return workOrderStateError(fmt.Sprintf("任务「%s」已登记设备操作（%s），请先登记 restored 现场恢复后撤销", task.Title, fact.Outcome))
		}
	}
	return nil
}

func factLookupKey(taskID uuid.UUID, subjectKey string) string {
	return taskID.String() + ":" + subjectKey
}

func buildFactMap(facts []domain.MountExecutionFact) map[string]domain.MountExecutionFact {
	out := make(map[string]domain.MountExecutionFact, len(facts))
	for _, f := range facts {
		out[factLookupKey(f.TaskID, f.SubjectKey)] = f
	}
	return out
}

func latestDeviceFactMapForTask(taskID uuid.UUID, latest map[string]domain.MountExecutionFact) map[uuid.UUID]domain.MountExecutionFact {
	out := make(map[uuid.UUID]domain.MountExecutionFact)
	prefix := taskID.String() + ":"
	for k, f := range latest {
		if !strings.HasPrefix(k, prefix) || f.DeviceID == nil {
			continue
		}
		out[*f.DeviceID] = f
	}
	return out
}

func deduplicateUUIDs(ids []uuid.UUID) []uuid.UUID {
	out := make([]uuid.UUID, 0, len(ids))
	for _, id := range ids {
		if id != uuid.Nil && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}
