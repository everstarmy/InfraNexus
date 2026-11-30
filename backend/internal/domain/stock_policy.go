package domain

import "github.com/google/uuid"

type DiskStockPolicy struct {
	AssetRecord
	ModelID    uuid.UUID `json:"model_id"`
	LocationID uuid.UUID `json:"location_id"`
	Minimum    int       `json:"minimum"`
}

type DiskStockBalance struct {
	DiskStockPolicy
	PartNo       string `json:"part_no"`
	ModelName    string `json:"model_name"`
	LocationName string `json:"location_name"`
	Available    int64  `json:"available"`
	Outstanding  int64  `json:"outstanding"`
	Shortage     int64  `json:"shortage"`
	Low          bool   `json:"low"`
}
