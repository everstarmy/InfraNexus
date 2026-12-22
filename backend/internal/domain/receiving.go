package domain

import (
	"context"
	"encoding/json/jsontext"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
)

// AssetRecord gives mutable records a stable identity and optimistic revision.
type AssetRecord struct {
	ID        uuid.UUID `gorm:"type:uuid;primaryKey" json:"id"`
	Version   int64     `gorm:"not null;default:1" json:"version"`
	CreatedAt time.Time `gorm:"not null" json:"created_at"`
	UpdatedAt time.Time `gorm:"not null" json:"updated_at"`
}

// AssetSpec is the versioned, validated specification shared by catalog DTOs.
type AssetSpec struct {
	SchemaVersion       int      `json:"schema_version"`
	CapacityBytes       *int64   `json:"capacity_bytes,omitempty"`
	MemoryGeneration    *string  `json:"memory_generation,omitempty"`
	SpeedMTS            *int     `json:"speed_mt_s,omitempty"`
	ECC                 *bool    `json:"ecc,omitempty"`
	Interface           *string  `json:"interface,omitempty"`
	MediaType           *string  `json:"media_type,omitempty"`
	FormFactor          *string  `json:"form_factor,omitempty"`
	Socket              *string  `json:"socket,omitempty"`
	Cores               *int     `json:"cores,omitempty"`
	Threads             *int     `json:"threads,omitempty"`
	BaseFrequencyMHz    *int     `json:"base_frequency_mhz,omitempty"`
	Protocol            *string  `json:"protocol,omitempty"`
	PortCount           *int     `json:"port_count,omitempty"`
	SpeedMbps           *int64   `json:"speed_mbps,omitempty"`
	RatedPowerW         *int     `json:"rated_power_w,omitempty"`
	InputType           *string  `json:"input_type,omitempty"`
	CacheBytes          *int64   `json:"cache_bytes,omitempty"`
	HasNonvolatileCache *bool    `json:"has_nonvolatile_cache,omitempty"`
	Connector           *string  `json:"connector,omitempty"`
	WavelengthNM        *int     `json:"wavelength_nm,omitempty"`
	WidthMM             *float64 `json:"width_mm,omitempty"`
	DepthMM             *float64 `json:"depth_mm,omitempty"`
	WeightKG            *float64 `json:"weight_kg,omitempty"`
	Description         *string  `json:"description,omitempty"`
}
type AssetLocation struct {
	WarehouseID   uuid.UUID  `json:"warehouse_id"`
	BinID         *uuid.UUID `json:"bin_id"`
	WarehouseName string     `json:"warehouse_name,omitempty"`
	BinName       string     `json:"bin_name,omitempty"`
	Path          string     `json:"path,omitempty"`
}
type DevicePhysicalSpec struct {
	MountingType string    `json:"mounting_type"`
	HeightU      *int      `json:"height_u"`
	RatedPowerW  *int      `json:"rated_power_w"`
	Spec         AssetSpec `json:"spec"`
}

type AssetSnapshot struct {
	PhysicalSpec     *DevicePhysicalSpec `json:"physical_spec,omitempty"`
	SchemaVersion    int                 `json:"schema_version"`
	Name             string              `json:"name"`
	ManufacturerName string              `json:"manufacturer_name"`
	ModelRevisionID  uuid.UUID           `json:"model_revision_id"`
	SerialNumber     *string             `json:"serial_number"`
	Spec             AssetSpec           `json:"spec"`
	Location         *AssetLocation      `json:"location,omitempty"`
}

type CatalogModel struct {
	// Shared with part_model. Only ast_device_model stores the optional panel override.
	BrocadeModel   string                                  `gorm:"-:migration;size:16" json:"brocade_model,omitempty"`
	PhysicalSpec   *datatypes.JSONType[DevicePhysicalSpec] `gorm:"type:jsonb" json:"physical_spec,omitempty"`
	LastRevisionNo int                                     `gorm:"not null;default:0" json:"-"`
	DeletedAt      gorm.DeletedAt                          `gorm:"index" json:"-"`
	AssetRecord
	ManufacturerID uuid.UUID `gorm:"type:uuid;not null" json:"manufacturer_id"`
	Name           string    `gorm:"size:128;not null" json:"name"`
	PartNo         string    `gorm:"size:128" json:"part_no,omitempty"`
	ModelName      string    `gorm:"size:128" json:"model_name,omitempty"`
	NormalizedKey  string    `gorm:"size:128;not null" json:"-"`
	Kind           string    `gorm:"size:32" json:"kind,omitempty"`
	Category       string    `gorm:"size:32" json:"category,omitempty"`
	Status         int       `gorm:"not null" json:"status"`
	Description    string    `gorm:"size:1024" json:"description"`
}

func (CatalogModel) TableName() string { return "ast_device_model" }

// PortTemplate describes one physical connector relative to the revision's host.
// Channel order is lane order. An absent index is unknown, including on fixed switches.
type PortTemplate struct {
	Name      string        `json:"name"`
	Protocol  string        `json:"protocol"`
	Connector string        `json:"connector"`
	SpeedMbps int64         `json:"speed_mbps"`
	Channels  []PortChannel `json:"channels"`
}

type PortChannel struct {
	Number string `json:"number"`
	Index  *int   `json:"index,omitempty"`
}

type CatalogRevision struct {
	PortTemplates datatypes.JSONType[[]PortTemplate] `gorm:"-:migration;type:jsonb" json:"port_templates"`
	AssetRecord
	ModelID      uuid.UUID `gorm:"type:uuid;not null" json:"model_id"`
	Name         string    `gorm:"size:128;not null;default:''" json:"name,omitempty"`
	Description  string    `gorm:"size:1024;not null;default:''" json:"description,omitempty"`
	Status       int       `gorm:"not null;default:1" json:"status"`
	RevisionNo   int       `gorm:"not null" json:"revision_no"`
	State        string    `gorm:"size:16;not null" json:"state"`
	TrackingMode string    `gorm:"size:16" json:"tracking_mode,omitempty"`
	Unit         string    `gorm:"size:16" json:"unit,omitempty"`

	Spec        datatypes.JSONType[AssetSpec] `gorm:"type:jsonb;not null" json:"spec,omitzero"`
	PublishedAt *time.Time                    `gorm:"default:null" json:"published_at"`
	PublishedBy *uuid.UUID                    `gorm:"type:uuid" json:"published_by"`
}

func (CatalogRevision) TableName() string { return "ast_device_model_revision" }

type ModelComponent struct {
	AssetRecord
	RevisionID          uuid.UUID `gorm:"type:uuid;not null" json:"device_model_revision_id"`
	PartModelRevisionID uuid.UUID `gorm:"type:uuid;not null" json:"part_model_revision_id"`
	Quantity            int       `gorm:"not null" json:"quantity"`
	Required            bool      `gorm:"not null" json:"required"`
}

func (ModelComponent) TableName() string { return "ast_model_standard_component" }

type ModelCompatibility struct {
	AssetRecord
	DeviceModelID       uuid.UUID  `gorm:"type:uuid;not null" json:"device_model_id"`
	PartModelRevisionID uuid.UUID  `gorm:"type:uuid;not null" json:"part_model_revision_id"`
	Status              string     `gorm:"size:16;not null" json:"status"`
	EvidenceNote        string     `gorm:"size:1024;not null" json:"evidence_note"`
	ConfirmedBy         *uuid.UUID `gorm:"type:uuid" json:"confirmed_by"`
	ConfirmedAt         *time.Time `gorm:"" json:"confirmed_at"`
}

func (ModelCompatibility) TableName() string { return "part_compatibility" }

const OrderAdminRoleCode = "order-admin"

type WarrantyTerms struct {
	ContractNo string     `json:"contract_no,omitempty" gorm:"size:128;not null;default:''"`
	SLA        string     `json:"sla,omitempty" gorm:"size:256;not null;default:''"`
	Months     int        `json:"months" gorm:"not null;default:0"`
	StartDate  *AssetDate `json:"start_date" gorm:"type:date"`
	EndDate    *AssetDate `json:"end_date" gorm:"type:date"`
	Provider   string     `json:"provider" gorm:"size:128;not null;default:''"`
}

type DeviceContract struct {
	ID        uuid.UUID     `json:"id"`
	SourceID  uuid.UUID     `json:"source_id"`
	Number    string        `json:"number"`
	Category  string        `json:"category"`
	Kind      string        `json:"kind"`
	Revision  int           `json:"revision"`
	CreatedAt time.Time     `json:"created_at"`
	Warranty  WarrantyTerms `gorm:"serializer:json" json:"warranty"`
	Current   bool          `json:"current"`
}

type OrderContract struct {
	Warranty *WarrantyTerms `gorm:"serializer:json;type:jsonb" json:"warranty,omitempty"`
	AssetRecord
	PurchaseBatchID uuid.UUID `gorm:"type:uuid;not null" json:"purchase_batch_id"`
	Revision        int       `json:"revision"`
	Kind            string    `json:"kind"`
	Filename        string    `json:"filename"`
	UploadedBy      uuid.UUID `gorm:"type:uuid" json:"uploaded_by"`
	Content         []byte    `gorm:"type:bytea" json:"-"`
}

func (OrderContract) TableName() string { return "ast_order_contract" }

type SupplierSpend struct {
	SupplierID    uuid.UUID `json:"supplier_id"`
	SupplierName  string    `json:"supplier_name"`
	OrderCount    int64     `json:"order_count"`
	UnpricedLines int64     `json:"unpriced_lines"`
	OrderedCents  string    `json:"ordered_cents"`
	AcceptedCents string    `json:"accepted_cents"`
	PendingCents  string    `json:"pending_cents"`
	ClosedCents   string    `json:"closed_cents"`
}

type ContractChoice struct {
	ID           uuid.UUID     `json:"id"`
	Category     string        `json:"category"`
	Number       string        `json:"number"`
	SourceNumber string        `json:"source_number"`
	Warranty     WarrantyTerms `gorm:"serializer:json" json:"warranty"`
}
type ContractBatchResult struct {
	Category  string      `json:"category"`
	DeviceIDs []uuid.UUID `json:"device_ids"`
	ID        uuid.UUID   `json:"id"`
	Linked    int         `json:"linked"`
	Existing  int         `json:"existing"`
}
type RenewalCounts struct {
	Expiring int64 `json:"expiring"`
	Expired  int64 `json:"expired"`
	Unknown  int64 `json:"unknown"`
}
type RenewalProgress struct {
	DeviceID uuid.UUID  `json:"-"`
	State    string     `json:"state"`
	OrderID  *uuid.UUID `json:"order_id,omitempty"`
	Number   string     `json:"number,omitempty"`
}
type RenewalGroup struct {
	InProgress    int64      `json:"in_progress"`
	GroupKey      string     `json:"group_key"`
	Category      string     `json:"category"`
	Number        string     `json:"number"`
	Provider      string     `json:"provider"`
	Devices       int64      `json:"devices"`
	FirstEnd      *AssetDate `json:"first_end"`
	LastEnd       *AssetDate `json:"last_end"`
	RemainingDays *int       `json:"remaining_days"`
}
type ProcurementRepository interface {
	RenewalProgress(context.Context, []uuid.UUID, *WorkOrderViewer) (map[uuid.UUID]*RenewalProgress, error)
	RenewalCounts(context.Context) (RenewalCounts, error)
	RenewalGroups(context.Context, string, AssetQuery) (AssetRows[RenewalGroup], error)
	ContractChoices(context.Context, AssetQuery) (AssetRows[ContractChoice], error)
	LinkContract(context.Context, string, uuid.UUID, []uuid.UUID) (ContractBatchResult, error)
	ContractsForDevices(context.Context, []uuid.UUID) (map[uuid.UUID][]DeviceContract, error)
	DeviceContracts(context.Context, uuid.UUID) ([]DeviceContract, error)
	SupplierSpend(context.Context, AssetQuery, *uuid.UUID) (AssetRows[SupplierSpend], error)
	ContractContent(context.Context, uuid.UUID, uuid.UUID) ([]byte, error)
}

type ArrivalOrder struct {
	ContractNo          *string    `gorm:"size:128" json:"contract_no"`
	SubmittedContractID *uuid.UUID `gorm:"type:uuid" json:"submitted_contract_id"`
	SubmittedBy         *uuid.UUID `gorm:"type:uuid" json:"submitted_by"`
	AssetRecord
	Number              string     `gorm:"size:64;not null" json:"number"`
	Name                string     `gorm:"size:128;not null" json:"name"`
	SupplierID          uuid.UUID  `gorm:"type:uuid;not null" json:"supplier_id"`
	ExternalOrderNo     *string    `gorm:"size:128" json:"external_order_no"`
	ExpectedArrivalDate *AssetDate `gorm:"type:date" json:"expected_arrival_date"`
	Description         string     `gorm:"size:1024" json:"description"`
	State               string     `gorm:"size:16;not null" json:"state"`
	CreatedBy           uuid.UUID  `gorm:"type:uuid;not null" json:"created_by"`
	OpenedAt            *time.Time `gorm:"" json:"opened_at"`
	CompletedAt         *time.Time `gorm:"" json:"completed_at"`
	ClosedAt            *time.Time `gorm:"" json:"closed_at"`
	CloseReason         *string    `gorm:"size:1024" json:"close_reason"`
}

func (ArrivalOrder) TableName() string { return "ast_purchase_batch" }

type ArrivalLine struct {
	UnitPriceCents *int64        `json:"-"`
	Warranty       WarrantyTerms `gorm:"embedded;embeddedPrefix:warranty_" json:"warranty"`
	AssetRecord
	PurchaseBatchID       uuid.UUID `gorm:"type:uuid;not null" json:"purchase_batch_id"`
	LineNo                int       `gorm:"not null" json:"line_no"`
	DeviceModelRevisionID uuid.UUID `gorm:"type:uuid;not null" json:"device_model_revision_id"`
	PlannedQuantity       int       `gorm:"not null" json:"planned_quantity"`
	AcceptedQuantity      int       `gorm:"not null" json:"accepted_quantity"`
	Note                  string    `gorm:"size:1024" json:"note"`
}

func (ArrivalLine) TableName() string { return "ast_purchase_line" }

type ArrivalComponent struct {
	AssetRecord
	PurchaseLineID      uuid.UUID `gorm:"type:uuid;not null" json:"purchase_line_id"`
	PartModelRevisionID uuid.UUID `gorm:"type:uuid;not null" json:"part_model_revision_id"`
	Quantity            int       `gorm:"not null" json:"quantity"`
	Required            bool      `gorm:"not null" json:"required"`
}

func (ArrivalComponent) TableName() string { return "ast_purchase_line_component" }

type Receipt struct {
	AssetRecord
	Number          string                            `gorm:"size:64;not null" json:"number"`
	PurchaseBatchID uuid.UUID                         `gorm:"type:uuid;not null" json:"purchase_batch_id"`
	State           string                            `gorm:"size:16;not null" json:"state"`
	Note            string                            `gorm:"size:1024" json:"note"`
	CreatedBy       uuid.UUID                         `gorm:"type:uuid;not null" json:"created_by"`
	CompletedBy     *uuid.UUID                        `gorm:"type:uuid" json:"completed_by"`
	CompletedAt     *time.Time                        `gorm:"" json:"completed_at"`
	CanceledAt      *time.Time                        `gorm:"" json:"canceled_at"`
	CancelReason    *string                           `gorm:"size:1024" json:"cancel_reason"`
	Result          datatypes.JSONType[ReceiptResult] `gorm:"type:jsonb;not null" json:"result"`
}

func (Receipt) TableName() string { return "ast_receipt" }

type ReceiptItem struct {
	InspectorName  string `gorm:"size:128;not null;default:''" json:"inspector_name"`
	InspectionNote string `gorm:"size:1024;not null;default:''" json:"inspection_note"`
	SNRuleVersion  int    `gorm:"not null;default:1" json:"sn_rule_version"`
	AssetRecord
	ReceiptID              uuid.UUID  `gorm:"type:uuid;not null" json:"receipt_id"`
	PurchaseLineID         uuid.UUID  `gorm:"type:uuid;not null" json:"purchase_line_id"`
	DeviceModelRevisionID  uuid.UUID  `gorm:"type:uuid;not null" json:"device_model_revision_id"`
	SerialNumber           *string    `gorm:"size:128" json:"serial_number"`
	NormalizedSN           *string    `gorm:"size:128" json:"-"`
	CustodyLocationID      *uuid.UUID `gorm:"type:uuid" json:"custody_location_id"`
	InspectionResult       string     `gorm:"size:16;not null" json:"inspection_result"`
	InspectedAt            *time.Time `gorm:"" json:"inspected_at"`
	DifferenceReason       *string    `gorm:"size:1024" json:"difference_reason"`
	RejectReason           *string    `gorm:"size:1024" json:"reject_reason"`
	ConfigurationConfirmed bool       `gorm:"not null" json:"configuration_confirmed"`
}

func (ReceiptItem) TableName() string { return "ast_receipt_item" }

type ReceiptComponent struct {
	SlotKey       *string `gorm:"size:64" json:"slot_key"`
	SNRuleVersion int     `gorm:"not null;default:1" json:"sn_rule_version"`
	AssetRecord
	ReceiptItemID       uuid.UUID  `gorm:"type:uuid;not null" json:"receipt_item_id"`
	PartModelRevisionID uuid.UUID  `gorm:"type:uuid;not null" json:"part_model_revision_id"`
	SerialNumber        *string    `gorm:"size:128" json:"serial_number"`
	NormalizedSN        *string    `gorm:"size:128" json:"-"`
	InitialPlacement    string     `gorm:"size:16;not null" json:"initial_placement"`
	CustodyLocationID   *uuid.UUID `gorm:"type:uuid" json:"custody_location_id"`
}

func (ReceiptComponent) TableName() string { return "ast_receipt_component" }

type CustodyLocation struct {
	AssetRecord
	Kind        string     `gorm:"size:16;not null" json:"kind"`
	WarehouseID *uuid.UUID `gorm:"type:uuid" json:"warehouse_id"`
	BinID       *uuid.UUID `gorm:"type:uuid" json:"bin_id"`
}

func (CustodyLocation) TableName() string { return "ast_custody_location" }

type AssetObject struct {
	AssetRecord
	ObjectType string `gorm:"size:16;not null" json:"object_type"`
}

func (AssetObject) TableName() string { return "res_object" }

type AssetDevice struct {
	AcquisitionCents *int64        `json:"-"`
	Warranty         WarrantyTerms `gorm:"embedded;embeddedPrefix:warranty_" json:"warranty"`
	SNRuleVersion    int           `gorm:"not null;default:1" json:"sn_rule_version"`
	AssetRecord
	AssetCode                string     `gorm:"size:64;not null" json:"asset_code"`
	DeviceModelRevisionID    uuid.UUID  `gorm:"type:uuid;not null" json:"device_model_revision_id"`
	ManufacturerID           uuid.UUID  `gorm:"type:uuid;not null" json:"manufacturer_id"`
	SerialNumber             string     `gorm:"size:128;not null" json:"serial_number"`
	NormalizedSN             string     `gorm:"size:128;not null" json:"-"`
	SupplierID               uuid.UUID  `gorm:"type:uuid;not null" json:"supplier_id"`
	SourceReceiptItemID      uuid.UUID  `gorm:"type:uuid;not null" json:"source_receipt_item_id"`
	LifecycleState           string     `gorm:"size:16;not null" json:"lifecycle_state"`
	CurrentCustodyLocationID *uuid.UUID `gorm:"type:uuid" json:"current_custody_location_id"`
	ConfigurationVersion     int64      `gorm:"not null" json:"configuration_version"`
}

func (AssetDevice) TableName() string { return "ast_device" }

// HardwareGroup describes installed units with the same published component revision.
type HardwareGroup struct {
	DeviceID   uuid.UUID                     `json:"-"`
	RevisionID uuid.UUID                     `json:"revision_id"`
	Kind       string                        `json:"kind"`
	Name       string                        `json:"name"`
	Quantity   int                           `json:"quantity"`
	Spec       datatypes.JSONType[AssetSpec] `json:"spec"`
}
type DeviceLedgerInfo struct {
	BrocadeModel      string                                  `json:"brocade_model,omitempty"`
	DeviceID          uuid.UUID                               `json:"-"`
	Category          string                                  `json:"category,omitempty"`
	PhysicalSpec      *datatypes.JSONType[DevicePhysicalSpec] `json:"physical_spec,omitempty"`
	ManufacturerName  string                                  `json:"manufacturer_name"`
	SupplierName      string                                  `json:"supplier_name"`
	ModelName         string                                  `json:"model_name"`
	ConfigurationName string                                  `json:"configuration_name"`
	LocationPath      string                                  `json:"location_path"`
	CurrentRackID     *uuid.UUID                              `json:"current_rack_id,omitempty"`
	CurrentStartUnit  *int                                    `json:"current_start_unit,omitempty"`
	MountedHeightU    *int                                    `json:"mounted_height_u,omitempty"`
	ReceiptID         uuid.UUID                               `json:"receipt_id"`
	ReceiptNumber     string                                  `json:"receipt_number"`
	PurchaseBatchID   *uuid.UUID                              `json:"purchase_batch_id,omitempty"`
	OrderNumber       string                                  `json:"order_number"`
	ContractNumber    string                                  `json:"contract_number"`
	AcceptedAt        *time.Time                              `json:"accepted_at"`
	Hardware          []HardwareGroup                         `gorm:"-" json:"hardware"`
	ManagementIPs     []DeviceManagementIP                    `gorm:"-" json:"management_ips,omitempty"`
}

type DeviceManagementIP struct {
	DeviceID uuid.UUID `json:"-"`
	Address  string    `json:"address"`
	Role     string    `json:"role"`
}

type DeviceFilterOption struct {
	ID    uuid.UUID `json:"id"`
	Label string    `json:"label"`
}

type DeviceFilterQuery struct {
	AssetQuery
	Kind   string
	ID     *uuid.UUID
	RoomID *uuid.UUID
}

type EquipmentAlertHistoryEntry struct {
	Status      string     `json:"status"`
	Note        string     `json:"note,omitempty"`
	WorkOrderID *uuid.UUID `json:"work_order_id,omitempty"`
	ActorID     uuid.UUID  `json:"actor_id"`
	ActorName   string     `json:"actor_name"`
	At          time.Time  `json:"at"`
}

type EquipmentAlertHandling struct {
	ID            uuid.UUID                                       `gorm:"type:uuid;primaryKey" json:"id"`
	DeviceID      uuid.UUID                                       `gorm:"type:uuid;not null" json:"device_id"`
	Fingerprint   string                                          `gorm:"size:64;not null" json:"fingerprint"`
	Level         string                                          `gorm:"size:16;not null" json:"level"`
	Subject       string                                          `gorm:"size:256;not null;default:''" json:"subject"`
	Message       string                                          `gorm:"size:1024;not null;default:''" json:"message"`
	Status        string                                          `gorm:"size:24;not null" json:"status"`
	Note          string                                          `gorm:"size:1024;not null;default:''" json:"note"`
	WorkOrderID   *uuid.UUID                                      `gorm:"type:uuid" json:"work_order_id,omitempty"`
	HandledBy     uuid.UUID                                       `gorm:"type:uuid;not null" json:"handled_by"`
	HandledByName string                                          `gorm:"size:128;not null;default:''" json:"handled_by_name"`
	HandledAt     time.Time                                       `gorm:"not null" json:"handled_at"`
	UpdatedAt     time.Time                                       `gorm:"not null" json:"updated_at"`
	History       datatypes.JSONSlice[EquipmentAlertHistoryEntry] `gorm:"type:jsonb;not null" json:"history"`
}

func (EquipmentAlertHandling) TableName() string { return "ast_equipment_alert_handling" }

type EquipmentAlert struct {
	Fingerprint string                  `json:"fingerprint,omitempty"`
	Code        string                  `json:"code,omitempty"`
	Level       string                  `json:"level"`
	Subject     string                  `json:"subject"`
	Message     string                  `json:"message"`
	OccurredAt  *time.Time              `json:"occurred_at,omitempty"`
	Handling    *EquipmentAlertHandling `json:"handling,omitempty"`
}

type ObservedMetricReading struct {
	Key        string     `json:"key"`
	Subject    string     `json:"subject"`
	Value      float64    `json:"value"`
	ObservedAt *time.Time `json:"observed_at,omitempty"`
}

type ObservationSummary struct {
	ObservedAt          *time.Time `json:"observed_at,omitempty"`
	Source              string     `json:"source,omitempty"`
	Health              string     `json:"health"`
	ActiveAlertCount    int        `json:"active_alert_count"`
	UnhandledAlertCount int        `json:"unhandled_alert_count"`
	CriticalAlertCount  int        `json:"critical_alert_count"`
	LogicalObjectCount  int        `json:"logical_object_count"`
}

// SANLedger is maintained independently of time-series observations.
type SANLedger struct {
	Version   int64           `json:"version"`
	UpdatedAt time.Time       `json:"updated_at"`
	UpdatedBy uuid.UUID       `json:"updated_by"`
	Objects   []LogicalObject `json:"objects"`
}
type LogicalObject struct {
	FID        *int              `json:"fid,omitempty"`
	Attributes map[string]string `json:"attributes,omitempty"`
	Kind       string            `json:"kind"`
	Name       string            `json:"name"`
	Context    string            `json:"context"`
	Members    []string          `json:"members"`
}
type EquipmentObservation struct {
	SampleTimes   map[Capability]time.Time `json:"sample_times,omitempty"`
	ObservedAt    time.Time                `json:"observed_at"`
	Source        string                   `json:"source"`
	Health        string                   `json:"health"`
	Firmware      string                   `json:"firmware,omitempty"`
	SystemInfo    map[string]string        `json:"system_info,omitempty"`
	Alerts        *[]EquipmentAlert        `json:"alerts,omitempty"`
	LogicalConfig *[]LogicalObject         `json:"logical_config,omitempty"`
	Metrics       *[]ObservedMetricReading `json:"metrics,omitempty"`
}
type PanelSample struct {
	TaskID     uuid.UUID  `json:"task_id"`
	Capability Capability `json:"capability"`
	At         time.Time  `json:"at"`
	State      string     `json:"state"`
	Priority   *int       `json:"priority,omitempty"`
}
type AutomaticAttempt struct {
	Capability Capability `json:"capability"`
	StartedAt  time.Time  `json:"started_at"`
	State      string     `json:"state"`
	Reason     string     `json:"reason,omitempty"`
	Priority   *int       `json:"priority,omitempty"`
}

type DeviceLedgerRepository interface {
	AutomaticAttempts(context.Context, uuid.UUID) ([]AutomaticAttempt, error)
	PanelSamples(context.Context, uuid.UUID) ([]PanelSample, error)
	SAN(context.Context, uuid.UUID) (*SANLedger, error)
	SaveSAN(context.Context, uuid.UUID, SANLedger) (bool, error)
	Observation(context.Context, uuid.UUID) (*EquipmentObservation, error)
	Observations(context.Context, []uuid.UUID) (map[uuid.UUID]EquipmentObservation, error)
	StoreObservation(context.Context, uuid.UUID, EquipmentObservation) (bool, error)
	ListAlertHandlings(context.Context, uuid.UUID) ([]EquipmentAlertHandling, error)
	ListAlertHandlingsByDevices(context.Context, []uuid.UUID) (map[uuid.UUID][]EquipmentAlertHandling, error)
	UpsertAlertHandling(context.Context, EquipmentAlertHandling) (*EquipmentAlertHandling, error)
	ActorDisplayName(context.Context, uuid.UUID) (string, error)
	OriginalHardware(context.Context, uuid.UUID) ([]HardwareGroup, error)
	Info(context.Context, []uuid.UUID) (map[uuid.UUID]DeviceLedgerInfo, error)
	FilterOptions(context.Context, DeviceFilterQuery) (AssetRows[DeviceFilterOption], error)
}

type AssetPart struct {
	SNRuleVersion int `gorm:"not null;default:1" json:"sn_rule_version"`
	AssetRecord
	InternalCode             string     `gorm:"size:64;not null" json:"internal_code"`
	PartModelRevisionID      uuid.UUID  `gorm:"type:uuid;not null" json:"part_model_revision_id"`
	ManufacturerID           uuid.UUID  `gorm:"type:uuid;not null" json:"manufacturer_id"`
	SerialNumber             *string    `gorm:"size:128" json:"serial_number"`
	NormalizedSN             *string    `gorm:"size:128" json:"-"`
	RepairOrderID            *uuid.UUID `gorm:"type:uuid" json:"repair_order_id,omitempty"`
	SourceReceiptComponentID *uuid.UUID `gorm:"type:uuid" json:"source_receipt_component_id"`
	QualityState             string     `gorm:"size:16;not null" json:"quality_state"`
}

func (AssetPart) TableName() string { return "part_item" }

type ReceiptBaseline struct {
	AssetRecord
	DeviceID              uuid.UUID                         `gorm:"type:uuid;not null" json:"device_id"`
	ReceiptItemID         uuid.UUID                         `gorm:"type:uuid;not null" json:"receipt_item_id"`
	DeviceModelRevisionID uuid.UUID                         `gorm:"type:uuid;not null" json:"device_model_revision_id"`
	Snapshot              datatypes.JSONType[AssetSnapshot] `gorm:"type:jsonb;not null" json:"snapshot"`
	AcceptedAt            time.Time                         `gorm:"not null" json:"accepted_at"`
	AcceptedBy            uuid.UUID                         `gorm:"type:uuid;not null" json:"accepted_by"`
	ActionID              uuid.UUID                         `gorm:"type:uuid;not null" json:"action_id"`
}

func (ReceiptBaseline) TableName() string { return "ast_receipt_baseline" }

type ReceiptBaselineItem struct {
	AssetRecord
	BaselineID            uuid.UUID                         `gorm:"type:uuid;not null" json:"baseline_id"`
	PartItemID            uuid.UUID                         `gorm:"type:uuid;not null" json:"part_item_id"`
	PartModelRevisionID   uuid.UUID                         `gorm:"type:uuid;not null" json:"part_model_revision_id"`
	Snapshot              datatypes.JSONType[AssetSnapshot] `gorm:"type:jsonb;not null" json:"snapshot"`
	SerialNumberAtReceipt *string                           `gorm:"size:128" json:"serial_number_at_receipt"`
	OriginalSlotKey       *string                           `gorm:"size:64" json:"original_slot_key"`
	OriginalPlacement     string                            `gorm:"size:16;not null" json:"original_placement"`
}

func (ReceiptBaselineItem) TableName() string { return "ast_receipt_baseline_item" }

type PartAllocation struct {
	AssetRecord
	PartItemID      uuid.UUID  `gorm:"type:uuid;not null" json:"part_item_id"`
	DeviceID        uuid.UUID  `gorm:"type:uuid;not null" json:"device_id"`
	SlotKey         *string    `gorm:"size:64" json:"slot_key"`
	InstalledAt     *time.Time `gorm:"" json:"installed_at"`
	RecordedAt      time.Time  `gorm:"not null" json:"recorded_at"`
	RemovedAt       *time.Time `gorm:"" json:"removed_at"`
	EndedRecordedAt *time.Time `gorm:"" json:"ended_recorded_at"`
	StartActionID   uuid.UUID  `gorm:"type:uuid;not null" json:"start_action_id"`
	EndActionID     *uuid.UUID `gorm:"type:uuid" json:"end_action_id"`
}

func (PartAllocation) TableName() string { return "part_slot_allocation" }

type PartPlacement struct {
	AssetRecord
	PartItemID        uuid.UUID  `gorm:"type:uuid;not null" json:"part_item_id"`
	Kind              string     `gorm:"size:16;not null" json:"kind"`
	AllocationID      *uuid.UUID `gorm:"type:uuid" json:"allocation_id"`
	CustodyLocationID *uuid.UUID `gorm:"type:uuid" json:"custody_location_id"`
	LastActionID      uuid.UUID  `gorm:"type:uuid;not null" json:"last_action_id"`
}

func (PartPlacement) TableName() string { return "part_current_placement" }

type AssetAction struct {
	AssetRecord
	Kind        string                             `gorm:"size:64;not null" json:"kind"`
	ResourceID  uuid.UUID                          `gorm:"type:uuid;not null" json:"resource_id"`
	ReceiptID   *uuid.UUID                         `gorm:"type:uuid" json:"receipt_id"`
	ActorUserID uuid.UUID                          `gorm:"type:uuid;not null" json:"actor_user_id"`
	RequestID   string                             `gorm:"size:128;not null" json:"request_id"`
	Before      datatypes.JSONType[jsontext.Value] `gorm:"type:jsonb;not null" json:"before"`
	After       datatypes.JSONType[jsontext.Value] `gorm:"type:jsonb;not null" json:"after"`
}

func (AssetAction) TableName() string { return "ast_asset_action" }

type PartMovement struct {
	AssetRecord
	PartItemID            uuid.UUID  `gorm:"type:uuid;not null" json:"part_item_id"`
	ActionID              uuid.UUID  `gorm:"type:uuid;not null" json:"action_id"`
	EventType             string     `gorm:"size:32;not null" json:"event_type"`
	FromDeviceID          *uuid.UUID `gorm:"type:uuid" json:"from_device_id"`
	FromCustodyLocationID *uuid.UUID `gorm:"type:uuid" json:"from_custody_location_id"`
	ToDeviceID            *uuid.UUID `gorm:"type:uuid" json:"to_device_id"`
	ToCustodyLocationID   *uuid.UUID `gorm:"type:uuid" json:"to_custody_location_id"`
	SlotKey               *string    `gorm:"size:64" json:"slot_key"`
	EffectiveAt           *time.Time `gorm:"" json:"effective_at"`
	RecordedAt            time.Time  `gorm:"not null" json:"recorded_at"`
}

func (PartMovement) TableName() string { return "part_movement_event" }

type PartIdentityEvent struct {
	AssetRecord
	PartItemID      uuid.UUID `gorm:"type:uuid;not null" json:"part_item_id"`
	ActionID        uuid.UUID `gorm:"type:uuid;not null" json:"action_id"`
	OldSerialNumber *string   `gorm:"size:128" json:"old_serial_number"`
	NewSerialNumber string    `gorm:"size:128;not null" json:"new_serial_number"`
	Reason          string    `gorm:"size:1024;not null" json:"reason"`
	ActorUserID     uuid.UUID `gorm:"type:uuid;not null" json:"actor_user_id"`
	RecordedAt      time.Time `gorm:"not null" json:"recorded_at"`
}

func (PartIdentityEvent) TableName() string { return "part_identity_event" }

type AssetAttachment struct {
	AssetRecord
	ReceiptItemID    uuid.UUID  `gorm:"type:uuid;not null" json:"receipt_item_id"`
	OriginalFilename string     `gorm:"size:255;not null" json:"original_filename"`
	DetectedMIME     string     `gorm:"size:64;not null" json:"detected_mime"`
	SizeBytes        int64      `gorm:"not null" json:"size_bytes"`
	SHA256           string     `gorm:"size:64;not null" json:"sha256"`
	Content          []byte     `gorm:"type:bytea;not null" json:"-"`
	UploadedBy       uuid.UUID  `gorm:"type:uuid;not null" json:"uploaded_by"`
	BaselineID       *uuid.UUID `gorm:"type:uuid" json:"baseline_id"`
}

func (AssetAttachment) TableName() string { return "core_attachment" }

type AssetCommandReceipt struct {
	AssetRecord
	ActorUserID uuid.UUID                          `gorm:"type:uuid;not null" json:"actor_user_id"`
	Operation   string                             `gorm:"size:128;not null" json:"operation"`
	TargetScope string                             `gorm:"size:128;not null" json:"target_scope"`
	Key         string                             `gorm:"size:128;not null" json:"key"`
	Digest      string                             `gorm:"size:64;not null" json:"digest"`
	Result      datatypes.JSONType[jsontext.Value] `gorm:"type:jsonb;not null" json:"result"`
}

func (AssetCommandReceipt) TableName() string { return "ast_command_receipt" }

// AssetFilter contains only named, bound comparisons; repositories validate column names.
type AssetFilter struct {
	Field string
	Value any
}
type AssetQuery struct {
	AsOf                   *time.Time
	CreatedFrom, CreatedTo *time.Time
	Filters                []AssetFilter
	Search                 string
	Page, PageSize         int
	Lock                   bool
}
type AssetRows[T any] struct {
	Items    []T   `json:"items"`
	Total    int64 `json:"total"`
	Page     int   `json:"page"`
	PageSize int   `json:"page_size"`
}
type AssetRepository[T any] interface {
	Get(context.Context, uuid.UUID, bool) (*T, error)
	List(context.Context, AssetQuery) (AssetRows[T], error)
	Create(context.Context, *T) error
	Save(context.Context, *T) error
	Delete(context.Context, uuid.UUID) error
}
type SupplierDeviceModel struct {
	AssetRecord
	SupplierID    uuid.UUID `json:"supplier_id" gorm:"type:uuid"`
	DeviceModelID uuid.UUID `json:"device_model_id" gorm:"type:uuid"`
	Status        int       `json:"status"`
	Note          string    `json:"note"`
}

type SupplyModelView struct {
	SupplierDeviceModel
	SupplierName      string `json:"supplier_name"`
	SupplierType      int    `json:"supplier_type"`
	SupplierStatus    int    `json:"supplier_status"`
	DeviceModelName   string `json:"device_model_name"`
	DeviceModelNumber string `json:"device_model_number"`
	DeviceModelStatus int    `json:"device_model_status"`
}

type SupplyModelRepository interface {
	AssetRepository[SupplierDeviceModel]
	ListViews(context.Context, AssetQuery, uuid.UUID, bool) (AssetRows[SupplyModelView], error)
}

type QuickItem struct {
	AssetRecord
	OrderID        uuid.UUID  `json:"order_id"`
	LineID         uuid.UUID  `json:"line_id"`
	ManufacturerID uuid.UUID  `json:"manufacturer_id"`
	SerialNumber   string     `json:"serial_number"`
	NormalizedSN   string     `json:"-"`
	LocationID     uuid.UUID  `json:"location_id"`
	OperatorID     uuid.UUID  `json:"operator_id"`
	PhotoCount     int        `json:"photo_count"`
	ReceiptID      *uuid.UUID `json:"receipt_id"`
	ReviewItemID   *uuid.UUID `json:"review_item_id,omitempty"`
}
type QuickPhoto struct {
	AssetRecord
	ItemID     uuid.UUID
	Filename   string
	MIME       string
	SHA256     string
	OperatorID uuid.UUID
	Content    []byte `json:"-"`
}
type QuickEvidenceRepository interface {
	Transfer(context.Context, uuid.UUID, uuid.UUID, int) error
	CopyForReview(context.Context, uuid.UUID, uuid.UUID, int) error
	Clear(context.Context, uuid.UUID) error
}

type QuickProgressCounts struct {
	PlannedQuantity   int64 `json:"planned_quantity"`
	RegisteredCount   int64 `json:"registered_count"`
	MissingPhotoCount int64 `json:"missing_photo_count"`
	ReadyCount        int64 `json:"ready_count"`
	ReviewCount       int64 `json:"review_count"`
	AcceptedQuantity  int64 `json:"accepted_quantity"`
}

type QuickLineProgress struct {
	LineID                uuid.UUID `json:"line_id"`
	LineNo                int       `json:"line_no"`
	DeviceModelRevisionID uuid.UUID `json:"device_model_revision_id"`
	QuickProgressCounts
}

type QuickOperator struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

type QuickProgress struct {
	State        string              `json:"state"`
	OrderVersion int64               `json:"order_version"`
	Totals       QuickProgressCounts `json:"totals"`
	Lines        []QuickLineProgress `json:"lines"`
	Operators    []QuickOperator     `json:"operators"`
}

type QuickProgressRepository interface {
	Get(context.Context, uuid.UUID) (QuickProgress, error)
}

type RepairCertificate struct {
	AssetRecord
	Content []byte `gorm:"type:bytea;not null" json:"-"`
}
type RepairCoverage struct {
	Terms     WarrantyTerms `json:"terms"`
	CheckedOn string        `json:"checked_on"`
	Status    string        `json:"status"`
}
type RepairHandlingEvent struct {
	Step      string    `json:"step"`
	At        time.Time `json:"at"`
	Actor     uuid.UUID `json:"actor"`
	Reference string    `json:"reference"`
	Serial    string    `json:"serial,omitempty"`
}
type WarrantyRepair struct {
	Coverage       *RepairCoverage                          `gorm:"serializer:json;type:jsonb" json:"coverage,omitempty"`
	HandlingState  string                                   `json:"handling_state"`
	HandlingEvents datatypes.JSONSlice[RepairHandlingEvent] `gorm:"type:jsonb" json:"handling_events"`
	ReturnedPartID *uuid.UUID                               `json:"returned_part_id,omitempty"`

	PromisedDate *AssetDate `gorm:"type:date" json:"promised_date"`
	FollowerID   *uuid.UUID `json:"follower_id"`
	ContactNote  string     `json:"contact_note"`
	ContactedAt  *time.Time `json:"contacted_at"`
	ReceivedAt   *time.Time `json:"received_at"`
	AssetRecord
	OrderID           uuid.UUID  `json:"order_id"`
	DeviceID          uuid.UUID  `json:"device_id"`
	FailedID          uuid.UUID  `json:"failed_id"`
	InstalledID       uuid.UUID  `json:"installed_id"`
	Supply            string     `json:"supply"`
	Vendor            string     `json:"vendor"`
	Fault             string     `json:"fault"`
	Disposition       string     `json:"disposition"`
	RestockLocationID *uuid.UUID `json:"restock_location_id"`
	ReceivedID        *uuid.UUID `json:"received_id"`
}

type WarrantyRepairRow struct {
	FollowerName string `json:"follower_name"`
	Overdue      bool   `json:"overdue"`
	WarrantyRepair
	OrderNumber    string `json:"order_number"`
	FailedLabel    string `json:"failed_label"`
	InstalledLabel string `json:"installed_label"`
	WaitingDays    int    `json:"waiting_days"`
}

type WarrantyRepairReader interface {
	List(context.Context, *uuid.UUID, AssetQuery) (AssetRows[WarrantyRepairRow], error)
}

type ReceivingRepositories struct {
	Cabling              CablingRepository
	Ports                PortRepository
	RepairSummaries      AssetRepository[RepairReportSummary]
	RepairDetails        AssetRepository[RepairReportDetail]
	StockPolicies        AssetRepository[DiskStockPolicy]
	StockBalances        AssetRepository[DiskStockBalance]
	RepairReader         WarrantyRepairReader
	RepairCertificates   AssetRepository[RepairCertificate]
	Counts               AssetRepository[Stocktake]
	CountScans           AssetRepository[CountScan]
	CountReader          StocktakeReader
	Repairs              AssetRepository[WarrantyRepair]
	QuickEvidence        QuickEvidenceRepository
	QuickItems           AssetRepository[QuickItem]
	QuickPhotos          AssetRepository[QuickPhoto]
	QuickProgress        QuickProgressRepository
	DeviceLedger         DeviceLedgerRepository
	Procurement          ProcurementRepository
	OrderContracts       AssetRepository[OrderContract]
	SupplyModels         SupplyModelRepository
	CatalogModels        AssetRepository[CatalogModel]
	CatalogRevisions     AssetRepository[CatalogRevision]
	ModelComponents      AssetRepository[ModelComponent]
	ModelCompatibilitys  AssetRepository[ModelCompatibility]
	ArrivalOrders        AssetRepository[ArrivalOrder]
	ArrivalLines         AssetRepository[ArrivalLine]
	ArrivalComponents    AssetRepository[ArrivalComponent]
	Receipts             AssetRepository[Receipt]
	ReceiptItems         AssetRepository[ReceiptItem]
	ReceiptComponents    AssetRepository[ReceiptComponent]
	CustodyLocations     AssetRepository[CustodyLocation]
	AssetObjects         AssetRepository[AssetObject]
	AssetDevices         AssetRepository[AssetDevice]
	AssetParts           AssetRepository[AssetPart]
	ReceiptBaselines     AssetRepository[ReceiptBaseline]
	ReceiptBaselineItems AssetRepository[ReceiptBaselineItem]
	PartAllocations      AssetRepository[PartAllocation]
	PartPlacements       AssetRepository[PartPlacement]
	AssetActions         AssetRepository[AssetAction]
	PartMovements        AssetRepository[PartMovement]
	PartIdentityEvents   AssetRepository[PartIdentityEvent]
	AssetAttachments     ReceivingAttachmentRepository
	AssetCommandReceipts AssetRepository[AssetCommandReceipt]
	ComponentModels      AssetRepository[CatalogModel]
	ComponentRevisions   AssetRepository[CatalogRevision]
	Companies            AssetRepository[Company]
	Warehouses           AssetRepository[Warehouse]
	Shelves              AssetRepository[Shelf]
	Bins                 AssetRepository[Bin]
}
type ReceivingUnitOfWork interface {
	Read(context.Context, func(ReceivingRepositories) error) error
	Write(context.Context, string, func(ReceivingRepositories) error) error
}
type ReceiptResult struct {
	ReceiptID           uuid.UUID `json:"receipt_id"`
	State               string    `json:"state"`
	Version             int64     `json:"version"`
	CompletedAt         time.Time `json:"completed_at"`
	ActionID            uuid.UUID `json:"action_id"`
	AcceptedDeviceCount int       `json:"accepted_device_count"`
	RejectedDeviceCount int       `json:"rejected_device_count"`
	CreatedPartCount    int       `json:"created_part_count"`
	PurchaseBatchID     uuid.UUID `json:"purchase_batch_id"`
	OrderVersion        int64     `json:"order_version"`
	ResultItemsURL      string    `json:"result_items_url"`
}
type SupplyModelConflict struct {
	SupplierID    uuid.UUID  `json:"supplier_id"`
	DeviceModelID uuid.UUID  `json:"device_model_id"`
	LineID        *uuid.UUID `json:"line_id,omitempty"`
	LineNo        int        `json:"line_no,omitzero"`
}

type ReceivingError struct {
	SupplyConflicts []SupplyModelConflict `json:"supply_conflicts,omitempty"`
	Reason          string                `json:"reason"`
	Message         string                `json:"-"`
	CurrentVersion  int64                 `json:"current_version,omitempty"`
	Fields          []ReceiptIssue        `json:"fields,omitempty"`
}

func (e *ReceivingError) Error() string { return e.Message }

type ReceiptIssue struct {
	Reason      string     `json:"reason"`
	ItemID      *uuid.UUID `json:"item_id,omitempty"`
	ComponentID *uuid.UUID `json:"component_id,omitempty"`
	Field       string     `json:"field"`
	Message     string     `json:"message"`
}
type ReceiptPreview struct {
	ReceiptID      uuid.UUID      `json:"receipt_id"`
	CheckedVersion int64          `json:"checked_version"`
	CanComplete    bool           `json:"can_complete"`
	Errors         []ReceiptIssue `json:"errors"`
	Warnings       []ReceiptIssue `json:"warnings"`
	Summary        ReceiptResult  `json:"summary"`
}

// ReceivingCall is an authenticated transport request. Input is decoded into a
// per-operation DTO before business rules run; RawBody is never persisted as facts.
type ReceivingCall struct {
	RenewalViewer                    *WorkOrderViewer
	Operation                        string
	ActorID                          uuid.UUID
	ID, ChildID, ItemID, ComponentID uuid.UUID
	Key                              string
	Body                             jsontext.Value
	Query                            map[string]string
	File                             []byte
	Filename                         string
	CanReadCost                      bool
	CanReadReceipt, CanReadDevice    bool
}
type ReceivingFile struct {
	Content []byte
	MIME    string
}
type ReceivingService interface {
	Execute(context.Context, ReceivingCall) (any, error)
}

type ReceivingAttachmentRepository interface {
	AssetRepository[AssetAttachment]
	Content(context.Context, uuid.UUID) ([]byte, error)
}
