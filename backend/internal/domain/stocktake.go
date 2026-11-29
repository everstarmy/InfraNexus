package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

type CountDisk struct {
	ID     uuid.UUID `json:"id"`
	Code   string    `json:"code"`
	Serial string    `json:"serial"`
	Kind   string    `json:"kind"`
}
type CountMatch struct {
	CountDisk
	InScope           bool
	PlacementID       uuid.UUID
	PlacementVersion  int64
	CustodyLocationID *uuid.UUID
}
type CountDebt struct {
	ID            uuid.UUID `json:"id"`
	Vendor        string    `json:"vendor"`
	InstalledCode string    `json:"installed_code"`
}
type CountMovement struct {
	OrderID    *uuid.UUID `json:"order_id,omitempty"`
	ReceiptID  *uuid.UUID `json:"receipt_id,omitempty"`
	ID         uuid.UUID  `json:"id"`
	PartID     uuid.UUID  `json:"part_id"`
	Label      string     `json:"label"`
	EventType  string     `json:"event_type"`
	Incoming   bool       `json:"incoming"`
	RecordedAt time.Time  `json:"recorded_at"`
}
type DiskMisplacement struct {
	PartID      uuid.UUID     `json:"part_id"`
	PlacementID uuid.UUID     `json:"placement_id"`
	Version     int64         `json:"version"`
	SourceID    uuid.UUID     `json:"source_id"`
	SourcePath  string        `json:"source_path"`
	Observed    AssetLocation `json:"observed"`
}
type CountDifference struct {
	Misplacement *DiskMisplacement `json:"misplacement,omitempty"`
	Label        string            `json:"label"`
	Reason       string            `json:"reason"`
}
type CountReview struct {
	Differences []CountDifference `json:"differences"`
	Movements   []CountMovement   `json:"movements"`
	Outstanding []CountDebt       `json:"outstanding"`
}
type StocktakeSummary struct {
	AssetRecord
	Number       string     `json:"number"`
	State        string     `json:"state"`
	WarehouseID  uuid.UUID  `json:"warehouse_id"`
	BinID        *uuid.UUID `json:"bin_id"`
	LocationName string     `json:"location_name"`
	CreatedBy    uuid.UUID  `json:"created_by"`
	ReviewedBy   *uuid.UUID `json:"reviewed_by"`
	FinishedAt   *time.Time `json:"finished_at"`
	ReviewedAt   *time.Time `json:"reviewed_at"`
	OrderID      *uuid.UUID `json:"order_id"`
}

type Stocktake struct {
	StocktakeSummary
	Snapshot    datatypes.JSONType[[]CountDisk] `json:"snapshot"`
	OpeningDebt datatypes.JSONType[[]CountDebt] `json:"opening_debt"`
	Review      datatypes.JSONType[CountReview] `json:"review"`
}
type CountScan struct {
	AssetRecord
	Misplacement *DiskMisplacement `gorm:"serializer:json;type:jsonb" json:"misplacement,omitempty"`
	CountID      uuid.UUID         `json:"count_id"`
	PartID       *uuid.UUID        `json:"part_id"`
	Label        string            `json:"label"`
	Status       string            `json:"status"`
	OperatorID   uuid.UUID         `json:"operator_id"`
}
type StocktakeReader interface {
	Disks(context.Context, *Stocktake) ([]CountDisk, error)
	Debt(context.Context, *Stocktake) ([]CountDebt, error)
	Movements(context.Context, *Stocktake) ([]CountMovement, error)
	Match(context.Context, *Stocktake, string) ([]CountMatch, error)
}
