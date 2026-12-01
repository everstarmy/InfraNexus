package domain

import (
	"time"

	"github.com/google/uuid"
)

const (
	TaskDeviceMount         = "device.mount"
	TaskDeviceRelocate      = "device.relocate"
	TaskDeviceManagementIP  = "device.management_ip"
	TaskDeviceConfiguration = "device.configuration"
	TaskDeviceWarranty      = "device.warranty"
	TaskDeviceOffboard      = "device.offboard"
	TaskGenericManual       = "generic.manual"
)

type MountAddressPlan struct {
	SubnetID uuid.UUID `json:"subnet_id"`
	Address  string    `json:"address"`
	Role     string    `json:"role"`
	Port     string    `json:"port"`
}

type MountTarget struct {
	DeviceID  uuid.UUID          `json:"device_id"`
	RackID    uuid.UUID          `json:"rack_id"`
	StartUnit int                `json:"start_unit"`
	HeightU   int                `json:"height_u,omitempty"`
	Addresses []MountAddressPlan `json:"addresses,omitempty"`
}

type MountTaskPayload struct {
	Items []MountTarget `json:"items"`
}

type RelocateTarget struct {
	DeviceID  uuid.UUID `json:"device_id"`
	RackID    uuid.UUID `json:"rack_id"`
	StartUnit int       `json:"start_unit"`
	HeightU   int       `json:"height_u,omitempty"`
}

type RelocateTaskPayload struct {
	Items []RelocateTarget `json:"items"`
}

type ManagementIPTarget struct {
	DeviceID          uuid.UUID          `json:"device_id"`
	Addresses         []MountAddressPlan `json:"addresses,omitempty"`
	ReleaseAddressIDs []uuid.UUID        `json:"release_address_ids,omitempty"`
}

type ManagementIPTaskPayload struct {
	Items []ManagementIPTarget `json:"items"`
}

type RepairPlan struct {
	Coverage    *RepairCoverage `json:"coverage,omitempty"`
	Source      string          `json:"source"`
	Vendor      string          `json:"vendor"`
	Fault       string          `json:"fault"`
	Disposition string          `json:"disposition"`
	Serial      string          `json:"serial,omitempty"`
	StockPartID *uuid.UUID      `json:"stock_part_id,omitempty"`
}

type WorkPartChange struct {
	Repair    *RepairPlan `json:"repair,omitempty"`
	PartID    uuid.UUID   `json:"part_id"`
	Operation string      `json:"operation"` // install | remove
	SlotKey   string      `json:"slot_key,omitempty"`
}

type ConfigurationTarget struct {
	DeviceID uuid.UUID        `json:"device_id"`
	Parts    []WorkPartChange `json:"parts"`
}

type ConfigurationTaskPayload struct {
	Destination *AssetLocation        `json:"destination,omitempty"`
	Items       []ConfigurationTarget `json:"items"`
}

type WarrantyTarget struct {
	DeviceID uuid.UUID `json:"device_id"`
}

type WarrantyTaskPayload struct {
	Warranty *WarrantyTerms   `json:"warranty"`
	Items    []WarrantyTarget `json:"items"`
}

type OffboardTarget struct {
	DeviceID uuid.UUID `json:"device_id"`
}

type OffboardTaskPayload struct {
	Destination *AssetLocation   `json:"destination"`
	Items       []OffboardTarget `json:"items"`
}

type ManualChecklistItem struct {
	CorrectionMode string `json:"correction_mode,omitempty"`
	ItemKey        string `json:"item_key"`
	Label          string `json:"label"`
	Description    string `json:"description,omitempty"`
	Required       bool   `json:"required"`
}

type ManualTaskPayload struct {
	Instructions string                `json:"instructions,omitempty"`
	Items        []ManualChecklistItem `json:"items"`
}

type WorkPartOption struct {
	ID                  uuid.UUID  `json:"id"`
	InternalCode        string     `json:"internal_code"`
	SerialNumber        *string    `json:"serial_number,omitempty"`
	PartModelRevisionID uuid.UUID  `json:"part_model_revision_id"`
	ModelName           string     `json:"model_name"`
	ManufacturerName    string     `json:"manufacturer_name,omitempty"`
	Kind                string     `json:"kind"`
	Spec                AssetSpec  `json:"spec"`
	Placement           string     `json:"placement"` // stored | installed
	DeviceID            *uuid.UUID `json:"device_id,omitempty"`
	SlotKey             *string    `json:"slot_key,omitempty"`
	CustodyPath         string     `json:"custody_path,omitempty"`
	ClaimedByOrderID    *uuid.UUID `json:"claimed_by_order_id,omitempty"`
}

type CompatiblePartModelOption struct {
	PartModelRevisionID uuid.UUID        `json:"part_model_revision_id"`
	ModelName           string           `json:"model_name"`
	ManufacturerName    string           `json:"manufacturer_name,omitempty"`
	Kind                string           `json:"kind"`
	Spec                AssetSpec        `json:"spec"`
	AvailableStock      int              `json:"available_stock"`
	StockParts          []WorkPartOption `json:"stock_parts"`
}

type WorkPartCatalog struct {
	Coverage         *RepairCoverage             `json:"coverage,omitempty"`
	Warranty         WarrantyTerms               `json:"warranty"`
	DeviceID         uuid.UUID                   `json:"device_id"`
	InstalledParts   []WorkPartOption            `json:"installed_parts"`
	CompatibleModels []CompatiblePartModelOption `json:"compatible_models"`
}

type WorkPartClaim struct {
	ID        uuid.UUID `gorm:"type:uuid;primaryKey" json:"id"`
	OrderID   uuid.UUID `gorm:"type:uuid;not null" json:"order_id"`
	TaskID    uuid.UUID `gorm:"type:uuid;not null" json:"task_id"`
	DeviceID  uuid.UUID `gorm:"type:uuid;not null" json:"device_id"`
	PartID    uuid.UUID `gorm:"type:uuid;not null;uniqueIndex" json:"part_id"`
	Operation string    `gorm:"size:16;not null" json:"operation"`
	CreatedAt time.Time `gorm:"not null" json:"created_at"`
}

func (WorkPartClaim) TableName() string { return "ast_ticket_part_claim" }

type WorkDeviceIP struct {
	AllocationID   uuid.UUID  `json:"allocation_id"`
	OrderID        uuid.UUID  `json:"order_id"`
	TaskID         uuid.UUID  `json:"task_id"`
	AddressID      uuid.UUID  `json:"address_id"`
	SubnetID       uuid.UUID  `json:"subnet_id"`
	NetworkScopeID uuid.UUID  `json:"network_scope_id"`
	SecurityZoneID *uuid.UUID `json:"security_zone_id,omitempty"`
	IPInteger      int64      `gorm:"column:ip_integer" json:"ip_integer"`
	Address        string     `gorm:"column:address" json:"address"`
	CIDR           string     `gorm:"column:cidr" json:"cidr"`
	VLANID         *int       `gorm:"column:vlan_id" json:"vlan_id,omitempty"`
	UsageType      string     `json:"usage_type"`
	Role           string     `json:"role"`
	Port           string     `json:"port"`
}

type TaskTypeDescriptor struct {
	TaskType             string   `json:"task_type"`
	Name                 string   `json:"name"`
	Category             string   `json:"category"`
	Description          string   `json:"description"`
	RequiresReservation  bool     `json:"requires_reservation"`
	SupportsAutoExecute  bool     `json:"supports_auto_execute"`
	DefaultExecutionMode string   `json:"default_execution_mode"`
	AllowedDeviceStates  []string `json:"allowed_device_states"`
	SupportedOutcomes    []string `json:"supported_outcomes"`
	DefaultStageOrder    int      `json:"default_stage_order"`
	SupportsDeviceReuse  bool     `json:"supports_device_reuse"`
}

type WorkOrderExecutorOption struct {
	ID       uuid.UUID `json:"id"`
	Username string    `json:"username"`
	Nickname string    `json:"nickname"`
	Email    string    `json:"email"`
	Roles    []string  `json:"roles"`
}

type WorkOrderTaskAssignmentInput struct {
	TaskID        uuid.UUID  `json:"task_id"`
	AssigneeID    *uuid.UUID `json:"assignee_id,omitempty"`
	ExecutorRoles *[]string  `json:"executor_roles,omitempty"`
}

type WorkOrderViewer struct {
	ActorID    uuid.UUID
	ActorRoles []string
	IsAdmin    bool
	CanApprove bool
	CanExecute bool
	CanAccept  bool
}

type WorkDeviceFilter struct {
	TaskType       string
	RackID         *uuid.UUID
	WarehouseID    *uuid.UUID
	SecurityZoneID *uuid.UUID
}

type WorkOrderListFilter struct {
	State      string
	TaskType   string
	Scope      string
	ActorID    uuid.UUID
	ActorRoles []string
	IsAdmin    bool
	CanApprove bool
	CanExecute bool
	CanAccept  bool
}

type WorkOrderTaskInput struct {
	ID            *uuid.UUID `json:"id,omitempty"`
	TaskType      string     `json:"task_type"`
	StageOrder    int        `json:"stage_order"`
	Sequence      int        `json:"sequence"`
	Title         string     `json:"title"`
	ExecutionMode string     `json:"execution_mode,omitempty"`
	ExecutorRoles []string   `json:"executor_roles,omitempty"`
	AssigneeID    *uuid.UUID `json:"assignee_id,omitempty"`
	Payload       any        `json:"payload"`
}

type WorkOrderFactInput struct {
	TaskID          uuid.UUID  `json:"task_id"`
	DeviceID        *uuid.UUID `json:"device_id,omitempty"`
	SubjectKey      string     `json:"subject_key"`
	Outcome         string     `json:"outcome"`
	Evidence        string     `json:"evidence"`
	NetworkVerified bool       `json:"network_verified"`
	EffectiveAt     time.Time  `json:"effective_at"`
	Payload         any        `json:"payload,omitempty"`
}

type WorkOrderCommand struct {
	StocktakeID        *uuid.UUID                     `json:"stocktake_id,omitempty"`
	CanReviewStock     bool                           `json:"-"`
	ExpectedVersion    int64                          `json:"expected_version"`
	WorkflowTemplateID *uuid.UUID                     `json:"workflow_template_id,omitempty"`
	Title              string                         `json:"title"`
	Notes              string                         `json:"notes"`
	Reason             string                         `json:"reason"`
	Tasks              []WorkOrderTaskInput           `json:"tasks,omitempty"`
	Facts              []WorkOrderFactInput           `json:"facts,omitempty"`
	RoleCode           string                         `json:"role_code,omitempty"`
	AssigneeID         *uuid.UUID                     `json:"assignee_id,omitempty"`
	ClearAssignee      bool                           `json:"clear_assignee,omitempty"`
	Assignments        []WorkOrderTaskAssignmentInput `json:"assignments,omitempty"`
	CanChange          bool                           `json:"-"`
	CanPlan            bool                           `json:"-"`
	CanApprove         bool                           `json:"-"`
	CanExecute         bool                           `json:"-"`
	CanAccept          bool                           `json:"-"`
	ActorRoles         []string                       `json:"-"`
	IsAdmin            bool                           `json:"-"`
}
