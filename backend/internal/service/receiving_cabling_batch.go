package service

import (
	"context"
	"crypto/sha256"
	json "encoding/json/v2"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type cabSheetRow struct {
	Cells []string `json:"cells"`
}
type cabBatch struct {
	Rows []cabSheetRow `json:"rows"`
	Hash string        `json:"hash,omitempty"`
}
type cabCheck struct {
	Row     int             `json:"row"`
	Error   string          `json:"error"`
	Summary string          `json:"summary"`
	Work    *domain.CabWork `json:"work,omitempty"`
}
type cabBatchResult struct {
	Rows     []cabCheck `json:"rows"`
	Ready    bool       `json:"ready"`
	Hash     string     `json:"hash"`
	Imported int        `json:"imported"`
}

func batchCabling(ctx context.Context, r domain.CablingRepository, c domain.ReceivingCall, op string) (cabBatchResult, error) {
	var out cabBatchResult
	b, err := assetDecode[cabBatch](c.Body)
	if err != nil {
		return out, err
	}
	if len(b.Rows) == 0 || len(b.Rows) > 64 {
		return out, workOrderParamError("每批需要 1 至 64 行")
	}
	raw, err := json.Marshal(b.Rows)
	if err != nil {
		return out, err
	}
	out.Hash = fmt.Sprintf("%x", sha256.Sum256(raw))
	out.Ready = true
	commit := op == "batch.import"
	if commit && b.Hash != out.Hash {
		return out, workOrderStateError("数据已变化，请重新预检")
	}
	seen := map[string]int{}
	budget := 0
	for i, row := range b.Rows {
		check := cabCheck{Row: i + 2}
		cells := row.Cells
		for j := range cells {
			cells[j] = strings.TrimSpace(cells[j])
		}
		var keys []string
		var create domain.ReceivingCall
		create.ActorID = c.ActorID
		if op == "wiring.preview" {
			keys, err = checkWire(ctx, r, cells, &check)
		} else {
			keys, create.Operation, create.Body, err = checkResource(ctx, r, cells, &budget)
			if len(cells) > 1 {
				check.Summary = cells[1]
			}
		}
		if err == nil {
			for _, key := range keys {
				if prev := seen[key]; prev != 0 {
					err = workOrderParamError(fmt.Sprintf("与第 %d 行重复使用资源", prev))
					break
				}
			}
		}
		if err != nil {
			var issue *domain.ReceivingError
			if !errors.As(err, &issue) {
				return out, err
			}
			check.Error = issue.Message
			check.Work = nil
			out.Ready = false
			if commit {
				return out, workOrderStateError(fmt.Sprintf("第 %d 行未通过，整批撤回：%s", i+2, issue.Message))
			}
		} else {
			for _, key := range keys {
				seen[key] = i + 2
			}
			if commit {
				if _, err = cabling(ctx, r, create); err != nil {
					return out, err
				}
				out.Imported++
			}
		}
		out.Rows = append(out.Rows, check)
	}
	return out, nil
}

func checkResource(ctx context.Context, r domain.CablingRepository, c []string, budget *int) ([]string, string, []byte, error) {
	if len(c) != 8 {
		return nil, "", nil, workOrderParamError("资源行需要 8 列")
	}
	frame := c[0] == "odf" || c[0] == "panel"
	var body []byte
	var err error
	op := "asset.cabling.cables.create"
	if frame {
		room, _ := uuid.Parse(c[3])
		var rack *uuid.UUID
		if c[4] != "" {
			id, e := uuid.Parse(c[4])
			if e != nil {
				return nil, "", nil, workOrderParamError("机柜 UUID 无效")
			}
			rack = &id
		}
		trays, _ := strconv.Atoi(c[5])
		ports, _ := strconv.Atoi(c[6])
		f := domain.CabFrameInput{Kind: c[0], Code: c[1], Name: c[2], RoomID: room, RackID: rack, Trays: trays, PortsPerTray: ports, Connector: c[7]}

		if _, err = validateCabFrame(ctx, r, f); err == nil {
			*budget += trays * ports
			if *budget > 10000 {
				return nil, "", nil, workOrderParamError("每批配线架合计最多 10000 个端口")
			}
			body, err = json.Marshal(f)
		}
		op = "asset.cabling.frames.create"
	} else {
		length, e := strconv.ParseFloat(c[3], 64)
		if e != nil || !(length > 0 && length <= 1000000) {
			return nil, "", nil, workOrderParamError("线长无效")
		}
		cores, _ := strconv.Atoi(c[4])
		line := domain.CabCableInput{Kind: c[0], Code: c[1], Media: c[2], LengthM: length, CoreCount: cores, ConnectorA: c[5], ConnectorB: c[6], Polarity: c[7]}
		if c[7] != "straight" && c[5] == "RJ45" {
			return nil, "", nil, workOrderParamError("铜缆请选择直通")
		}
		if _, _, err = validateCabCable(line); err == nil {
			body, err = json.Marshal(line)
		}
	}
	if err != nil {
		return nil, "", nil, err
	}
	exists, err := r.CodeExists(ctx, c[1], frame)
	if err == nil && exists {
		err = workOrderParamError("编号已存在，禁止覆盖")
	}
	return []string{op + strings.ToLower(c[1])}, op, body, err
}

func checkWire(ctx context.Context, r domain.CablingRepository, c []string, check *cabCheck) ([]string, error) {
	if len(c) != 3 || c[0] != "connect" && c[0] != "move" && c[0] != "disconnect" {
		return nil, workOrderParamError("需要操作、插头和目标端面三列")
	}
	resolve := func(s, prefix string, end bool) (uuid.UUID, error) {
		ids, err := r.LabelIDs(ctx, strings.TrimPrefix(s, prefix), end)
		if err != nil {
			return uuid.Nil, err
		}
		if len(ids) != 1 {
			return uuid.Nil, workOrderParamError("标签不存在或不唯一，请核对插头和端面")
		}
		return ids[0], nil
	}
	id, err := resolve(c[1], "INX1:E:", true)
	if err != nil {
		return nil, err
	}
	end, err := r.End(ctx, id)
	if err != nil {
		return nil, err
	}
	if c[0] != "disconnect" {
		at, e := r.TraceTime(ctx)
		if e != nil {
			return nil, e
		}
		node, e := r.TraceNode(ctx, "end", end.ID, 1, at)
		if e != nil {
			return nil, e
		}
		if node.PeerID == uuid.Nil {
			return nil, workOrderParamError("请先核对线缆极性")
		}
	}
	work := domain.CabWork{Operation: c[0], EndID: id, ExpectedVersion: end.Version}
	if c[0] != "disconnect" {
		dst, e := resolve(c[2], "INX1:F:", false)
		if e != nil {
			return nil, e
		}
		info, e := r.PathInfo(ctx, []uuid.UUID{dst})
		if e != nil {
			return nil, e
		}
		if len(info) != 1 || info[0].Blocked {
			return nil, workOrderStateError("目标端面不可用，请核对端口台账")
		}
		work.Target = &dst
	} else if c[2] != "" {
		return nil, workOrderParamError("拆线时须留空目标端面")
	}
	raw, err := json.Marshal(work)
	if err != nil {
		return nil, err
	}
	plan, err := planCable(ctx, r, domain.WorkOrderTask{Payload: raw})
	if err != nil {
		return nil, err
	}
	if plan.problem != "" {
		return nil, workOrderStateError(plan.problem)
	}
	keys := []string{}
	for _, claim := range plan.claims {
		keys = append(keys, claim.ResourceID.String())
	}
	work.Label = plan.summary
	check.Work = &work
	check.Summary = plan.summary
	return keys, nil
}
