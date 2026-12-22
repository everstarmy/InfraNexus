package service

import (
	"context"
	"math"
	"slices"
	"strings"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type cabMapping struct {
	ExpectedVersion int64  `json:"expected_version"`
	Polarity        string `json:"polarity"`
	Evidence        string `json:"evidence"`
}
type cabConnect struct {
	ExpectedVersion int64     `json:"expected_version"`
	TerminationID   uuid.UUID `json:"termination_id"`
	Evidence        string    `json:"evidence"`
}
type cabDisconnect struct {
	ExpectedVersion int64     `json:"expected_version"`
	ConnectionID    uuid.UUID `json:"connection_id"`
	Evidence        string    `json:"evidence"`
}
type cabResult struct {
	ID       uuid.UUID `json:"id"`
	Version  int64     `json:"version"`
	Evidence string    `json:"evidence,omitempty"`
	Polarity string    `json:"polarity,omitempty"`
}

func cabWidth(s string) int {
	switch s {
	case "SC", "LC", "RJ45":
		return 1
	case "LC-DUPLEX":
		return 2
	case "MPO-8":
		return 8
	case "MPO-12":
		return 12
	case "MPO-24":
		return 24
	}
	return 0
}
func cabPolarity(s string) bool   { return s == "straight" || s == "reverse" || s == "unknown" }
func cabNote(s string) bool       { return len(s) <= 512 && portLabelText(s) }
func portLabelText(s string) bool { return strings.TrimSpace(s) != "" && s == strings.TrimSpace(s) }

func cabling(ctx context.Context, r domain.CablingRepository, c domain.ReceivingCall) (any, error) {
	op := strings.TrimPrefix(c.Operation, "asset.cabling.")
	switch op {
	case "batch.preview", "batch.import", "wiring.preview":
		return batchCabling(ctx, r, c, op)
	case "paths.preview":
		return findCabPaths(ctx, r, c)
	}
	if op == "trace" {
		return traceCable(ctx, r, c)
	}
	if strings.HasSuffix(op, ".list") {
		page, err := assetPage(c)
		if err != nil {
			return nil, err
		}
		q := domain.CablingFilter{AssetQuery: page, Side: c.Query["side"], Connector: c.Query["connector"], Available: c.Query["available"] == "true"}
		for key, dest := range map[string]*uuid.UUID{"frame_id": &q.FrameID, "cable_id": &q.CableID} {
			if raw := c.Query[key]; raw != "" {
				id, e := uuid.Parse(raw)
				if e != nil || id == uuid.Nil {
					return nil, assetErr("VALIDATION_FAILED", "资源编号无效")
				}
				*dest = id
			}
		}
		switch op {
		case "frames.list":
			return r.Frames(ctx, q)
		case "locations.list":
			return r.Locations(ctx, q)
		case "faces.list":
			return r.Faces(ctx, q)
		case "cables.list":
			return r.Cables(ctx, q)
		case "ends.list":
			return r.Ends(ctx, q)
		case "cores.list":
			return r.Cores(ctx, q)
		case "connections.list":
			return r.Connections(ctx, q)
		}
	}
	switch op {
	case "frames.create":
		in, err := assetDecode[domain.CabFrameInput](c.Body)
		if err != nil {
			return nil, err
		}
		width, err := validateCabFrame(ctx, r, in)
		if err != nil {
			return nil, err
		}
		id, err := uuid.NewV7()
		if err != nil {
			return nil, err
		}
		frame := domain.CabFrame{ID: id, CabFrameInput: in, Lanes: width, CreatedBy: c.ActorID}
		return cabResult{ID: id, Version: 1}, r.AddFrame(ctx, &frame)
	case "cables.create":
		in, err := assetDecode[domain.CabCableInput](c.Body)
		if err != nil {
			return nil, err
		}
		a, b, err := validateCabCable(in)
		if err != nil {
			return nil, err
		}
		id, err := uuid.NewV7()
		if err != nil {
			return nil, err
		}
		cable := domain.CabCable{ID: id, CabCableInput: in, WidthA: a, WidthB: b, CreatedBy: c.ActorID}
		return cabResult{ID: id, Version: 1}, r.AddCable(ctx, &cable)
	case "mapping", "cables.mapping":
		in, err := assetDecode[cabMapping](c.Body)
		if err != nil {
			return nil, err
		}
		if in.ExpectedVersion < 1 || !cabPolarity(in.Polarity) || !cabNote(in.Evidence) {
			return nil, assetErr("VALIDATION_FAILED", "请提供映射极性、核对依据和版本")
		}
		held, err := r.MappingHeld(ctx, c.ID, op == "mapping")
		if err != nil {
			return nil, err
		}
		if held {
			return nil, workOrderStateError("线路预占或使用中，不能调整映射")
		}
		var ok bool
		if op == "mapping" {
			ok, err = r.Mapping(ctx, c.ID, in.ExpectedVersion, in.Polarity, in.Evidence, c.ActorID)
		} else {
			ok, err = r.CableMapping(ctx, c.ID, in.ExpectedVersion, in.Polarity, in.Evidence)
		}
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, assetErr("VERSION_CONFLICT", "映射已变化或不可设置，请刷新后核对")
		}
		return cabResult{ID: c.ID, Version: in.ExpectedVersion + 1, Evidence: in.Evidence, Polarity: in.Polarity}, nil
	case "connect", "disconnect":
		var dst cabConnect
		if op == "connect" {
			in, err := assetDecode[cabConnect](c.Body)
			if err != nil {
				return nil, err
			}
			dst = in
		}
		claims, err := r.Claims(ctx, []uuid.UUID{c.ID, dst.TerminationID})
		if err != nil {
			return nil, err
		}
		if len(claims) > 0 {
			return nil, workOrderStateError("插头或端面已被工单预占或线路使用")
		}
		return changeConnection(ctx, r, c, op)
	}
	return nil, assetErr("RESOURCE_NOT_FOUND", "未知配线操作")
}

func changeConnection(ctx context.Context, r domain.CablingRepository, c domain.ReceivingCall, op string) (cabResult, error) {
	var out cabResult
	end, err := r.End(ctx, c.ID)
	if err != nil {
		return out, err
	}
	if op == "disconnect" {
		in, err := assetDecode[cabDisconnect](c.Body)
		if err != nil {
			return out, err
		}
		if err = assetVersion(end.Version, in.ExpectedVersion); err != nil {
			return out, err
		}
		if !cabNote(in.Evidence) || in.ConnectionID == uuid.Nil {
			return out, assetErr("VALIDATION_FAILED", "请填写拆除依据并指定原连接")
		}
		ok, err := r.Disconnect(ctx, in.ConnectionID, end.ID, c.ActorID, in.Evidence, nil)
		if err != nil {
			return out, err
		}
		if !ok {
			return out, assetErr("STATE_CONFLICT", "原连接已变化，请重新核对")
		}
		return cabResult{ID: in.ConnectionID, Version: end.Version + 1, Evidence: in.Evidence}, nil
	}
	in, err := assetDecode[cabConnect](c.Body)
	if err != nil {
		return out, err
	}
	if err = assetVersion(end.Version, in.ExpectedVersion); err != nil {
		return out, err
	}
	if !cabNote(in.Evidence) || in.TerminationID == uuid.Nil {
		return out, assetErr("VALIDATION_FAILED", "请指定端面和接线依据")
	}
	face, err := r.Face(ctx, in.TerminationID)
	if err != nil {
		return out, err
	}
	if end.ConnectionID != nil || face.ConnectionID != nil {
		return out, assetErr("STATE_CONFLICT", "插头或端面已占用")
	}
	if !strings.EqualFold(face.Connector, end.Connector) || end.Kind == "trunk" && face.Side == "device" {
		return out, assetErr("VALIDATION_FAILED", "接口不匹配或主干未接至配线架")
	}
	id, err := uuid.NewV7()
	if err != nil {
		return out, err
	}
	return cabResult{ID: id, Version: end.Version + 1, Evidence: in.Evidence}, r.Connect(ctx, id, end.ID, face.ID, c.ActorID, in.Evidence, nil)
}

func validateCabFrame(ctx context.Context, r domain.CablingRepository, in domain.CabFrameInput) (int, error) {
	width := cabWidth(in.Connector)
	if !portLabel(in.Code) || !portLabel(in.Name) || (in.Kind != "odf" && in.Kind != "panel") || in.Trays < 1 || in.Trays > 48 || in.PortsPerTray < 1 || in.PortsPerTray > 96 || width == 0 || in.Kind == "odf" && in.Connector == "RJ45" {
		return 0, assetErr("VALIDATION_FAILED", "请核对架号、名称、类型、盘数、每盘端口数及接口")
	}
	ok, err := r.ValidLocation(ctx, in.RoomID, in.RackID)
	if err != nil {
		return 0, err
	}
	if !ok {
		return 0, assetErr("VALIDATION_FAILED", "请选择有效机房及所属机柜")
	}
	return width, nil
}

func validateCabCable(in domain.CabCableInput) (int, int, error) {
	a, b := cabWidth(in.ConnectorA), cabWidth(in.ConnectorB)
	if !portLabel(in.Code) || !cabPolarity(in.Polarity) || (in.Kind != "patch" && in.Kind != "trunk") || in.LengthM <= 0 || in.LengthM > 1000000 || math.Abs(in.LengthM*100-math.Round(in.LengthM*100)) > 0.000001 || a == 0 || b == 0 || in.CoreCount < 1 || in.CoreCount > 288 || in.CoreCount%a != 0 || in.CoreCount%b != 0 {
		return 0, 0, assetErr("VALIDATION_FAILED", "请核对线号、类型、长度和极性，芯数应为两端插头通道数的整数倍")
	}
	copper := in.Media == "CAT6" || in.Media == "CAT6A"
	if copper && (in.ConnectorA != "RJ45" || in.ConnectorB != "RJ45" || in.CoreCount != 1 || in.Kind != "patch") || !copper && (!slices.Contains([]string{"OM3", "OM4", "OM5", "OS2"}, in.Media) || in.ConnectorA == "RJ45" || in.ConnectorB == "RJ45") {
		return 0, 0, assetErr("VALIDATION_FAILED", "介质与接口不兼容，铜缆仅支持单条 RJ45 跳线")
	}
	return a, b, nil
}
