package domain

import (
	"time"

	"github.com/google/uuid"
)

type RepairReportGroup struct {
	ID            uuid.UUID `json:"id"`
	CreatedAt     time.Time `json:"created_at"`
	Month         string    `json:"month"`
	ModelID       uuid.UUID `json:"model_id"`
	ModelName     string    `json:"model_name"`
	PartNo        string    `json:"part_no"`
	WarehouseKey  string    `json:"warehouse_key"`
	WarehouseName string    `json:"warehouse_name"`
	Vendor        string    `json:"vendor"`
}

type RepairReportSummary struct {
	RepairReportGroup
	Failures         int64    `json:"failures"`
	Advances         int64    `json:"advances"`
	ReplenishedCount int64    `json:"replenished_count"`
	AverageHours     *float64 `json:"average_hours"`
}

type RepairReportDetail struct {
	RepairReportGroup
	OrderID     uuid.UUID `json:"order_id"`
	OrderNumber string    `json:"order_number"`
	FailedLabel string    `json:"failed_label"`
	Supply      string    `json:"supply"`
	Replenished bool      `json:"replenished"`
	Hours       *float64  `json:"hours"`
}
