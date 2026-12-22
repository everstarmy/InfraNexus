package service

import (
	"context"
	"github.com/google/uuid"
	"infranexus/internal/domain"
	"strconv"
	"strings"
)

type cabPathQuery struct {
	FaceID      uuid.UUID `json:"face_id"`
	Destination string    `json:"destination"`
	Connector   string    `json:"connector"`
	Media       string    `json:"media"`
	Channels    int       `json:"channels"`
}
type cabCandidate struct {
	Source      string            `json:"source"`
	Destination string            `json:"destination"`
	Media       string            `json:"media"`
	Lane        int               `json:"lane"`
	Paths       []domain.CabTrace `json:"paths"`
}
type cabPaths struct {
	Items []cabCandidate `json:"items"`
}

// Start at one selected socket. Walk only its physical lanes, never an
// unrestricted graph. An open panel face may lead through a fixed trunk.
func findCabPaths(ctx context.Context, r domain.CablingRepository, c domain.ReceivingCall) (cabPaths, error) {
	out := cabPaths{Items: []cabCandidate{}}
	q, err := assetDecode[cabPathQuery](c.Body)
	if err != nil {
		return out, err
	}
	if q.FaceID == uuid.Nil || q.Channels < 1 || q.Channels > 24 {
		return out, workOrderParamError("请选择端面和 1–24 个通道")
	}
	width := 1
	var group cabCandidate
	var remote uuid.UUID
	for lane := 1; lane <= width; lane++ {
		path, e := traceCable(ctx, r, domain.ReceivingCall{ID: q.FaceID, Query: map[string]string{"kind": "face", "lane": strconv.Itoa(lane)}})
		if e != nil {
			return out, e
		}
		width = path.Width
		if (lane-1)%q.Channels == 0 {
			group = cabCandidate{Lane: lane, Paths: []domain.CabTrace{}}
			remote = uuid.Nil
		}
		if len(group.Paths) != (lane-1)%q.Channels {
			continue
		}
		hops := path.Hops
		if len(hops) < 4 || (path.Left != "open" && path.Left != "device") || (path.Right != "open" && path.Right != "device") {
			continue
		}
		src, dst := hops[0], hops[len(hops)-1]
		if dst.ID == q.FaceID {
			src, dst = dst, src
		}
		if src.ID != q.FaceID || dst.Kind == "end" || remote != uuid.Nil && remote != dst.ID {
			continue
		}
		ids := make([]uuid.UUID, 0, len(hops))
		for _, h := range hops {
			ids = append(ids, h.ID)
		}
		info, e := r.PathInfo(ctx, ids)
		if e != nil {
			return out, e
		}
		if len(info) != len(ids) {
			continue
		}
		claims, e := r.Claims(ctx, ids)
		if e != nil {
			return out, e
		}
		valid := true
		for _, claim := range claims {
			for _, h := range hops {
				if h.ID == claim.ResourceID && (claim.Lane == 0 || h.Lane == claim.Lane) {
					valid = false
				}
			}
		}
		for _, item := range info {
			if item.Blocked {
				valid = false
			}
			if item.Media != "" {
				if group.Media != "" && group.Media != item.Media || q.Media != "" && q.Media != item.Media {
					valid = false
				}
				group.Media = item.Media
			}
			if item.ID == src.ID || item.ID == dst.ID {
				if q.Connector != "" && !strings.EqualFold(q.Connector, item.Connector) {
					valid = false
				}
				if item.ID == src.ID {
					group.Source = item.Location
				} else {
					group.Destination = item.Location
				}
			}
		}
		if !valid || !strings.Contains(strings.ToLower(group.Destination), strings.ToLower(q.Destination)) {
			continue
		}
		remote = dst.ID
		group.Paths = append(group.Paths, path)
		if len(group.Paths) == q.Channels {
			out.Items = append(out.Items, group)
		}
	}
	return out, nil
}
