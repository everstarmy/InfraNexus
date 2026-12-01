package service

import (
	"bytes"
	"context"
	"strings"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type repairHandlingInput struct {
	ExpectedVersion int64                 `json:"expected_version"`
	Reference       string                `json:"reference"`
	Serial          string                `json:"serial"`
	Location        *domain.AssetLocation `json:"location"`
}

func handleFailedPart(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall, step string) (any, error) {
	row, err := r.Repairs.Get(ctx, c.ChildID, step != "content")
	if err != nil {
		return nil, err
	}
	if row.DeviceID != c.ID {
		return nil, domain.ErrManagedNotFound
	}
	if step == "content" {
		file, e := r.RepairCertificates.Get(ctx, row.ID, false)
		if e != nil {
			return nil, e
		}
		return domain.ReceivingFile{MIME: "application/pdf", Content: file.Content}, nil
	}
	in, err := assetDecode[repairHandlingInput](c.Body)
	if err != nil {
		return nil, err
	}
	if err = assetVersion(row.Version, in.ExpectedVersion); err != nil {
		return nil, err
	}
	ref := strings.TrimSpace(in.Reference)
	if err = assetText(ref, 512, true); err != nil {
		return nil, err
	}
	partID := row.FailedID
	if row.ReturnedPartID != nil {
		partID = *row.ReturnedPartID
	}
	part, err := r.AssetParts.Get(ctx, partID, true)
	if err != nil {
		return nil, err
	}
	place, err := assetOnly(ctx, r.PartPlacements, "part_item_id", partID)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	event := domain.RepairHandlingEvent{Step: step, Actor: c.ActorID, At: now, Reference: ref}
	if part.SerialNumber != nil {
		event.Serial = *part.SerialNumber
	} else {
		event.Serial = part.InternalCode
	}
	previous := row.HandlingState
	var dest *uuid.UUID
	nextKind := ""
	newPart := false
	conflict := func() error { return workOrderStateError("当前处置状态或故障件位置不允许此操作") }
	switch step {
	case "send":
		if previous != "open" || (place.Kind != "vendor" && place.Kind != "quarantined") {
			return nil, conflict()
		}
		row.HandlingState = "sent"
		nextKind = "vendor"
	case "return":
		if previous != "sent" || place.Kind != "vendor" {
			return nil, conflict()
		}
		serial, norm, e := assetSN(&in.Serial)
		if e != nil {
			return nil, e
		}
		event.Serial = *serial
		row.HandlingState = "returned"
		if row.ReceivedID != nil {
			received, e := r.AssetParts.Get(ctx, *row.ReceivedID, false)
			if e != nil {
				return nil, e
			}
			if received.NormalizedSN != nil && *received.NormalizedSN == *norm {
				// The warehouse already booked this replacement. Only record the RMA handover.
				part = received
				row.ReturnedPartID = &received.ID
				break
			}
		}
		dest, err = assetLocation(ctx, r, in.Location)
		if err != nil {
			return nil, err
		}
		if dest == nil {
			return nil, workOrderParamError("请选择返回件隔离库位")
		}
		if part.NormalizedSN == nil || *part.NormalizedSN != *norm {
			part, err = createVendorPart(ctx, r, part, row.OrderID, *serial)
			if err != nil {
				return nil, err
			}
			newPart = true
			place = &domain.PartPlacement{PartItemID: part.ID}
		}
		row.ReturnedPartID = &part.ID
		nextKind = "quarantined"
	case "request":
		if (previous != "open" && previous != "returned") || place.Kind != "quarantined" {
			return nil, conflict()
		}
		row.HandlingState = "requested"
	case "approve", "reject":
		if previous != "requested" || place.Kind != "quarantined" || len(row.HandlingEvents) == 0 {
			return nil, conflict()
		}
		if row.HandlingEvents[len(row.HandlingEvents)-1].Actor == c.ActorID {
			return nil, assetErr("PERMISSION_DENIED", "报废申请须由另一人审批")
		}
		row.HandlingState = "approved"
		if step == "reject" {
			row.HandlingState = "open"
			if row.ReturnedPartID != nil {
				row.HandlingState = "returned"
			}
		}
	case "dispose":
		if previous != "approved" || place.Kind != "quarantined" {
			return nil, conflict()
		}
		if len(c.File) > 10<<20 || !bytes.HasPrefix(c.File, []byte("%PDF-")) || !bytes.HasSuffix(bytes.TrimSpace(c.File), []byte("%%EOF")) {
			return nil, workOrderParamError("请上传 10 MiB 以内的 PDF 交接及介质处置凭证")
		}
		cert := domain.RepairCertificate{Content: c.File}
		cert.ID = row.ID
		if err = r.RepairCertificates.Create(ctx, &cert); err != nil {
			return nil, err
		}
		nextKind = "disposed"
		row.HandlingState = "disposed"
		part.QualityState = "disposed"
		part.Version++
		if err = r.AssetParts.Save(ctx, part); err != nil {
			return nil, err
		}
	default:
		return nil, workOrderParamError("未知处置操作")
	}
	action, err := workAssetAudit(ctx, r, row.OrderID, c.ActorID, row.DeviceID, "repair_"+step, previous, map[string]any{"repair_id": row.ID, "part_id": part.ID, "event": event})
	if err != nil {
		return nil, err
	}
	if nextKind != "" {
		from := place.CustodyLocationID
		place.Kind = nextKind
		place.CustodyLocationID = dest
		place.LastActionID = action.ID
		if newPart {
			err = r.PartPlacements.Create(ctx, place)
		} else {
			place.Version++
			err = r.PartPlacements.Save(ctx, place)
		}
		if err != nil {
			return nil, err
		}
		err = r.PartMovements.Create(ctx, &domain.PartMovement{PartItemID: part.ID, ActionID: action.ID, EventType: "repair_" + step, FromCustodyLocationID: from, ToCustodyLocationID: dest, EffectiveAt: &now, RecordedAt: now})
		if err != nil {
			return nil, err
		}
	}
	row.HandlingEvents = append(row.HandlingEvents, event)
	row.Version++
	return row, r.Repairs.Save(ctx, row)
}
