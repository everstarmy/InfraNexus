package domain

import (
	"context"
	"github.com/google/uuid"
	"gorm.io/datatypes"
	"time"
)

type SatelliteRelease struct {
	ID        uuid.UUID `json:"id"`
	Version   string    `json:"version"`
	Platform  string    `json:"platform"`
	Digest    string    `json:"digest"`
	Signature []byte    `json:"signature"`
	Actor     uuid.UUID `json:"actor"`
}
type OpsTarget struct {
	NodeID     uuid.UUID `json:"node_id"`
	Generation int64     `json:"generation"`
}
type OpsInput struct {
	Action  string           `json:"action"`
	Targets []OpsTarget      `json:"targets"`
	Batch   uuid.UUID        `json:"batch"`
	Release SatelliteRelease `json:"release"`
	Canary  int              `json:"canary"`
	Offset  int              `json:"offset"`
	Data    []byte           `json:"data"`
	Final   bool             `json:"final"`
}
type NodeReport struct {
	Platform    string   `json:"platform"`
	Version     string   `json:"version"`
	Mode        string   `json:"mode"`
	Level       string   `json:"level"`
	Assignments int      `json:"assignments"`
	Events      []string `json:"events"`
}
type NodeOperation struct {
	ID         uuid.UUID `json:"id"`
	Batch      uuid.UUID `json:"batch"`
	OpsTarget  `gorm:"embedded"`
	Action     string                         `json:"action"`
	State      string                         `json:"state"`
	Actor      uuid.UUID                      `json:"actor"`
	CreatedAt  time.Time                      `json:"created_at"`
	ExpiresAt  time.Time                      `json:"expires_at"`
	FinishedAt *time.Time                     `json:"finished_at"`
	ReleaseID  *uuid.UUID                     `json:"release_id"`
	Report     datatypes.JSONType[NodeReport] `json:"report" gorm:"type:jsonb"`
}
type OpsPage struct {
	Releases []SatelliteRelease `json:"releases"`
	Jobs     []NodeOperation    `json:"jobs"`
}
type OpsRequest struct {
	ID     uuid.UUID
	Result string
	Report NodeReport
	Offset int
}
type OpsReply struct {
	Job     NodeOperation
	Release SatelliteRelease
	Data    []byte
	Last    bool
}
type OpsRepository interface {
	List(context.Context, int) (OpsPage, error)
	Publish(context.Context, SatelliteRelease, []byte) error
	Schedule(context.Context, uuid.UUID, OpsInput) error
	Exchange(context.Context, SatelliteIdentity, OpsRequest) (OpsReply, error)
}
type OpsService interface {
	List(context.Context, int) (OpsPage, error)
	Act(context.Context, uuid.UUID, OpsInput) error
	Exchange(context.Context, SatelliteIdentity, OpsRequest) (OpsReply, error)
}
