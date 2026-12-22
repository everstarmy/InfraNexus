package service

import (
	"context"
	"encoding/hex"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type portImport struct {
	Items []portImportRow `json:"items"`
}
type portImportRow struct {
	DeviceID        uuid.UUID  `json:"device_id"`
	PortID          uuid.UUID  `json:"port_id"`
	TerminationID   uuid.UUID  `json:"termination_id"`
	Number          string     `json:"number"`
	ExpectedVersion *int64     `json:"expected_version"`
	WWPN            *string    `json:"wwpn"`
	MAC             *string    `json:"mac"`
	ModuleSN        *string    `json:"module_sn"`
	LinkState       string     `json:"link_state"`
	LicenseState    string     `json:"license_state"`
	Occupancy       string     `json:"occupancy"`
	Reservation     string     `json:"reservation"`
	Source          string     `json:"source"`
	ObservedAt      *time.Time `json:"observed_at"`
}
type portImportResult struct {
	ID        uuid.UUID   `json:"id"`
	Imported  int         `json:"imported"`
	RecordIDs []uuid.UUID `json:"record_ids"`
}

func portLedger(ctx context.Context, repos domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	if c.Operation == "asset.ports.import" {
		in, e := assetDecode[portImport](c.Body)
		if e != nil {
			return nil, e
		}
		return importPortRecords(ctx, repos.Ports, in, c.ActorID)
	}
	q, e := assetPage(c)
	if e != nil {
		return nil, e
	}
	if c.Operation == "asset.ports.history" {
		if raw := c.Query["as_of"]; raw != "" {
			at, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				return nil, assetErr("VALIDATION_FAILED", "历史时间须为带时区的 RFC3339 时间")
			}
			q.AsOf = &at
		}
		return repos.Ports.History(ctx, q)
	}
	detail := c.Operation == "asset.ports.get"
	if detail {
		q = domain.AssetQuery{Page: 1, PageSize: 64}
	}
	rows, e := repos.Ports.Ledger(ctx, q, c.ID)
	if e != nil {
		return nil, e
	}
	if detail && len(rows.Items) == 0 {
		return nil, assetErr("RESOURCE_NOT_FOUND", "有效端口不存在")
	}
	// Resolve location only for this page, using the same rack and custody rules as device assets.
	ids := make([]uuid.UUID, 0, len(rows.Items))
	seen := map[uuid.UUID]bool{}
	for _, row := range rows.Items {
		if !seen[row.DeviceID] {
			ids = append(ids, row.DeviceID)
			seen[row.DeviceID] = true
		}
	}
	info, e := repos.DeviceLedger.Info(ctx, ids)
	if e != nil {
		return nil, e
	}
	for i := range rows.Items {
		row := &rows.Items[i]
		row.LocationPath = info[row.DeviceID].LocationPath
	}
	if detail {
		return rows.Items, nil
	}
	return rows, nil
}

func portAddress(raw string, n int) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", true
	}
	addr := strings.NewReplacer(":", "", "-", "", ".", "").Replace(strings.ToUpper(raw))
	_, err := hex.DecodeString(addr)
	return addr, len(addr) == n && err == nil
}

func (row portImportRow) facts(now time.Time) (domain.PortFacts, string) {
	var f domain.PortFacts
	if row.WWPN == nil || row.MAC == nil || row.ModuleSN == nil {
		return f, "必须包含 WWPN、MAC 和模块 SN 字段，未知请填空字符串"
	}
	w, ok := portAddress(*row.WWPN, 16)
	if !ok {
		return f, "WWPN 应为 16 位十六进制"
	}
	mac, ok := portAddress(*row.MAC, 12)
	if !ok {
		return f, "MAC 应为 12 位十六进制"
	}
	f = domain.PortFacts{WWPN: w, MAC: mac, ModuleSN: strings.TrimSpace(*row.ModuleSN), LinkState: row.LinkState, LicenseState: row.LicenseState, Occupancy: row.Occupancy, Reservation: row.Reservation, Source: strings.TrimSpace(row.Source), ObservedAt: row.ObservedAt}
	if assetText(f.Source, 128, true) != nil || assetText(f.ModuleSN, 128, false) != nil {
		return f, "请填写来源，来源和模块 SN 不得超过 128 字节"
	}
	if row.ObservedAt == nil || row.ObservedAt.IsZero() || row.ObservedAt.After(now) {
		return f, "请填写不晚于当前时间的核对时间"
	}
	valid := func(value, a, b string) bool { return value == "unknown" || value == a || value == b }
	if !valid(f.LinkState, "up", "down") || !valid(f.LicenseState, "licensed", "unlicensed") || !valid(f.Occupancy, "occupied", "free") || !valid(f.Reservation, "reserved", "unreserved") {
		return f, "状态取值无效，未核对的状态请填 unknown"
	}
	return f, ""
}

func importPortRecords(ctx context.Context, repo domain.PortRepository, in portImport, actor uuid.UUID) (portImportResult, error) {
	var result portImportResult
	if len(in.Items) == 0 || len(in.Items) > 100 {
		return result, assetErr("VALIDATION_FAILED", "每次导入 1 至 100 条通道记录")
	}
	ids := make([]uuid.UUID, 0, len(in.Items))
	seen := map[uuid.UUID]bool{}
	for i, row := range in.Items {
		if row.TerminationID == uuid.Nil || seen[row.TerminationID] || row.ExpectedVersion == nil || *row.ExpectedVersion < 0 {
			return result, assetErr("VALIDATION_FAILED", fmt.Sprintf("第 %d 行缺少版本、通道无效或重复", i+1))
		}
		seen[row.TerminationID] = true
		ids = append(ids, row.TerminationID)
	}
	current, e := repo.LockRecords(ctx, ids)
	if e != nil {
		return result, e
	}
	byID := map[uuid.UUID]domain.PortLedgerRow{}
	for _, r := range current {
		byID[r.TerminationID] = r
	}
	now := time.Now().UTC()
	records := make([]domain.PortRecord, 0, len(ids))
	for i, row := range in.Items {
		r, ok := byID[row.TerminationID]
		if !ok || r.DeviceID != row.DeviceID || r.PortID != row.PortID || r.Number != row.Number {
			return result, assetErr("VALIDATION_FAILED", fmt.Sprintf("第 %d 行设备、端口或通道与当前台账不匹配", i+1))
		}
		f, msg := row.facts(now)
		if msg != "" {
			return result, assetErr("VALIDATION_FAILED", fmt.Sprintf("第 %d 行，%s", i+1, msg))
		}
		if r.Version != *row.ExpectedVersion || r.ObservedAt != nil && f.ObservedAt.Before(*r.ObservedAt) {
			return result, assetErr("VERSION_CONFLICT", fmt.Sprintf("第 %d 行版本或核对时间过旧，请重新导出", i+1))
		}
		id, e := uuid.NewV7()
		if e != nil {
			return result, e
		}
		records = append(records, domain.PortRecord{ID: id, TerminationID: r.TerminationID, Version: r.Version + 1, PortFacts: f, RecordedAt: now, RecordedBy: actor})
		result.RecordIDs = append(result.RecordIDs, id)
	}
	result.ID, e = uuid.NewV7()
	if e != nil {
		return result, e
	}
	result.Imported = len(records)
	return result, repo.AppendRecords(ctx, records)
}
