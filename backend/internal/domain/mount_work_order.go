package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

const (
	MountDraft             = "draft"
	MountSubmitted         = "submitted"
	MountApproved          = "approved"
	MountExecuting         = "executing"
	MountAcceptancePending = "acceptance_pending"
	MountCompleted         = "completed"
	MountRejected          = "rejected"
	MountCanceled          = "canceled"

	TaskPending   = "pending"
	TaskReady     = "ready"
	TaskExecuting = "executing"
	TaskCompleted = "completed"
	TaskCanceled  = "canceled"

	DeviceInStock   = "in_stock"
	DevicePreMount  = "pre_mount"
	DeviceInService = "in_service"

	OrderKindMultiTask          = "multi_task"
	DefaultWorkflowTemplateCode = "default-standard"
)

var DefaultWorkflowTemplateID = uuid.MustParse("00000000-0000-4000-8000-000000000101")

type WorkflowStepDefinition struct {
	StepOrder     int      `json:"step_order"`
	StepName      string   `json:"step_name"`
	Mode          string   `json:"mode"` // single | any | all
	ApproverRoles []string `json:"approver_roles"`
}

type WorkflowTemplate struct {
	ID            uuid.UUID                                   `gorm:"type:uuid;primaryKey" json:"id"`
	Code          string                                      `gorm:"size:64;uniqueIndex;not null" json:"code"`
	Name          string                                      `gorm:"size:128;not null" json:"name"`
	Description   string                                      `gorm:"size:1024;not null;default:''" json:"description"`
	TaskTypes     datatypes.JSONSlice[string]                 `gorm:"type:jsonb;not null" json:"task_types"`
	ApprovalMode  string                                      `gorm:"size:16;not null" json:"approval_mode"`
	ApprovalSteps datatypes.JSONSlice[WorkflowStepDefinition] `gorm:"type:jsonb;not null" json:"approval_steps"`
	AutoExecute   bool                                        `gorm:"not null;default:false" json:"auto_execute"`
	AutoAccept    bool                                        `gorm:"not null;default:false" json:"auto_accept"`
	IsBuiltin     bool                                        `gorm:"not null;default:false" json:"is_builtin"`
	IsEnabled     bool                                        `gorm:"not null;default:true" json:"is_enabled"`
	CreatedAt     time.Time                                   `gorm:"not null" json:"created_at"`
	UpdatedAt     time.Time                                   `gorm:"not null" json:"updated_at"`
}

func (WorkflowTemplate) TableName() string { return "ast_workflow_template" }

type MountOrder struct {
	ID                    uuid.UUID                            `gorm:"type:uuid;primaryKey" json:"id"`
	Number                string                               `gorm:"column:number;size:64;uniqueIndex;not null" json:"number"`
	OrderKind             string                               `gorm:"size:64;not null;default:'multi_task'" json:"order_kind"`
	Title                 string                               `gorm:"size:256;not null" json:"title"`
	Notes                 string                               `gorm:"size:1024;not null;default:''" json:"notes"`
	WorkflowTemplateID    uuid.UUID                            `gorm:"type:uuid;not null" json:"workflow_template_id"`
	WorkflowSnapshot      datatypes.JSONType[WorkflowTemplate] `gorm:"type:jsonb;not null" json:"workflow_snapshot"`
	State                 string                               `gorm:"size:24;not null" json:"state"`
	ReservationExpiresAt  *time.Time                           `json:"reservation_expires_at,omitempty"`
	CreatedBy             uuid.UUID                            `gorm:"type:uuid;not null" json:"created_by"`
	SubmittedBy           *uuid.UUID                           `gorm:"type:uuid" json:"submitted_by,omitempty"`
	SubmittedAt           *time.Time                           `json:"submitted_at,omitempty"`
	ApprovedBy            *uuid.UUID                           `gorm:"type:uuid" json:"approved_by,omitempty"`
	ApprovedAt            *time.Time                           `json:"approved_at,omitempty"`
	StartedBy             *uuid.UUID                           `gorm:"type:uuid" json:"started_by,omitempty"`
	StartedAt             *time.Time                           `json:"started_at,omitempty"`
	AcceptanceSubmittedBy *uuid.UUID                           `gorm:"type:uuid" json:"acceptance_submitted_by,omitempty"`
	AcceptanceSubmittedAt *time.Time                           `json:"acceptance_submitted_at,omitempty"`
	CompletedBy           *uuid.UUID                           `gorm:"type:uuid" json:"completed_by,omitempty"`
	CompletedAt           *time.Time                           `json:"completed_at,omitempty"`
	RejectedBy            *uuid.UUID                           `gorm:"type:uuid" json:"rejected_by,omitempty"`
	RejectedAt            *time.Time                           `json:"rejected_at,omitempty"`
	RejectedReason        string                               `gorm:"size:1024;not null;default:''" json:"rejected_reason,omitempty"`
	ReturnedReason        string                               `gorm:"size:1024;not null;default:''" json:"returned_reason,omitempty"`
	CanceledBy            *uuid.UUID                           `gorm:"type:uuid" json:"canceled_by,omitempty"`
	CanceledAt            *time.Time                           `json:"canceled_at,omitempty"`
	CancelReason          string                               `gorm:"size:1024;not null;default:''" json:"cancel_reason,omitempty"`
	Version               int64                                `gorm:"not null;default:1" json:"version"`
	CreatedAt             time.Time                            `gorm:"not null" json:"created_at"`
	UpdatedAt             time.Time                            `gorm:"not null" json:"updated_at"`

	Tasks []WorkOrderTask `gorm:"-" json:"tasks"`
}

func (MountOrder) TableName() string { return "ast_ticket" }

type WorkOrder = MountOrder

type WorkOrderTask struct {
	ID           uuid.UUID      `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID      uuid.UUID      `gorm:"type:uuid;not null;index" json:"order_id"`
	TaskType     string         `gorm:"size:64;not null" json:"task_type"`
	StageOrder   int            `gorm:"not null" json:"stage_order"`
	Sequence     int            `gorm:"not null" json:"sequence"`
	Title        string         `gorm:"size:256;not null;default:''" json:"title"`
	Payload      datatypes.JSON `gorm:"type:jsonb;not null" json:"payload"`
	State        string         `gorm:"size:24;not null;default:'pending'" json:"state"`
	StartedAt    *time.Time     `json:"started_at,omitempty"`
	CompletedAt  *time.Time     `json:"completed_at,omitempty"`
	CanceledAt   *time.Time     `json:"canceled_at,omitempty"`
	CanceledBy   *uuid.UUID     `gorm:"type:uuid" json:"canceled_by,omitempty"`
	CancelReason string         `gorm:"size:1024;not null;default:''" json:"cancel_reason,omitempty"`
	CreatedAt    time.Time      `gorm:"not null" json:"created_at"`
	UpdatedAt    time.Time      `gorm:"not null" json:"updated_at"`
}

func (WorkOrderTask) TableName() string { return "ast_ticket_task" }

type WorkOrderApprovalStep struct {
	ID            uuid.UUID                   `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID       uuid.UUID                   `gorm:"type:uuid;not null;index" json:"order_id"`
	StepOrder     int                         `gorm:"not null" json:"step_order"`
	StepName      string                      `gorm:"size:128;not null" json:"step_name"`
	Mode          string                      `gorm:"size:16;not null" json:"mode"`
	ApproverRoles datatypes.JSONSlice[string] `gorm:"type:jsonb;not null" json:"approver_roles"`
	State         string                      `gorm:"size:24;not null" json:"state"`
	ActedBy       *uuid.UUID                  `gorm:"type:uuid" json:"acted_by,omitempty"`
	ActedAt       *time.Time                  `json:"acted_at,omitempty"`
	Comment       string                      `gorm:"size:1024;not null;default:''" json:"comment,omitempty"`
	CreatedAt     time.Time                   `gorm:"not null" json:"created_at"`
}

func (WorkOrderApprovalStep) TableName() string { return "ast_ticket_approval_step" }

type MountAction struct {
	ID         uuid.UUID  `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID    uuid.UUID  `gorm:"type:uuid;not null;index" json:"order_id"`
	TaskID     *uuid.UUID `gorm:"type:uuid" json:"task_id,omitempty"`
	ActionType string     `gorm:"size:48;not null" json:"action_type"`
	ActorID    uuid.UUID  `gorm:"type:uuid;not null" json:"actor_id"`
	FromState  string     `gorm:"size:32;not null;default:''" json:"from_state"`
	ToState    string     `gorm:"size:32;not null;default:''" json:"to_state"`
	Comment    string     `gorm:"size:1024;not null;default:''" json:"comment,omitempty"`
	CreatedAt  time.Time  `gorm:"not null" json:"created_at"`

	ActorName string `gorm:"->" json:"actor_name,omitempty"`
}

func (MountAction) TableName() string { return "ast_ticket_action" }

type MountDeviceClaim struct {
	ID        uuid.UUID `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID   uuid.UUID `gorm:"type:uuid;not null;index" json:"order_id"`
	DeviceID  uuid.UUID `gorm:"type:uuid;not null;uniqueIndex" json:"device_id"`
	ClaimKind string    `gorm:"size:32;not null;default:'work_order'" json:"claim_kind"`
	CreatedAt time.Time `gorm:"not null" json:"created_at"`
}

func (MountDeviceClaim) TableName() string { return "ast_ticket_device_claim" }

type WorkOrderTaskDeviceClaim struct {
	ID        uuid.UUID `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID   uuid.UUID `gorm:"type:uuid;not null;index" json:"order_id"`
	TaskID    uuid.UUID `gorm:"type:uuid;not null;index" json:"task_id"`
	DeviceID  uuid.UUID `gorm:"type:uuid;not null" json:"device_id"`
	ClaimKind string    `gorm:"size:32;not null" json:"claim_kind"`
	CreatedAt time.Time `gorm:"not null" json:"created_at"`
}

func (WorkOrderTaskDeviceClaim) TableName() string { return "ast_ticket_task_device_claim" }

type MountIPAllocation struct {
	ID        uuid.UUID `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID   uuid.UUID `gorm:"type:uuid;not null;index" json:"order_id"`
	TaskID    uuid.UUID `gorm:"type:uuid;not null;index" json:"task_id"`
	AddressID uuid.UUID `gorm:"type:uuid;not null;uniqueIndex" json:"address_id"`
	DeviceID  uuid.UUID `gorm:"type:uuid;not null;index" json:"device_id"`
	Role      string    `gorm:"size:32;not null" json:"role"`
	Port      string    `gorm:"size:64;not null;default:''" json:"port"`
	CreatedAt time.Time `gorm:"not null" json:"created_at"`
	UpdatedAt time.Time `gorm:"not null" json:"updated_at"`
}

func (MountIPAllocation) TableName() string { return "ipam_allocation" }

type MountExecutionFact struct {
	ID              uuid.UUID      `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID         uuid.UUID      `gorm:"type:uuid;not null;index" json:"order_id"`
	TaskID          uuid.UUID      `gorm:"type:uuid;not null;index" json:"task_id"`
	DeviceID        *uuid.UUID     `gorm:"type:uuid" json:"device_id,omitempty"`
	SubjectKey      string         `gorm:"size:128;not null" json:"subject_key"`
	Outcome         string         `gorm:"size:32;not null" json:"outcome"`
	Evidence        string         `gorm:"size:1024;not null;default:''" json:"evidence"`
	NetworkVerified bool           `gorm:"not null;default:false" json:"network_verified"`
	EffectiveAt     time.Time      `gorm:"not null" json:"effective_at"`
	RecordedBy      uuid.UUID      `gorm:"type:uuid;not null" json:"recorded_by"`
	RecordedAt      time.Time      `gorm:"not null" json:"recorded_at"`
	Payload         datatypes.JSON `gorm:"type:jsonb;not null" json:"payload"`
	IsLatest        bool           `gorm:"not null;default:true" json:"is_latest"`
}

func (MountExecutionFact) TableName() string { return "ast_execution_fact" }

type MountPositionEvent struct {
	ID          uuid.UUID  `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID     uuid.UUID  `gorm:"type:uuid;not null" json:"order_id"`
	TaskID      uuid.UUID  `gorm:"type:uuid;not null" json:"task_id"`
	ActionID    uuid.UUID  `gorm:"type:uuid;not null" json:"action_id"`
	DeviceID    uuid.UUID  `gorm:"type:uuid;not null" json:"device_id"`
	RackID      uuid.UUID  `gorm:"type:uuid;not null" json:"rack_id"`
	RackPath    string     `gorm:"size:512;not null;default:''" json:"rack_path"`
	StartUnit   int        `gorm:"not null" json:"start_unit"`
	HeightU     int        `gorm:"not null" json:"height_u"`
	State       string     `gorm:"size:16;not null" json:"state"`
	FieldAt     *time.Time `json:"field_at,omitempty"`
	EffectiveAt time.Time  `gorm:"not null" json:"effective_at"`

	OrderNumber string `gorm:"->" json:"order_number,omitempty"`
	RackName    string `gorm:"->" json:"rack_name,omitempty"`
	TaskType    string `gorm:"->" json:"task_type,omitempty"`
	TaskTitle   string `gorm:"->" json:"task_title,omitempty"`
	ActorName   string `gorm:"->" json:"actor_name,omitempty"`
}

func (MountPositionEvent) TableName() string { return "ast_device_position_history" }

// MountIPEvent strictly mirrors ipam_ip_history columns so IPAddressAllocationHistory
// can embed it without duplicating virtual view columns.
type MountIPEvent struct {
	ID          uuid.UUID  `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID     uuid.UUID  `gorm:"type:uuid;not null" json:"order_id"`
	TaskID      uuid.UUID  `gorm:"type:uuid;not null" json:"task_id"`
	ActionID    uuid.UUID  `gorm:"type:uuid;not null" json:"action_id"`
	AddressID   uuid.UUID  `gorm:"type:uuid;not null" json:"address_id"`
	SubnetID    uuid.UUID  `gorm:"type:uuid;not null" json:"subnet_id"`
	DeviceID    uuid.UUID  `gorm:"type:uuid;not null" json:"device_id"`
	Address     string     `gorm:"size:64;not null;default:''" json:"address"`
	CIDR        string     `gorm:"column:cidr;size:64;not null;default:''" json:"cidr"`
	Role        string     `gorm:"size:32;not null;default:''" json:"role"`
	Port        string     `gorm:"size:64;not null;default:''" json:"port"`
	FromState   string     `gorm:"size:16;not null" json:"from_state"`
	ToState     string     `gorm:"size:16;not null" json:"to_state"`
	FieldAt     *time.Time `json:"field_at,omitempty"`
	EffectiveAt time.Time  `gorm:"not null" json:"effective_at"`
}

func (MountIPEvent) TableName() string { return "ipam_ip_history" }

type MountDeviceIPEvent struct {
	MountIPEvent
	OrderNumber string `json:"order_number,omitempty"`
	TaskType    string `json:"task_type,omitempty"`
	TaskTitle   string `json:"task_title,omitempty"`
	ActorName   string `json:"actor_name,omitempty"`
}

type LifecycleOutbox struct {
	ID          uuid.UUID      `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID     uuid.UUID      `gorm:"type:uuid;not null" json:"order_id"`
	TaskID      *uuid.UUID     `gorm:"type:uuid" json:"task_id,omitempty"`
	ActionID    uuid.UUID      `gorm:"type:uuid;not null" json:"action_id"`
	DeviceID    *uuid.UUID     `gorm:"type:uuid" json:"device_id,omitempty"`
	SubjectKey  string         `gorm:"size:128;not null" json:"subject_key"`
	EventType   string         `gorm:"size:64;not null" json:"event_type"`
	Payload     datatypes.JSON `gorm:"type:jsonb;not null" json:"payload"`
	CreatedAt   time.Time      `gorm:"not null" json:"created_at"`
	PublishedAt *time.Time     `json:"published_at,omitempty"`
}

func (LifecycleOutbox) TableName() string { return "ast_lifecycle_outbox" }

type MountIssue struct {
	TaskID   *uuid.UUID `json:"task_id,omitempty"`
	TaskType string     `json:"task_type,omitempty"`
	DeviceID *uuid.UUID `json:"device_id,omitempty"`
	Field    string     `json:"field"`
	Code     string     `json:"code"`
	Message  string     `json:"message"`
}

type WorkOrderTaskPreview struct {
	TaskID         uuid.UUID    `json:"task_id"`
	TaskType       string       `json:"task_type"`
	StageOrder     int          `json:"stage_order"`
	Sequence       int          `json:"sequence"`
	Title          string       `json:"title"`
	State          string       `json:"state"`
	ItemCount      int          `json:"item_count"`
	Ready          bool         `json:"ready"`
	Issues         []MountIssue `json:"issues"`
	SummaryLines   []string     `json:"summary_lines"`
	WaveLocked     bool         `json:"wave_locked"`
	CanCancel      bool         `json:"can_cancel"`
	CrossZoneMoved bool         `json:"cross_zone_moved,omitempty"`
}

type WorkOrderPreview struct {
	Ready  bool                   `json:"ready"`
	Issues []MountIssue           `json:"issues"`
	Tasks  []WorkOrderTaskPreview `json:"tasks"`
}

type MountDeviceOption struct {
	ID                   uuid.UUID      `json:"id"`
	AssetCode            string         `json:"asset_code"`
	SerialNumber         string         `json:"serial_number"`
	ModelName            string         `json:"model_name"`
	HeightU              int            `json:"height_u"`
	LifecycleState       string         `json:"lifecycle_state"`
	CustodyPath          string         `json:"custody_path,omitempty"`
	RackID               *uuid.UUID     `json:"rack_id,omitempty"`
	RackName             string         `json:"rack_name,omitempty"`
	RackPath             string         `json:"rack_path,omitempty"`
	StartUnit            *int           `json:"start_unit,omitempty"`
	SecurityZoneID       *uuid.UUID     `json:"security_zone_id,omitempty"`
	SecurityZoneName     string         `json:"security_zone_name,omitempty"`
	ClaimedByOrderID     *uuid.UUID     `json:"claimed_by_order_id,omitempty"`
	ClaimedOrderNumber   string         `json:"claimed_order_number,omitempty"`
	AllocatedIPs         []WorkDeviceIP `json:"allocated_ips,omitempty"`
	Warranty             WarrantyTerms  `json:"warranty"`
	Version              int64          `json:"version"`
	ConfigurationVersion int64          `json:"configuration_version"`
}

type MountRackOption struct {
	ID               uuid.UUID  `json:"id"`
	Name             string     `json:"name"`
	Path             string     `json:"path"`
	HeightU          int        `json:"height_u"`
	FreeUnits        int        `json:"free_units"`
	SecurityZoneID   *uuid.UUID `json:"security_zone_id,omitempty"`
	SecurityZoneName string     `json:"security_zone_name,omitempty"`
	Active           bool       `json:"active"`
}

type RackUnitSlot struct {
	Unit        int        `json:"unit"`
	State       string     `json:"state"`
	Available   bool       `json:"available"`
	SubjectID   *uuid.UUID `json:"subject_id,omitempty"`
	OrderID     *uuid.UUID `json:"order_id,omitempty"`
	TaskID      *uuid.UUID `json:"task_id,omitempty"`
	AssetCode   string     `json:"asset_code,omitempty"`
	OrderNumber string     `json:"order_number,omitempty"`
}

type MountOrderDetail struct {
	MountOrder
	ApprovalSteps []WorkOrderApprovalStep         `json:"approval_steps"`
	Actions       []MountAction                   `json:"actions"`
	LatestFacts   []MountExecutionFact            `json:"latest_facts"`
	Preview       WorkOrderPreview                `json:"preview"`
	DeviceContext map[uuid.UUID]MountDeviceOption `json:"device_context,omitempty"`
}

type MountRepository interface {
	AssetRecords(ctx context.Context) ReceivingRepositories
	LockTopology(ctx context.Context) error
	List(ctx context.Context, q ManagedQuery, state, taskType string) ([]MountOrder, int64, error)
	Order(ctx context.Context, id uuid.UUID) (*MountOrder, []WorkOrderTask, error)
	Detail(ctx context.Context, id uuid.UUID) (*MountOrder, []WorkOrderTask, []WorkOrderApprovalStep, []MountAction, []MountExecutionFact, error)
	History(ctx context.Context, id uuid.UUID, q ManagedQuery) ([]MountAction, int64, error)
	ExecutionFacts(ctx context.Context, id uuid.UUID, q ManagedQuery) ([]MountExecutionFact, int64, error)
	PositionHistory(ctx context.Context, deviceID uuid.UUID, q ManagedQuery) ([]MountPositionEvent, int64, error)
	IPHistory(ctx context.Context, deviceID uuid.UUID, q ManagedQuery) ([]MountDeviceIPEvent, int64, error)
	Devices(ctx context.Context, q ManagedQuery, taskType string) ([]MountDeviceOption, int64, error)
	Racks(ctx context.Context, q ManagedQuery) ([]MountRackOption, int64, error)
	RackUnits(ctx context.Context, rackID uuid.UUID) ([]RackUnitSlot, error)
	Subnets(ctx context.Context, q ManagedQuery, zoneID *uuid.UUID, usage string) ([]Subnet, int64, error)
	WorkflowTemplates(ctx context.Context) ([]WorkflowTemplate, error)
	WorkflowTemplate(ctx context.Context, id uuid.UUID) (*WorkflowTemplate, error)
	WorkParts(ctx context.Context, q ManagedQuery, deviceID *uuid.UUID) ([]WorkPartOption, int64, error)

	DeviceProfiles(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]MountDeviceOption, error)
	RackInfos(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]MountRackOption, error)
	RackUnitAllocationsByRack(ctx context.Context, rackIDs []uuid.UUID) (map[uuid.UUID][]RackUnitAllocation, error)
	SubnetsByIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]Subnet, error)
	AddressesByIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]IPAddress, error)
	AddressesByIP(ctx context.Context, pairs []ScopeAddressKey) (map[ScopeAddressKey]IPAddress, error)
	ConflictedAddressIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]bool, error)
	OrderIPAllocations(ctx context.Context, orderID uuid.UUID) ([]MountIPAllocation, error)
	DeviceIPsByDevices(ctx context.Context, deviceIDs []uuid.UUID) (map[uuid.UUID][]WorkDeviceIP, error)
	DeviceClaimsByDevices(ctx context.Context, deviceIDs []uuid.UUID) (map[uuid.UUID]MountDeviceClaim, error)
	PartsByIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]WorkPartOption, error)
	PartClaimsByParts(ctx context.Context, partIDs []uuid.UUID) (map[uuid.UUID]WorkPartClaim, error)
	DeviceSpecSummaries(ctx context.Context, deviceIDs []uuid.UUID) (map[uuid.UUID]AssetDevice, error)

	CreateOrder(ctx context.Context, order *MountOrder, tasks []WorkOrderTask) error
	UpdateDraft(ctx context.Context, order *MountOrder, expectedVersion int64, tasks []WorkOrderTask) error
	UpdateOrderState(ctx context.Context, order *MountOrder, expectedVersion int64, fields map[string]any) error
	ReplaceApprovalSteps(ctx context.Context, orderID uuid.UUID, steps []WorkOrderApprovalStep) error
	UpdateTask(ctx context.Context, taskID uuid.UUID, fields map[string]any) error
	MarkTaskCanceled(ctx context.Context, taskID uuid.UUID, actorID uuid.UUID, reason string, at time.Time) error
	RecordAction(ctx context.Context, action *MountAction) error
	RecordOutbox(ctx context.Context, events ...LifecycleOutbox) error
	UpsertLatestFact(ctx context.Context, fact *MountExecutionFact) error
	LatestFacts(ctx context.Context, orderID uuid.UUID) ([]MountExecutionFact, error)
	ClaimDevice(ctx context.Context, orderID, taskID, deviceID uuid.UUID, kind string) error
	ReleaseTaskClaims(ctx context.Context, orderID, taskID uuid.UUID) error
	ReleaseAllOrderClaims(ctx context.Context, orderID uuid.UUID) error
	ClaimPart(ctx context.Context, claim *WorkPartClaim) error
	ReleaseTaskPartClaims(ctx context.Context, orderID, taskID uuid.UUID) error
	ReleaseOrderPartClaims(ctx context.Context, orderID uuid.UUID) error
	ReserveRackUnits(ctx context.Context, units []RackUnitAllocation) error
	ReleaseTaskRackUnits(ctx context.Context, orderID, taskID uuid.UUID) error
	ReleaseOrderRackUnits(ctx context.Context, orderID uuid.UUID) error
	DeleteDeviceRackUnitsOutside(ctx context.Context, deviceID, rackID uuid.UUID, keepStart, keepHeight int) error
	PromoteTaskRackUnits(ctx context.Context, orderID, taskID uuid.UUID) error
	DeleteRackUnitsByDevice(ctx context.Context, deviceID uuid.UUID) ([]RackUnitAllocation, error)
	UpsertAndReserveIPAddress(ctx context.Context, addr *IPAddress, alloc *MountIPAllocation) error
	ReleaseTaskIPAllocations(ctx context.Context, orderID, taskID uuid.UUID) ([]MountIPAllocation, error)
	ReleaseOrderIPAllocations(ctx context.Context, orderID uuid.UUID) ([]MountIPAllocation, error)
	PromoteTaskIPAllocations(ctx context.Context, orderID, taskID uuid.UUID, now time.Time) ([]MountIPAllocation, error)
	ReleaseIPAllocationsByIDs(ctx context.Context, addressIDs []uuid.UUID, now time.Time) ([]MountIPAllocation, error)
	AppendPositionHistory(ctx context.Context, events ...MountPositionEvent) error
	AppendIPHistory(ctx context.Context, events ...MountIPEvent) error
	ExpiredApprovedOrders(ctx context.Context, now time.Time, limit int) ([]uuid.UUID, error)
	SetDevicesLifecycle(ctx context.Context, deviceIDs []uuid.UUID, fromState, toState string, clearCustody bool, custodyID *uuid.UUID, expectedVersions map[uuid.UUID]int64) error
	UpdateDeviceWarranty(ctx context.Context, deviceID uuid.UUID, terms WarrantyTerms, expectedVersion int64) error
	BumpDeviceVersion(ctx context.Context, deviceID uuid.UUID, expectedVersion int64) error
}

type ScopeAddressKey struct {
	ScopeID   uuid.UUID
	IPInteger int64
}

type MountService interface {
	TaskTypes(ctx context.Context) []TaskTypeDescriptor
	Workflows(ctx context.Context) ([]WorkflowTemplate, error)
	List(ctx context.Context, q ManagedQuery, state, taskType string) ([]MountOrder, int64, error)
	Detail(ctx context.Context, id uuid.UUID) (*MountOrderDetail, error)
	Preview(ctx context.Context, id uuid.UUID) (WorkOrderPreview, error)
	History(ctx context.Context, id uuid.UUID, q ManagedQuery) ([]MountAction, int64, error)
	ExecutionFacts(ctx context.Context, id uuid.UUID, q ManagedQuery) ([]MountExecutionFact, int64, error)
	PositionHistory(ctx context.Context, deviceID uuid.UUID, q ManagedQuery) ([]MountPositionEvent, int64, error)
	IPHistory(ctx context.Context, deviceID uuid.UUID, q ManagedQuery) ([]MountDeviceIPEvent, int64, error)
	Devices(ctx context.Context, q ManagedQuery, taskType string) ([]MountDeviceOption, int64, error)
	Racks(ctx context.Context, q ManagedQuery) ([]MountRackOption, int64, error)
	RackUnits(ctx context.Context, rackID uuid.UUID) ([]RackUnitSlot, error)
	Subnets(ctx context.Context, q ManagedQuery, zoneID *uuid.UUID, usage string) ([]Subnet, int64, error)
	WorkParts(ctx context.Context, q ManagedQuery, deviceID *uuid.UUID) ([]WorkPartOption, int64, error)

	Create(ctx context.Context, actor uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Update(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Submit(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Withdraw(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Approve(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Reject(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Renew(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Start(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	RecordExecution(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	CancelTask(ctx context.Context, actor, id, taskID uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	SubmitAcceptance(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	ReturnExecution(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Accept(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Cancel(ctx context.Context, actor, id uuid.UUID, key string, cmd WorkOrderCommand) (*MountOrder, error)
	Expire(ctx context.Context) error
}
