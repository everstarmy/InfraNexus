package domain

import (
	"context"
	"crypto/tls"
	"net/netip"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

type SatelliteRequest struct {
	NodeID, Nonce uuid.UUID
	IssuedAt      int64
	CA            [32]byte
	CSR, Proof    []byte
}

type Enrollment struct {
	LeaseHours                                          int
	ID, NodeID                                          uuid.UUID
	Generation                                          int64
	RequestDigest, CAFingerprint, KeyFingerprint, State string
	CSR, Certificate                                    []byte `json:"-"`
	RequestedAt, ExpiresAt                              time.Time
	Networks                                            datatypes.JSONType[[]string]
}

type SatelliteApproval struct {
	LeaseHours               int
	ActorID, RequestID       uuid.UUID
	Name, Group, PairingCode string
	Networks                 []string
}

type SatelliteIdentity struct {
	LeaseHours int
	NotAfter   time.Time
	NodeID     uuid.UUID
	Generation int64
	Networks   []netip.Prefix
}

func (i SatelliteIdentity) Allows(ip netip.Addr) bool {
	if !ip.IsGlobalUnicast() || ip.Zone() != "" {
		return false
	}
	for _, network := range i.Networks {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

type SatelliteRepository interface {
	Nodes(context.Context) ([]SatelliteNode, error)
	Reject(context.Context, uuid.UUID, uuid.UUID, time.Time) error
	Heartbeat(context.Context, SatelliteIdentity, Heartbeat, time.Time) error
	Renew(context.Context, Enrollment, []byte, time.Time) error
	Submit(context.Context, Enrollment) (Enrollment, error)
	Request(context.Context, uuid.UUID) (Enrollment, error)
	Approve(context.Context, Enrollment, SatelliteApproval, time.Time) error
	Revoke(context.Context, uuid.UUID, uuid.UUID, int64, time.Time) error
	Active(context.Context, uuid.UUID) (Enrollment, error)
}

type SatelliteTrust interface {
	Nodes(context.Context) ([]SatelliteNode, error)
	Reject(context.Context, uuid.UUID, uuid.UUID) error
	Claim(context.Context, CertificateClaim) (CertificateReply, error)
	Renew(context.Context, SatelliteIdentity, []byte) ([]byte, error)
	Heartbeat(context.Context, SatelliteIdentity, Heartbeat) error
	Submit(context.Context, SatelliteRequest) (uuid.UUID, error)
	Approve(context.Context, SatelliteApproval) ([]byte, error)
	Revoke(context.Context, uuid.UUID, uuid.UUID, int64) error
	Authenticate(context.Context, tls.ConnectionState) (SatelliteIdentity, error)
}

type SatelliteNode struct {
	ApprovedAt      time.Time                           `json:"-"`
	Devices         int64                               `json:"devices"`
	ActiveTasks     int64                               `json:"active_tasks"`
	BacklogSince    *time.Time                          `json:"backlog_since"`
	QueueDelta      *int64                              `json:"queue_delta"`
	ClockOffsetMS   *int64                              `gorm:"column:clock_offset_ms" json:"clock_offset_ms"`
	LeaseHours      int                                 `json:"lease_hours"`
	LeaseUntil      *time.Time                          `json:"lease_until"`
	FreeBytes       int64                               `json:"free_bytes"`
	GapCount        int64                               `json:"gap_count"`
	RecentGaps      datatypes.JSONType[[]CollectionGap] `json:"recent_gaps" gorm:"type:jsonb"`
	Certificate     []byte                              `json:"-"`
	RequestID       uuid.UUID                           `json:"request_id"`
	NodeID          uuid.UUID                           `json:"node_id"`
	Name            string                              `json:"name"`
	GroupName       string                              `json:"group_name"`
	State           string                              `json:"state"`
	Generation      int64                               `json:"generation"`
	KeyFingerprint  string                              `json:"key_fingerprint"`
	RequestedAt     time.Time                           `json:"requested_at"`
	ExpiresAt       time.Time                           `json:"expires_at"`
	LastHeartbeatAt *time.Time                          `json:"last_heartbeat_at"`
	Online          bool                                `json:"online"`
	NodeVersion     string                              `json:"node_version"`
	QueueDepth      int64                               `json:"queue_depth"`
	Networks        datatypes.JSONType[[]string]        `json:"networks"`
}

type CollectionGap struct {
	ID         uuid.UUID  `json:"id"`
	TaskID     uuid.UUID  `json:"task_id"`
	Capability Capability `json:"capability"`
	Reason     string     `json:"reason"`
	ObservedAt time.Time  `json:"observed_at"`
}
type Heartbeat struct {
	Runtime    *NodeRuntime `json:",omitempty"`
	FreeBytes  int64
	LeaseUntil *time.Time
	Gaps       []CollectionGap
	BootID     uuid.UUID
	Sequence   int64
	Time       time.Time
	Version    string
	QueueDepth int64
}
type CertificateClaim struct {
	RequestID uuid.UUID
	Time      int64
	Signature []byte
}
type CertificateReply struct {
	State       string
	Certificate []byte
}

type SatelliteAssignment struct {
	DeviceID, EndpointID            uuid.UUID
	Capability                      Capability
	Category                        string
	CredentialID                    uuid.UUID
	CredentialVersion               int64
	Fingerprint                     string
	IntervalSeconds, TimeoutSeconds int
	ValidUntil                      time.Time
	CommandID                       uuid.UUID
	QueuedAt                        time.Time
}
type SatelliteCommand struct {
	DeviceID, TaskID uuid.UUID
	Fingerprint      string
	Capability       Capability
	Manual           bool
}
type SatelliteJob struct {
	Networks   []string
	Target     PollTarget
	Paths      []FOSPath
	Sealed     []string
	SessionKey string
	Deadline   time.Time
}
type SatelliteLease struct {
	Token                string
	IssuedAt, ValidUntil time.Time
	Job                  SatelliteJob
}
type SatelliteUpload struct {
	DurationMS *int64         `json:",omitempty"`
	Passive    *PassivePacket `json:",omitempty"`
	Lease      string         `json:",omitempty"`
	StartedAt  *time.Time     `json:",omitempty"`
	TaskID     uuid.UUID
	Result     PollResult
}
type RemotePollService interface {
	Lease(context.Context, SatelliteIdentity, SatelliteCommand) (SatelliteLease, error)
	Assignments(context.Context, SatelliteIdentity) ([]SatelliteAssignment, error)
	Begin(context.Context, SatelliteIdentity, SatelliteCommand) (SatelliteJob, error)
	Upload(context.Context, SatelliteIdentity, SatelliteUpload) error
}
