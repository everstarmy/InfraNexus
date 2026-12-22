package domain

import (
	"context"
	"github.com/google/uuid"
	"time"
)

type CablingFilter struct {
	AssetQuery
	FrameID   uuid.UUID
	CableID   uuid.UUID
	Side      string
	Connector string
	Available bool
}

type CabLocation struct {
	ID     uuid.UUID  `json:"id"`
	Label  string     `json:"label"`
	RoomID *uuid.UUID `json:"room_id,omitempty"`
}
type CabFrameInput struct {
	Code         string     `json:"code"`
	Name         string     `json:"name"`
	Kind         string     `json:"kind"`
	RoomID       uuid.UUID  `json:"room_id"`
	RackID       *uuid.UUID `json:"rack_id,omitempty"`
	Trays        int        `json:"trays"`
	PortsPerTray int        `json:"ports_per_tray"`
	Connector    string     `json:"connector"`
}
type CabFrame struct {
	ID uuid.UUID `json:"id"`
	CabFrameInput
	Lanes     int       `json:"lanes"`
	Location  string    `json:"location" gorm:"->"`
	Mapped    int       `json:"mapped" gorm:"->"`
	Occupied  int       `json:"occupied" gorm:"->"`
	CreatedBy uuid.UUID `json:"-"`
}
type CabFace struct {
	ID           uuid.UUID  `json:"id"`
	PortID       *uuid.UUID `json:"port_id,omitempty"`
	FrameID      *uuid.UUID `json:"frame_id,omitempty"`
	DeviceID     *uuid.UUID `json:"device_id,omitempty"`
	DevicePortID *uuid.UUID `json:"device_port_id,omitempty"`
	TrayNo       int        `json:"tray_no"`
	PortNo       int        `json:"port_no"`
	Version      int64      `json:"version"`
	Label        string     `json:"label"`
	Side         string     `json:"side"`
	Connector    string     `json:"connector"`
	Lanes        int        `json:"lanes"`
	Polarity     string     `json:"polarity"`
	Evidence     string     `json:"evidence"`
	EndLabel     string     `json:"end_label"`
	ConnectionID *uuid.UUID `json:"connection_id,omitempty"`
}
type CabCableInput struct {
	Code       string  `json:"code"`
	Kind       string  `json:"kind"`
	Media      string  `json:"media"`
	LengthM    float64 `json:"length_m"`
	CoreCount  int     `json:"core_count"`
	ConnectorA string  `json:"connector_a"`
	ConnectorB string  `json:"connector_b"`
	Polarity   string  `json:"polarity"`
}
type CabCable struct {
	Version  int64     `json:"version" gorm:"->"`
	Evidence string    `json:"evidence" gorm:"->"`
	ID       uuid.UUID `json:"id"`
	CabCableInput
	WidthA    int       `json:"width_a"`
	WidthB    int       `json:"width_b"`
	Occupied  int       `json:"occupied" gorm:"->"`
	CreatedBy uuid.UUID `json:"-"`
}
type CabEnd struct {
	Reserved       int        `json:"reserved"`
	InUse          int        `json:"in_use"`
	PendingRelease int        `json:"pending_release"`
	ID             uuid.UUID  `json:"id"`
	CableID        uuid.UUID  `json:"cable_id"`
	Label          string     `json:"label"`
	Kind           string     `json:"kind"`
	Side           string     `json:"side"`
	Media          string     `json:"media"`
	Connector      string     `json:"connector"`
	PlugNo         int        `json:"plug_no"`
	FirstLane      int        `json:"first_lane"`
	Lanes          int        `json:"lanes"`
	Version        int64      `json:"version"`
	ConnectionID   *uuid.UUID `json:"connection_id,omitempty"`
	FaceLabel      string     `json:"face_label"`
	TerminationID  *uuid.UUID `json:"termination_id,omitempty"`
}
type CabCore struct {
	ID       uuid.UUID `json:"id"`
	CableID  uuid.UUID `json:"cable_id"`
	Code     string    `json:"code"`
	CoreNo   int       `json:"core_no"`
	AChannel int       `json:"a_channel"`
	BChannel *int      `json:"b_channel,omitempty"`
	PairNo   *int      `json:"pair_no,omitempty"`
}
type CabConnection struct {
	ConnectOrderID    *uuid.UUID `json:"connect_order_id,omitempty"`
	DisconnectOrderID *uuid.UUID `json:"disconnect_order_id,omitempty"`
	ID                uuid.UUID  `json:"id"`
	EndID             uuid.UUID  `json:"end_id"`
	TerminationID     uuid.UUID  `json:"termination_id"`
	EndLabel          string     `json:"end_label"`
	FaceLabel         string     `json:"face_label"`
	Evidence          string     `json:"evidence"`
	ConnectedAt       time.Time  `json:"connected_at"`
	DisconnectedAt    *time.Time `json:"disconnected_at,omitempty"`
	RemovalNote       string     `json:"removal_note"`
	ConnectedBy       uuid.UUID  `json:"connected_by"`
	DisconnectedBy    *uuid.UUID `json:"disconnected_by,omitempty"`
	DevicePortID      *uuid.UUID `json:"device_port_id,omitempty"`
}
type CablingRepository interface {
	CodeExists(context.Context, string, bool) (bool, error)
	LabelIDs(context.Context, string, bool) ([]uuid.UUID, error)
	PathInfo(context.Context, []uuid.UUID) ([]CabPathInfo, error)
	DeviceWiring(context.Context, []uuid.UUID) ([]CabWiring, error)
	Snapshots(context.Context, uuid.UUID) (map[uuid.UUID][]CabTrace, error)
	WorkFace(context.Context, uuid.UUID) (CabFace, error)
	LockWork(context.Context) error
	Claims(context.Context, []uuid.UUID) ([]CabClaim, error)
	ReserveWork(context.Context, uuid.UUID, []CabClaim, uuid.UUID) error
	FinishWork(context.Context, uuid.UUID, string, []CabTrace) error
	MappingHeld(context.Context, uuid.UUID, bool) (bool, error)
	TraceTime(context.Context) (time.Time, error)
	TraceNode(context.Context, string, uuid.UUID, int, time.Time) (CabNode, error)
	CableMapping(context.Context, uuid.UUID, int64, string, string) (bool, error)
	Wired(context.Context, uuid.UUID, []uuid.UUID) (bool, error)
	Locations(context.Context, CablingFilter) (AssetRows[CabLocation], error)
	Frames(context.Context, CablingFilter) (AssetRows[CabFrame], error)
	Faces(context.Context, CablingFilter) (AssetRows[CabFace], error)
	Cables(context.Context, CablingFilter) (AssetRows[CabCable], error)
	Ends(context.Context, CablingFilter) (AssetRows[CabEnd], error)
	Cores(context.Context, CablingFilter) (AssetRows[CabCore], error)
	Connections(context.Context, CablingFilter) (AssetRows[CabConnection], error)
	ValidLocation(context.Context, uuid.UUID, *uuid.UUID) (bool, error)
	AddFrame(context.Context, *CabFrame) error
	AddCable(context.Context, *CabCable) error
	Mapping(context.Context, uuid.UUID, int64, string, string, uuid.UUID) (bool, error)
	End(context.Context, uuid.UUID) (CabEnd, error)
	Face(context.Context, uuid.UUID) (CabFace, error)
	Connect(context.Context, uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID, string, *uuid.UUID) error
	Disconnect(context.Context, uuid.UUID, uuid.UUID, uuid.UUID, string, *uuid.UUID) (bool, error)
}

type CabNode struct {
	ID, PlugID, ConnectionID, PeerID, MappingID uuid.UUID
	Label, Kind, Polarity                       string
	Width, PeerLane, Core                       int
}
type CabHop struct {
	ID        uuid.UUID `json:"id"`
	Label     string    `json:"label"`
	Kind      string    `json:"kind"`
	Lane      int       `json:"lane"`
	Via       string    `json:"via"`
	Reference string    `json:"reference"`
	Core      int       `json:"core"`
}
type CabTrace struct {
	AsOf    time.Time `json:"as_of"`
	Version string    `json:"version"`
	Left    string    `json:"left"`
	Right   string    `json:"right"`
	Width   int       `json:"width"`
	Hops    []CabHop  `json:"hops"`
}

const TaskCabling = "cabling.change"

type CabWork struct {
	Origin          *uuid.UUID `json:"origin,omitempty"`
	Label           string     `json:"label,omitempty"`
	Operation       string     `json:"operation"`
	EndID           uuid.UUID  `json:"end_id"`
	ExpectedVersion int64      `json:"expected_version"`
	Target          *uuid.UUID `json:"target,omitempty"`
	Lane            int        `json:"lane,omitempty"`
	Pair            bool       `json:"pair,omitempty"`
	Versions        []string   `json:"versions,omitempty"`
}
type CabClaim struct {
	GroupSize     int
	TaskID        uuid.UUID
	ResourceID    uuid.UUID
	Lane          int
	Active        bool
	ReleaseTaskID *uuid.UUID
}

type CabPathInfo struct {
	ID                         uuid.UUID
	Media, Connector, Location string
	Blocked                    bool
}
type CabWiring struct {
	DeviceID, EndID uuid.UUID
	Label           string
	Held            bool
}
