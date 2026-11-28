package service

import (
	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func rackUnitView(id uuid.UUID, height, status int, occupied []domain.RackUnitAllocation) domain.RackUnitView {
	out := domain.RackUnitView{RackID: id}
	byUnit := make(map[int]domain.RackUnitAllocation, len(occupied))
	for _, row := range occupied {
		byUnit[row.Unit] = row
	}
	out.Units = make([]domain.RackUnit, 0, height)
	for u := height; u > 0; u-- {
		unit := domain.RackUnit{Unit: u, State: "free", Available: status == domain.StatusEnabled}
		if row, ok := byUnit[u]; ok {
			subj := row.SubjectID
			unit.State = row.State
			unit.SubjectID = &subj
			unit.Available = false
			unit.AssetCode = row.AssetCode
			unit.DeviceLabel = row.DeviceLabel
			unit.OrderNumber = row.OrderNumber
		}
		out.Units = append(out.Units, unit)
	}
	return out
}
