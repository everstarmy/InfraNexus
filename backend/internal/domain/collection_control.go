package domain

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

type CollectionChoice struct {
	Networks datatypes.JSONType[[]string] `json:"-" gorm:"type:jsonb"`
	ID       uuid.UUID                    `json:"id"`
	Name     string                       `json:"name"`
	Version  int64                        `json:"version"`
	Kind     string                       `json:"kind"`
}
type CollectionAdapter struct {
	ID              uuid.UUID `json:"id"`
	Code            string    `json:"code"`
	Category        string    `json:"category"`
	ValidationLevel string    `json:"validation_level"`
}
type CollectionCatalog struct {
	Nodes       []CollectionChoice  `json:"nodes"`
	Credentials []CollectionChoice  `json:"credentials"`
	Adapters    []CollectionAdapter `json:"adapters"`
}
type CollectionIP struct {
	DeviceID uuid.UUID `json:"device_id"`
	ID       uuid.UUID `json:"id"`
	Address  string    `json:"address"`
	Role     string    `json:"role"`
	Version  int64     `json:"version"`
}
type CollectionDevice struct {
	SatelliteNetworks   datatypes.JSONType[[]string] `json:"-" gorm:"type:jsonb"`
	NodeKind            string                       `json:"-"`
	SatelliteGeneration int64                        `json:"-"`
	CanProbe            bool                         `json:"can_probe,omitempty" gorm:"-"`
	Runnable            []Capability                 `json:"runnable,omitempty" gorm:"-"`
	DeviceID            uuid.UUID                    `json:"device_id"`
	AssetCode           string                       `json:"asset_code"`
	ModelID             uuid.UUID                    `json:"model_id"`
	ModelName           string                       `json:"model_name"`
	Category            string                       `json:"category"`
	PauseOrderID        *uuid.UUID                   `json:"pause_order_id"`
	Lifecycle           string                       `json:"lifecycle"`
	MappingVersion      int64                        `json:"mapping_version"`
	Adapter             string                       `json:"adapter"`
	AdapterID           uuid.UUID                    `json:"adapter_id"`
	ValidationLevel     string                       `json:"validation_level"`
	EndpointID          uuid.UUID                    `json:"endpoint_id"`
	Version             int64                        `json:"version"`
	NodeID              uuid.UUID                    `json:"node_id"`
	CredentialID        uuid.UUID                    `json:"credential_id"`
	CredentialKind      string                       `json:"-"`
	CredentialVersion   int64                        `json:"credential_version"`
	NodeVersion         int64                        `json:"node_version"`
	Node                string                       `json:"node"`
	Credential          string                       `json:"credential"`
	Enabled             bool                         `json:"enabled"`
	Failback            string                       `json:"failback"`
	DelaySeconds        *int                         `json:"delay_seconds"`
	SharedAssets        []string                     `json:"shared_assets" gorm:"-"`
	Targets             int                          `json:"targets"`
	Addresses           []CollectionIP               `json:"addresses" gorm:"-"`
	AddressIDs          []uuid.UUID                  `json:"address_ids" gorm:"-"`
	Block               string                       `json:"block" gorm:"-"`
}
type CollectionEdit struct {
	DeviceID   uuid.UUID   `json:"device_id"`
	Version    int64       `json:"version"`
	AddressIDs []uuid.UUID `json:"address_ids"`
}
type CollectionBatch struct {
	Devices      []CollectionEdit `json:"devices"`
	NodeID       *uuid.UUID       `json:"node_id"`
	CredentialID *uuid.UUID       `json:"credential_id"`
	Enabled      *bool            `json:"enabled"`
	Failback     string           `json:"failback"`
	DelaySeconds *int             `json:"delay_seconds"`
	Preview      string           `json:"preview"`
}
type CollectionPlan struct {
	Items   []CollectionDevice `json:"items"`
	Preview string             `json:"preview"`
	Ready   bool               `json:"ready"`
}
type ModelBinding struct {
	ModelID   uuid.UUID `json:"model_id"`
	AdapterID uuid.UUID `json:"adapter_id"`
	Version   int64     `json:"version"`
}

type CollectionControlRepository interface {
	Transaction(context.Context, func(CollectionControlRepository) error) error
	Catalog(context.Context) (CollectionCatalog, error)
	Devices(context.Context, []uuid.UUID) ([]CollectionDevice, error)
	Save(context.Context, uuid.UUID, CollectionDevice, bool) error
	BindModel(context.Context, uuid.UUID, ModelBinding) error
}
type CollectionControlService interface {
	Catalog(context.Context) (CollectionCatalog, error)
	Devices(context.Context, []uuid.UUID) ([]CollectionDevice, error)
	Configure(context.Context, uuid.UUID, CollectionBatch, bool) (CollectionPlan, error)
	BindModel(context.Context, uuid.UUID, ModelBinding) error
}
