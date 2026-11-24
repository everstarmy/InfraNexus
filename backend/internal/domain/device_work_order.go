package domain

import "github.com/google/uuid"

type WorkOrderOptions struct {
	Warranty    *WarrantyTerms `json:"warranty,omitempty"`
	Destination *AssetLocation `json:"destination,omitempty"`
}

type WorkPartChange struct {
	PartID    uuid.UUID `json:"part_id"`
	Operation string    `json:"operation"`
	SlotKey   *string   `json:"slot_key,omitempty"`
	Label     string    `json:"label,omitempty"`
}

type WorkPartClaim struct {
	PartID  uuid.UUID `gorm:"primaryKey"`
	OrderID uuid.UUID
}

func (WorkPartClaim) TableName() string { return "ast_ticket_part_claim" }

type WorkPartOption struct {
	ID           uuid.UUID `json:"id"`
	InternalCode string    `json:"internal_code"`
	SerialNumber *string   `json:"serial_number"`
	Name         string    `json:"name"`
	SlotKey      *string   `json:"slot_key,omitempty"`
}
