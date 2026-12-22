package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

// A published version is immutable. A binding is an explicit passive source,
// independent of the state of active polling.
type SourceBinding struct {
	IP     string     `json:"ip"`
	Engine string     `json:"engine,omitempty"`
	Device uuid.UUID  `json:"device"`
	From   *time.Time `json:"from,omitempty"`
	Until  *time.Time `json:"until,omitempty"`
}
type MIBEntry struct {
	Name   string            `json:"name"`
	OID    string            `json:"oid"`
	Enum   map[string]string `json:"enum,omitempty"`
	Bits   map[string]string `json:"bits,omitempty"`
	Unit   string            `json:"unit,omitempty"`
	Public bool              `json:"public,omitempty"`
}
type MIBModule struct {
	Name    string     `json:"name"`
	Imports []string   `json:"imports,omitempty"`
	Entries []MIBEntry `json:"entries"`
}
type PassiveCondition struct {
	Op       string             `json:"op"`
	OID      string             `json:"oid,omitempty"`
	Value    string             `json:"value,omitempty"`
	Children []PassiveCondition `json:"children,omitempty"`
}
type PassiveOutput struct {
	Rule             string `json:"rule,omitempty"`
	Required         int    `json:"required,omitempty"`
	TransientSeconds int    `json:"transient_seconds,omitempty"`
	Key              string `json:"key"`
	Level            string `json:"level"`
	Text             string `json:"text"`
	Resource         string `json:"resource,omitempty"`
	Recovery         bool   `json:"recovery,omitempty"`
}
type PassiveRule struct {
	Exact    string           `json:"exact,omitempty"`
	ID       string           `json:"id"`
	Prefix   string           `json:"prefix"`
	Device   uuid.UUID        `json:"device,omitempty"`
	Priority int              `json:"priority"`
	When     PassiveCondition `json:"when"`
	Continue bool             `json:"continue,omitempty"`
	Ignore   bool             `json:"ignore,omitempty"`
	Outputs  []PassiveOutput  `json:"outputs"`
}
type PassivePolicy struct {
	Transports []string        `json:"transports,omitempty"`
	TLSPort    int             `json:"tls_port,omitempty"`
	Protocol   string          `json:"protocol"`
	Node       uuid.UUID       `json:"node"`
	Space      string          `json:"space"`
	Enabled    bool            `json:"enabled"`
	Port       int             `json:"port"`
	Networks   []string        `json:"networks"`
	Credential uuid.UUID       `json:"credential"`
	Sources    []SourceBinding `json:"sources"`
	Modules    []MIBModule     `json:"modules"`
	Rules      []PassiveRule   `json:"rules"`
}
type PassiveRevision struct {
	ID        uuid.UUID                         `json:"id"`
	Version   int64                             `json:"version"`
	Protocol  string                            `json:"protocol"`
	Node      uuid.UUID                         `json:"node"`
	Actor     uuid.UUID                         `json:"actor"`
	CreatedAt time.Time                         `json:"created_at"`
	Policy    datatypes.JSONType[PassivePolicy] `gorm:"type:jsonb" json:"policy"`
}
type PassiveVariable struct {
	OID     string `json:"oid"`
	Type    string `json:"type"`
	Value   string `json:"value"`
	Hex     string `json:"hex,omitempty"`
	Label   string `json:"label,omitempty"`
	Display string `json:"display,omitempty"`
}
type PassiveSample struct {
	Version    string            `json:"version"`
	Kind       string            `json:"kind"`
	OID        string            `json:"oid"`
	Enterprise string            `json:"enterprise,omitempty"`
	Engine     string            `json:"engine,omitempty"`
	Request    uint32            `json:"request,omitempty"`
	Uptime     uint32            `json:"uptime,omitempty"`
	Variables  []PassiveVariable `json:"variables"`
}
type PassiveAnalysis struct {
	Status    string            `json:"status"`
	Steps     []string          `json:"steps"`
	Events    []PassiveOutput   `json:"events"`
	Variables []PassiveVariable `json:"variables"`
}
type PassiveRecord struct {
	Duplicates int64                               `gorm:"->" json:"duplicates"`
	Version    int64                               `gorm:"->" json:"version"`
	ID         uuid.UUID                           `json:"id"`
	Node       uuid.UUID                           `json:"node"`
	Protocol   string                              `json:"protocol"`
	Revision   uuid.UUID                           `json:"revision"`
	Space      string                              `json:"space"`
	Source     string                              `json:"source"`
	Received   time.Time                           `json:"received"`
	Device     *uuid.UUID                          `json:"device"`
	Status     string                              `json:"status"`
	Sample     datatypes.JSONType[PassiveSample]   `gorm:"type:jsonb" json:"sample"`
	Analysis   datatypes.JSONType[PassiveAnalysis] `gorm:"type:jsonb" json:"analysis"`
}
type PassiveGrant struct {
	Revision                     PassiveRevision
	Kind, Username, Value, Token string
	CredentialVersion            int64
	Issued, Until                time.Time
	Generation                   int64
}
type PassivePacket struct {
	Source   string
	Received time.Time
	Sample   PassiveSample
}
type PassiveQuery struct {
	BeforeID                      uuid.UUID
	Search                        string
	Protocol, Status, Source, OID string
	ID, Node                      uuid.UUID
	Before                        time.Time
}
type PassiveEdit struct {
	Policy   PassivePolicy `json:"policy"`
	Version  int64         `json:"version"`
	SampleID uuid.UUID     `json:"sample_id"`
}
type PassiveCatalog struct {
	Center    uuid.UUID         `json:"center"`
	Enabled   bool              `json:"enabled"`
	Builtins  []MIBModule       `json:"builtins"`
	Revisions []PassiveRevision `json:"revisions"`
}
type PassiveRepository interface {
	Cleanup(context.Context) error
	Center(context.Context) (uuid.UUID, error)
	Revisions(context.Context, string, uuid.UUID, int64) ([]PassiveRevision, error)
	Credential(context.Context, uuid.UUID) (string, int64, error)
	Publish(context.Context, PassiveRevision) error
	Store(context.Context, PassiveRecord, string, int64, int64) error
	List(context.Context, PassiveQuery) ([]PassiveRecord, error)
}
type PassiveService interface {
	Catalog(context.Context, string, uuid.UUID, int64) (PassiveCatalog, error)
	Publish(context.Context, uuid.UUID, PassiveEdit) error
	Trial(context.Context, PassiveEdit) (PassiveAnalysis, error)
	Records(context.Context, PassiveQuery) ([]PassiveRecord, error)
	Grants(context.Context, SatelliteIdentity) ([]PassiveGrant, error)
	UploadPassive(context.Context, SatelliteIdentity, SatelliteUpload) error
	Run(context.Context)
}
