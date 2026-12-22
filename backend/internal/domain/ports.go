package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// PortHost is either the chassis or an installed port-bearing FRU.
type PortHost struct {
	ModelID      uuid.UUID
	RevisionID   uuid.UUID
	PartItemID   *uuid.UUID
	AllocationID *uuid.UUID
	SlotKey      string
	Name         string
	Kind         string
	Panel        string
	Version      int64
}

type PortOption struct {
	ModelID    uuid.UUID `json:"model_id"`
	ID         uuid.UUID `json:"id"`
	RevisionNo int       `json:"revision_no"`
	Name       string    `json:"name"`
	Version    int64     `json:"version"`
	Count      int       `json:"count"`
}

type DevicePort struct {
	ID               uuid.UUID         `json:"id"`
	DeviceID         uuid.UUID         `json:"device_id"`
	PartItemID       *uuid.UUID        `json:"part_item_id,omitempty"`
	AllocationID     *uuid.UUID        `json:"allocation_id,omitempty"`
	SlotKey          *string           `json:"slot_key,omitempty"`
	DeviceRevisionID *uuid.UUID        `json:"device_revision_id,omitempty"`
	PartRevisionID   *uuid.UUID        `json:"part_revision_id,omitempty"`
	PortName         string            `json:"port_name"`
	Protocol         string            `json:"protocol"`
	ConnectorType    string            `json:"connector_type"`
	SpeedBps         int64             `json:"speed_bps"`
	Version          int64             `json:"version"`
	ValidFrom        time.Time         `json:"valid_from"`
	ValidUntil       *time.Time        `json:"valid_until,omitempty"`
	CreatedBy        uuid.UUID         `json:"created_by"`
	Terminations     []PortTermination `gorm:"-" json:"terminations"`
}

func (DevicePort) TableName() string { return "cab_device_port" }

type PortTermination struct {
	ID           uuid.UUID `json:"id"`
	DevicePortID uuid.UUID `json:"device_port_id"`
	Channel      int       `json:"channel"`
	Number       string    `json:"number"`
	PortIndex    *int      `json:"port_index,omitempty"`
}

func (PortTermination) TableName() string { return "cab_termination" }

type PortRepository interface {
	History(context.Context, AssetQuery) (AssetRows[PortHistoryRow], error)
	Installations(context.Context, uuid.UUID) ([]PortInstallation, error)
	BindModules(context.Context, []PortModule) error
	EndInstallations(context.Context, uuid.UUID, []uuid.UUID, time.Time) error
	Ledger(context.Context, AssetQuery, uuid.UUID) (AssetRows[PortLedgerRow], error)
	LockRecords(context.Context, []uuid.UUID) ([]PortLedgerRow, error)
	AppendRecords(context.Context, []PortRecord) error
	Hosts(context.Context, uuid.UUID) ([]PortHost, error)
	Options(context.Context, []uuid.UUID, bool) ([]PortOption, error)
	Active(context.Context, uuid.UUID) ([]DevicePort, error)
	Create(context.Context, []DevicePort) error
}

// PortFacts describes an observation, never a live reservation or a wiring command.
type PortFacts struct {
	WWPN         string     `json:"wwpn"`
	MAC          string     `json:"mac"`
	ModuleSN     string     `json:"module_sn"`
	LinkState    string     `json:"link_state"`
	LicenseState string     `json:"license_state"`
	Occupancy    string     `json:"occupancy"`
	Reservation  string     `json:"reservation"`
	Source       string     `json:"source"`
	ObservedAt   *time.Time `json:"observed_at"`
}

type PortRecord struct {
	ID            uuid.UUID `json:"id"`
	TerminationID uuid.UUID `json:"termination_id"`
	Version       int64     `json:"version"`
	PortFacts
	RecordedAt time.Time `json:"recorded_at"`
	RecordedBy uuid.UUID `json:"recorded_by"`
}

func (PortRecord) TableName() string { return "cab_port_record" }

type PortLedgerRow struct {
	InstalledModuleSN string     `json:"installed_module_sn"`
	ModuleItemID      *uuid.UUID `json:"module_item_id,omitempty"`
	LocationPath      string     `json:"location_path"`
	PortID            uuid.UUID  `json:"port_id"`
	DeviceID          uuid.UUID  `json:"device_id"`
	AssetCode         string     `json:"asset_code"`
	SerialNumber      string     `json:"serial_number"`
	ModelName         string     `json:"model_name"`
	PartItemID        *uuid.UUID `json:"part_item_id,omitempty"`
	SlotKey           string     `json:"slot_key"`
	PortName          string     `json:"port_name"`
	Protocol          string     `json:"protocol"`
	ConnectorType     string     `json:"connector_type"`
	SpeedBps          int64      `json:"speed_bps"`
	TerminationID     uuid.UUID  `json:"termination_id"`
	Channel           int        `json:"channel"`
	Number            string     `json:"number"`
	PortIndex         *int       `json:"port_index,omitempty"`
	Version           int64      `json:"version"`
	PortFacts
	RecordedAt *time.Time `json:"recorded_at,omitempty"`
	RecordedBy *uuid.UUID `json:"recorded_by,omitempty"`
}

type PortInstallation struct {
	ID            uuid.UUID
	PartItemID    uuid.UUID
	StartActionID uuid.UUID
	SlotKey       string
	Kind          string
	PortID        *uuid.UUID
}

type PortModule struct {
	ID           uuid.UUID
	DeviceID     uuid.UUID
	PortID       uuid.UUID
	PartItemID   uuid.UUID
	AllocationID uuid.UUID
	ValidFrom    time.Time
	ValidUntil   *time.Time
}

func (PortModule) TableName() string { return "cab_port_module" }

type PortHistoryRow struct {
	ID            uuid.UUID  `json:"id"`
	Kind          string     `json:"kind"`
	DeviceID      uuid.UUID  `json:"device_id"`
	AssetCode     string     `json:"asset_code"`
	PortID        uuid.UUID  `json:"port_id"`
	PortName      string     `json:"port_name"`
	SlotKey       string     `json:"slot_key"`
	PartItemID    *uuid.UUID `json:"part_item_id,omitempty"`
	AllocationID  *uuid.UUID `json:"allocation_id,omitempty"`
	PartCode      string     `json:"part_code"`
	PartSN        string     `json:"part_sn"`
	ValidFrom     time.Time  `json:"valid_from"`
	ValidUntil    *time.Time `json:"valid_until,omitempty"`
	StartOrderID  *uuid.UUID `json:"start_order_id,omitempty"`
	EndOrderID    *uuid.UUID `json:"end_order_id,omitempty"`
	StartOrder    string     `json:"start_order"`
	EndOrder      string     `json:"end_order"`
	Number        string     `json:"number"`
	WWPN          string     `json:"wwpn"`
	MAC           string     `json:"mac"`
	ModuleSN      string     `json:"module_sn"`
	Source        string     `json:"source"`
	ObservedAt    *time.Time `json:"observed_at,omitempty"`
	RecordVersion int64      `json:"record_version"`
}
