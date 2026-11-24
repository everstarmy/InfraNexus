package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

const (
	MountOrderLimit        = 100
	WorkOrderMount         = "mount"
	WorkOrderManagementIP  = "management_ip"
	WorkOrderConfiguration = "configuration"
	WorkOrderWarranty      = "warranty"
	WorkOrderOffboard      = "offboard"

	MountDraft             = "draft"
	MountSubmitted         = "submitted"
	MountApproved          = "approved"
	MountExecuting         = "executing"
	MountAcceptancePending = "acceptance_pending"
	MountCompleted         = "completed"
	MountCanceled          = "canceled"

	DeviceInStock   = "in_stock"
	DevicePreMount  = "pre_mount"
	DeviceInService = "in_service"
)

type MountAddressPlan struct {
	SubnetID   uuid.UUID `json:"subnet_id"`
	Address    string    `json:"address"`
	Role       string    `json:"role"`
	Port       string    `json:"port,omitempty"`
	SubnetName string    `json:"subnet_name,omitempty"`
}

type MountTarget struct {
	DeviceID  uuid.UUID          `json:"device_id"`
	RackID    *uuid.UUID         `json:"rack_id"`
	StartUnit int                `json:"start_unit"`
	Addresses []MountAddressPlan `json:"addresses"`
	Parts     []WorkPartChange   `json:"parts,omitempty"`
}

type MountPlanItem struct {
	MountTarget
	AssetCode            string     `json:"asset_code"`
	SerialNumber         string     `json:"serial_number"`
	ModelName            string     `json:"model_name"`
	SourceLocation       string     `json:"source_location"`
	SourceCustodyID      *uuid.UUID `json:"source_custody_location_id"`
	HeightU              int        `json:"height_u"`
	RackPath             string     `json:"rack_path"`
	DeviceVersion        int64      `json:"device_version,omitempty"`
	ConfigurationVersion int64      `json:"configuration_version,omitempty"`
}

type MountOrderSummary struct {
	AssetRecord
	Kind                 string     `gorm:"not null;default:mount" json:"kind"`
	Number               string     `json:"number"`
	Title                string     `json:"title"`
	Notes                string     `json:"notes"`
	State                string     `json:"state"`
	ItemCount            int        `json:"item_count"`
	ApplicantID          uuid.UUID  `json:"applicant_id"`
	ApplicantName        string     `gorm:"->;-:migration" json:"applicant_name"`
	ReservationExpiresAt *time.Time `json:"reservation_expires_at"`
	StartedAt            *time.Time `json:"started_at"`
	CompletedAt          *time.Time `json:"completed_at"`
}

type MountOrder struct {
	MountOrderSummary
	Plan    datatypes.JSONType[[]MountPlanItem]  `gorm:"type:jsonb" json:"items"`
	Options datatypes.JSONType[WorkOrderOptions] `gorm:"column:change_options;type:jsonb" json:"change_options"`
}

func (MountOrder) TableName() string { return "ast_ticket" }

type MountDeviceOption struct {
	DeviceID       uuid.UUID  `json:"device_id"`
	AssetCode      string     `json:"asset_code"`
	SerialNumber   string     `json:"serial_number"`
	ModelName      string     `json:"model_name"`
	LocationPath   string     `json:"location_path"`
	CustodyID      *uuid.UUID `json:"-"`
	MountingType   string     `json:"mounting_type"`
	HeightU        int        `json:"height_u"`
	LifecycleState string     `json:"lifecycle_state"`
}

type MountRackOption struct {
	ID             uuid.UUID  `json:"id"`
	Path           string     `json:"path"`
	HeightU        int        `json:"height_u"`
	SecurityZoneID *uuid.UUID `json:"security_zone_id"`
}

type MountIssue struct {
	DeviceID uuid.UUID `json:"device_id"`
	Field    string    `json:"field"`
	Message  string    `json:"message"`
}

type MountEvent struct {
	ID         uuid.UUID  `json:"id"`
	OrderID    uuid.UUID  `json:"order_id"`
	Version    int64      `json:"version"`
	Action     string     `json:"action"`
	State      string     `json:"state"`
	Reason     string     `json:"reason"`
	ActorID    *uuid.UUID `json:"actor_id"`
	ActorName  string     `gorm:"->;-:migration" json:"actor_name"`
	RequestID  string     `json:"request_id"`
	RecordedAt time.Time  `json:"recorded_at"`
}

func (MountEvent) TableName() string { return "ast_ticket_action" }

type MountFactInput struct {
	DeviceID        uuid.UUID `json:"device_id"`
	Outcome         string    `json:"outcome"`
	EffectiveAt     time.Time `json:"effective_at"`
	Evidence        string    `json:"evidence"`
	NetworkVerified bool      `json:"network_verified"`
}

type MountFact struct {
	MountFactInput
	ID           uuid.UUID `json:"id"`
	OrderID      uuid.UUID `json:"order_id"`
	ActionID     uuid.UUID `json:"action_id"`
	OrderVersion int64     `json:"order_version"`
	RecordedAt   time.Time `json:"recorded_at"`
}

func (MountFact) TableName() string { return "ast_execution_fact" }

type MountOrderDetail struct {
	MountOrder
	LatestFacts []MountFact `json:"latest_facts"`
}

type MountChange struct {
	Kind                 string            `json:"kind,omitempty"`
	Options              *WorkOrderOptions `json:"change_options,omitempty"`
	ExpectedVersion      int64             `json:"expected_version"`
	Title                string            `json:"title"`
	Notes                string            `json:"notes"`
	Items                []MountTarget     `json:"items"`
	Reason               string            `json:"reason"`
	ReservationExpiresAt *time.Time        `json:"reservation_expires_at"`
	Facts                []MountFactInput  `json:"facts"`
}

type MountCommand struct {
	OrderID, ActorID uuid.UUID
	Action, Key      string
	CanChange        bool
	MountChange
}

type MountClaim struct {
	DeviceID uuid.UUID `gorm:"primaryKey"`
	OrderID  uuid.UUID
}

func (MountClaim) TableName() string { return "ast_ticket_device_claim" }

type MountIPAllocation struct {
	ID             uuid.UUID `gorm:"primaryKey"`
	AddressID      uuid.UUID
	OrderID        uuid.UUID
	DeviceID       uuid.UUID
	Role           string
	Port           string
	SubnetID       uuid.UUID `gorm:"->;-:migration"`
	NetworkScopeID uuid.UUID `gorm:"->;-:migration"`
	IPInteger      int64     `gorm:"->;-:migration"`
	CIDR           string    `gorm:"->;-:migration;column:cidr"`
	VLANID         *int      `gorm:"->;-:migration"`
	UsageType      string    `gorm:"->;-:migration"`
}

func (MountIPAllocation) TableName() string { return "ipam_allocation" }

func (a MountIPAllocation) WithSubnet(row IPAddress, subnet Subnet) MountIPAllocation {
	a.SubnetID, a.NetworkScopeID, a.IPInteger = row.SubnetID, row.NetworkScopeID, row.IPInteger
	a.CIDR, a.VLANID, a.UsageType = subnet.CIDR, subnet.VLANID, subnet.UsageType
	return a
}

type MountIPEvent struct {
	ID           uuid.UUID  `json:"id"`
	OrderID      uuid.UUID  `json:"order_id"`
	ActionID     uuid.UUID  `json:"action_id"`
	AllocationID uuid.UUID  `json:"allocation_id"`
	AddressID    uuid.UUID  `json:"address_id"`
	DeviceID     uuid.UUID  `json:"device_id"`
	SubnetID     uuid.UUID  `json:"subnet_id"`
	NetworkScope uuid.UUID  `json:"network_scope_id"`
	Address      string     `json:"address"`
	CIDR         string     `gorm:"column:cidr" json:"cidr"`
	VLANID       *int       `json:"vlan_id"`
	UsageType    string     `json:"usage_type"`
	Role         string     `json:"role"`
	Port         string     `json:"port"`
	FromState    string     `json:"from_state"`
	ToState      string     `json:"to_state"`
	EffectiveAt  time.Time  `json:"effective_at"`
	FieldAt      *time.Time `json:"field_at"`
	RecordedAt   time.Time  `json:"recorded_at"`
}

func (MountIPEvent) TableName() string { return "ipam_ip_history" }

type MountPositionEvent struct {
	ID              uuid.UUID  `json:"id"`
	OrderID         uuid.UUID  `json:"order_id"`
	ActionID        uuid.UUID  `json:"action_id"`
	DeviceID        uuid.UUID  `json:"device_id"`
	RackID          uuid.UUID  `json:"rack_id"`
	SourceCustodyID *uuid.UUID `json:"source_custody_location_id"`
	RackPath        string     `json:"rack_path"`
	StartUnit       int        `json:"start_unit"`
	HeightU         int        `json:"height_u"`
	State           string     `json:"state"`
	EffectiveAt     time.Time  `json:"effective_at"`
	FieldAt         *time.Time `json:"field_at"`
}

func (MountPositionEvent) TableName() string { return "ast_device_position_history" }

type MountOutbox struct {
	ID            uuid.UUID
	ActionID      uuid.UUID
	OrderID       uuid.UUID
	DeviceID      uuid.UUID
	OrderVersion  int64
	SchemaVersion int
	EventType     string
	OccurredAt    time.Time
}

func (MountOutbox) TableName() string { return "ast_lifecycle_outbox" }

type MountAllocationSet struct {
	Claims []MountClaim
	Units  []RackUnitAllocation
	IPs    []MountIPAllocation
}

type MountRepository interface {
	List(context.Context, string, ManagedQuery) ([]MountOrderSummary, int64, error)
	Order(context.Context, uuid.UUID) (MountOrder, error)
	Create(context.Context, *MountOrder) error
	Save(context.Context, *MountOrder) error
	Devices(context.Context, []uuid.UUID, ManagedQuery) ([]MountDeviceOption, int64, error)
	Racks(context.Context, []uuid.UUID, ManagedQuery) ([]MountRackOption, int64, error)
	Subnets(context.Context, []uuid.UUID, ManagedQuery) ([]Subnet, int64, error)
	LockTopology(context.Context) error
	Owned(context.Context, uuid.UUID) (MountAllocationSet, error)
	Reserve(context.Context, MountAllocationSet) error
	Finish(context.Context, uuid.UUID, MountAllocationSet, bool) error
	SetIPStates(context.Context, []uuid.UUID, string, string) error
	AddAction(context.Context, *MountEvent) error
	AddFacts(context.Context, []MountFact) error
	AddResourceEvents(context.Context, []MountPositionEvent, []MountIPEvent, []MountOutbox) error
	History(context.Context, uuid.UUID, ManagedQuery) ([]MountEvent, int64, error)
	Facts(context.Context, uuid.UUID, ManagedQuery) ([]MountFact, int64, error)
	LatestFacts(context.Context, uuid.UUID, int64) ([]MountFact, error)
	Positions(context.Context, uuid.UUID, ManagedQuery) ([]MountPositionEvent, int64, error)
	IPHistory(context.Context, uuid.UUID, ManagedQuery) ([]MountIPEvent, int64, error)
	Expired(context.Context, time.Time) ([]uuid.UUID, error)
	AssetRecords(context.Context) ReceivingRepositories
	WorkParts(context.Context, uuid.UUID, ManagedQuery) ([]WorkPartOption, int64, error)
	WorkPartLabels(context.Context, []uuid.UUID) (map[uuid.UUID]string, error)
	CurrentIPs(context.Context, uuid.UUID) ([]MountIPAllocation, error)
	ReserveUpdates(context.Context, []MountClaim, []WorkPartClaim, []MountIPAllocation) error
	ClearUpdateClaims(context.Context, uuid.UUID) error
	DeleteActiveIPs(context.Context, []uuid.UUID) error
	ReleaseDeviceUnits(context.Context, uuid.UUID, uuid.UUID, int) error
}

type MountService interface {
	List(context.Context, string, ManagedQuery) ([]MountOrderSummary, int64, error)
	Detail(context.Context, uuid.UUID) (MountOrderDetail, error)
	Preview(context.Context, uuid.UUID) ([]MountIssue, error)
	Apply(context.Context, MountCommand) (MountOrder, error)
	Devices(context.Context, ManagedQuery) ([]MountDeviceOption, int64, error)
	Racks(context.Context, ManagedQuery) ([]MountRackOption, int64, error)
	Units(context.Context, uuid.UUID) (RackUnitView, error)
	Subnets(context.Context, ManagedQuery) ([]Subnet, int64, error)
	History(context.Context, uuid.UUID, ManagedQuery) ([]MountEvent, int64, error)
	Facts(context.Context, uuid.UUID, ManagedQuery) ([]MountFact, int64, error)
	Positions(context.Context, uuid.UUID, ManagedQuery) ([]MountPositionEvent, int64, error)
	IPHistory(context.Context, uuid.UUID, ManagedQuery) ([]MountIPEvent, int64, error)
	Expire(context.Context) error
	WorkParts(context.Context, uuid.UUID, ManagedQuery) ([]WorkPartOption, int64, error)
}
