package service

import (
	"context"
	"crypto/sha256"
	"fmt"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

func traceCable(ctx context.Context, r domain.CablingRepository, c domain.ReceivingCall) (domain.CabTrace, error) {
	var out domain.CabTrace
	kind := c.Query["kind"]
	lane := 1
	if raw := c.Query["lane"]; raw != "" {
		lane, _ = strconv.Atoi(raw)
	}
	if (kind != "face" && kind != "end" && kind != "device") || lane < 1 || lane > 24 {
		return out, assetErr("VALIDATION_FAILED", "请选择设备端口、端面或插头及有效通道")
	}
	now, err := r.TraceTime(ctx)
	if err != nil {
		return out, err
	}
	out.AsOf = now
	if raw := c.Query["as_of"]; raw != "" {
		out.AsOf, err = time.Parse(time.RFC3339Nano, raw)
		if err != nil || out.AsOf.After(now) {
			return out, assetErr("VALIDATION_FAILED", "请选择有效的历史时间")
		}
	}
	start, err := r.TraceNode(ctx, kind, c.ID, lane, out.AsOf)
	if err != nil {
		return out, err
	}
	if start.ID == uuid.Nil {
		return out, assetErr("RESOURCE_NOT_FOUND", "该时刻没有此配线资源")
	}
	if lane > start.Width {
		return out, assetErr("VALIDATION_FAILED", "通道超过插口宽度")
	}
	out.Width = start.Width
	type point struct {
		id   uuid.UUID
		lane int
	}
	seen := map[point]bool{{start.ID, lane}: true}
	var parts []string
	// Walk both ways from the selected socket. Each step alternates between
	// a plug connection and the internal mapping of a cable or panel.
	walk := func(plug bool) ([]domain.CabHop, string, error) {
		n, k := start, lane
		var hops []domain.CabHop
		for {
			next, pos, ref, via, nextKind, core := n.PeerID, n.PeerLane, n.MappingID, n.Polarity, "face", 0
			if plug {
				next, pos, ref, via = n.PlugID, k, n.ConnectionID, "plug"
				if n.Kind != "end" {
					nextKind = "end"
				}
				if next == uuid.Nil {
					return hops, "open", nil
				}
			} else {
				if n.Kind == "device" {
					return hops, "device", nil
				}
				if next == uuid.Nil {
					return hops, "unknown", nil
				}
				if n.Kind == "end" {
					nextKind = "end"
					core = n.Core
					if n.Width == 1 && core == 0 {
						via = "copper"
					}
				}
			}
			if len(seen) >= 256 {
				return hops, "limit", nil
			}
			node, e := r.TraceNode(ctx, nextKind, next, pos, out.AsOf)
			if e != nil {
				return nil, "", e
			}
			if node.ID == uuid.Nil || pos < 1 || pos > node.Width {
				return hops, "inconsistent", nil
			}
			hops = append(hops, domain.CabHop{ID: next, Kind: node.Kind, Label: node.Label, Lane: pos, Via: via, Reference: ref.String(), Core: core})
			parts = append(parts, ref.String())
			p := point{next, pos}
			if seen[p] {
				return hops, "loop", nil
			}
			seen[p] = true
			n, k, plug = node, pos, !plug
		}
	}
	left, status, err := walk(false)
	if err != nil {
		return out, err
	}
	out.Left = status
	// When reversing, move each incoming edge onto its new destination.
	current := domain.CabHop{ID: start.ID, Label: start.Label, Kind: start.Kind, Lane: lane}
	for i := range left {
		current.Via, current.Reference, current.Core = left[i].Via, left[i].Reference, left[i].Core
		out.Hops = append(out.Hops, current)
		current = left[i]
	}
	current.Via, current.Reference, current.Core = "", "", 0
	out.Hops = append(out.Hops, current)
	slices.Reverse(out.Hops)
	if status == "loop" {
		out.Right = "loop"
	} else {
		right, stop, e := walk(true)
		if e != nil {
			return out, e
		}
		out.Right = stop
		out.Hops = append(out.Hops, right...)
	}
	// A closed walk displays its starting point twice. Hash each physical
	// lane once so the version remains independent of the selected origin.
	for p := range seen {
		parts = append(parts, fmt.Sprintf("%s/%d", p.id, p.lane))
	}
	parts = append(parts, out.Left, out.Right)
	slices.Sort(parts)
	out.Version = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprint(parts))))
	return out, nil
}
