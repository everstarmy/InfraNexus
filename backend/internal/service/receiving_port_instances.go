package service

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type portSelection struct {
	HostID     uuid.UUID `json:"host_id"`
	RevisionID uuid.UUID `json:"revision_id"`
}
type portRequest struct {
	Selections  []portSelection `json:"selections,omitempty"`
	PreviewHash string          `json:"preview_hash,omitempty"`
}
type portHostPreview struct {
	HostID             uuid.UUID             `json:"host_id"`
	AllocationID       *uuid.UUID            `json:"allocation_id,omitempty"`
	Name               string                `json:"name"`
	SlotKey            string                `json:"slot_key"`
	Version            int64                 `json:"version"`
	OriginalRevisionID uuid.UUID             `json:"original_revision_id"`
	RevisionID         uuid.UUID             `json:"revision_id"`
	RevisionNo         int                   `json:"revision_no"`
	RevisionVersion    int64                 `json:"revision_version"`
	Options            []domain.PortOption   `json:"options"`
	Missing            []domain.PortTemplate `json:"missing"`
	Existing           int                   `json:"existing"`
	Issue              string                `json:"issue,omitempty"`
}
type portPreview struct {
	DeviceID             uuid.UUID         `json:"device_id"`
	ConfigurationVersion int64             `json:"configuration_version"`
	Hosts                []portHostPreview `json:"hosts"`
	CreateCount          int               `json:"create_count"`
	ExistingCount        int               `json:"existing_count"`
	ConflictCount        int               `json:"conflict_count"`
	UnknownCount         int               `json:"unknown_count"`
	PreviewHash          string            `json:"preview_hash"`
}
type portResult struct {
	DeviceID     uuid.UUID   `json:"device_id"`
	Created      int         `json:"created"`
	Terminations int         `json:"terminations"`
	Skipped      int         `json:"skipped"`
	PortIDs      []uuid.UUID `json:"port_ids"`
}

var slotPattern = regexp.MustCompile(`^(?:SLOT[- ]?|BLADE[- ]?)?([0-9]{1,2})$`)
var bladePattern = regexp.MustCompile(`(?:^|[^A-Z0-9])(FC(?:32-X7-48|(?:32|64)-(?:48|64))|SX6|CR64-[48]|CPX7?)(?:$|[^A-Z0-9])`)
var directorPattern = regexp.MustCompile(`(?:^|[^A-Z0-9])(?:(?:ED[- ]?DC)?X7[- ]?([48])B?|SAN(256|512)B[- ]?7)(?:$|[^A-Z0-9])`)

func portSlot(s string) string {
	s = strings.ToUpper(strings.TrimSpace(s))
	switch s {
	case "-", "?", "UNKNOWN", "N/A", "未知", "未登记":
		return ""
	}
	if s == "CP0" {
		return "1"
	}
	if s == "CP1" {
		return "2"
	}
	if match := slotPattern.FindStringSubmatch(s); match != nil {
		n, _ := strconv.Atoi(match[1])
		return strconv.Itoa(n)
	}
	return s
}

// Include the trailing delimiter in the second search so adjacent models
// separated by a single space cannot silently resolve to the first one.
func uniqueModel(pattern *regexp.Regexp, text string) []string {
	loc := pattern.FindStringIndex(text)
	if loc == nil || pattern.MatchString(text[loc[1]-1:]) {
		return nil
	}
	return pattern.FindStringSubmatch(text)
}

func bladeIssue(device, part domain.PortHost) string {
	if device.Kind != "fc_switch" {
		return ""
	}
	panel := device.Panel
	if panel == "" {
		panel = strings.ToUpper(device.Name)
	}
	director := uniqueModel(directorPattern, panel)

	blade := uniqueModel(bladePattern, strings.ToUpper(part.Name))
	if director == nil || blade == nil {
		return "unknown_blade"
	}
	small := director[1] == "4" || director[2] == "256"
	slot := portSlot(part.SlotKey)
	n, err := strconv.Atoi(slot)
	if err != nil || n < 1 || n > 12 || small && n > 8 {
		return "invalid_slot"
	}
	core := 7
	if small {
		core = 5
	}
	switch {
	case n <= 2:
		if strings.HasPrefix(blade[1], "CP") {
			return ""
		}
	case n == core || n == core+1:
		if small && blade[1] == "CR64-4" || !small && blade[1] == "CR64-8" {
			return ""
		}
	default:
		if strings.HasPrefix(blade[1], "FC") || blade[1] == "SX6" {
			return ""
		}
	}
	return "blade_slot_conflict"
}

func devicePortCommand(ctx context.Context, r domain.ReceivingRepositories, d domain.AssetDevice, c domain.ReceivingCall) (any, error) {
	in, err := assetDecode[portRequest](c.Body)
	if err != nil {
		return nil, err
	}
	plan, err := planDevicePorts(ctx, r, d, in.Selections, false)
	if err != nil {
		return nil, err
	}
	if c.Operation == "asset.devices.ports.preview" {
		return plan, nil
	}
	if in.PreviewHash == "" || in.PreviewHash != plan.PreviewHash {
		return nil, assetErr("VERSION_CONFLICT", "设备、模板或端口已变化，请重新预览")
	}
	return createDevicePorts(ctx, r, plan, c.ActorID, time.Now().UTC(), uuid.Nil)
}

func generateReceiptPorts(ctx context.Context, r domain.ReceivingRepositories, d domain.AssetDevice, actor uuid.UUID, now time.Time) error {
	plan, err := planDevicePorts(ctx, r, d, nil, true)
	if err != nil {
		return err
	}
	_, err = createDevicePorts(ctx, r, plan, actor, now, uuid.Nil)
	return err
}

func planDevicePorts(ctx context.Context, r domain.ReceivingRepositories, d domain.AssetDevice, selections []portSelection, fresh bool) (portPreview, error) {
	plan := portPreview{DeviceID: d.ID, ConfigurationVersion: d.ConfigurationVersion}
	hosts, err := r.Ports.Hosts(ctx, d.ID)
	if err != nil {
		return plan, err
	}
	if len(hosts) == 0 || hosts[0].PartItemID != nil {
		return plan, assetErr("STATE_CONFLICT", "缺少设备型号版本")
	}
	selected := map[uuid.UUID]uuid.UUID{}
	for _, s := range selections {
		if s.HostID == uuid.Nil || s.RevisionID == uuid.Nil || selected[s.HostID] != uuid.Nil {
			return plan, assetErr("VALIDATION_FAILED", "模板选择无效或重复")
		}
		selected[s.HostID] = s.RevisionID
	}
	var current []domain.DevicePort
	if !fresh {
		current, err = r.Ports.Active(ctx, d.ID)
		if err != nil {
			return plan, err
		}
	}
	slotCounts := map[string]int{}
	byOwner := map[uuid.UUID][]domain.DevicePort{}
	slotOwners := map[string]uuid.UUID{}
	for _, h := range hosts[1:] {
		slotCounts[portSlot(h.SlotKey)]++
	}
	for _, p := range current {
		id := d.ID
		if p.PartItemID != nil {
			id = *p.PartItemID
			slotOwners[portSlot(*p.SlotKey)] = id
		}
		byOwner[id] = append(byOwner[id], p)
	}
	catalog, err := loadPortCatalog(ctx, r.Ports, hosts, fresh)
	if err != nil {
		return plan, err
	}
	for _, h := range hosts {
		id := d.ID
		if h.PartItemID != nil {
			id = *h.PartItemID
		}
		existing := byOwner[id]
		delete(byOwner, id)
		row := portHostPreview{
			HostID: id, AllocationID: h.AllocationID, Name: h.Name, SlotKey: h.SlotKey, Version: h.Version,
			OriginalRevisionID: h.RevisionID, Existing: len(existing), Missing: []domain.PortTemplate{}, Options: []domain.PortOption{},
		}
		templates, e := catalog.resolve(ctx, r, h, &row, existing, selected[id])
		if e != nil {
			return plan, e
		}
		delete(selected, id)
		slot := portSlot(h.SlotKey)
		switch {
		case h.PartItemID != nil && slot == "":
			row.Issue = "missing_slot"
		case h.PartItemID != nil && slotCounts[slot] > 1:
			row.Issue = "duplicate_slot"
		case h.PartItemID != nil && slotOwners[slot] != uuid.Nil && slotOwners[slot] != id:
			row.Issue = "occupied_slot"
		case h.PartItemID != nil && row.Issue == "":
			row.Issue = bladeIssue(hosts[0], h)
		}
		if row.Issue == "" {
			if len(templates) == 0 {
				row.Issue = "missing_template"
			} else {
				row.Missing, row.Issue = missingPorts(row, templates, existing)
			}
		}
		switch row.Issue {
		case "":
			plan.CreateCount += len(row.Missing)
		case "missing_slot", "unknown_blade", "missing_template":
			plan.UnknownCount++
		default:
			plan.ConflictCount++
		}
		plan.Hosts = append(plan.Hosts, row)
	}
	if len(selected) != 0 {
		return plan, assetErr("VALIDATION_FAILED", "选择的宿主不在当前设备上")
	}
	for _, p := range current {
		if p.PartItemID == nil || len(byOwner[*p.PartItemID]) == 0 {
			continue
		}
		plan.Hosts = append(plan.Hosts, portHostPreview{HostID: *p.PartItemID, SlotKey: *p.SlotKey, Name: "历史安装", Missing: []domain.PortTemplate{}, Options: []domain.PortOption{}, Existing: len(byOwner[*p.PartItemID]), Issue: "installation_changed"})
		delete(byOwner, *p.PartItemID)
		plan.ConflictCount++
	}
	plan.ExistingCount = len(current)
	if !fresh {
		b, e := json.Marshal(struct {
			Plan    portPreview
			Current []domain.DevicePort
		}{plan, current})
		if e != nil {
			return plan, e
		}
		plan.PreviewHash = fmt.Sprintf("%x", sha256.Sum256(b))
	}
	return plan, nil
}

// Catalog lookups are cached for the lifetime of this device's transaction only.
type portCatalog struct {
	options map[uuid.UUID][]domain.PortOption
	cache   map[uuid.UUID]*domain.CatalogRevision
}

func loadPortCatalog(ctx context.Context, repo domain.PortRepository, hosts []domain.PortHost, fresh bool) (*portCatalog, error) {
	options := map[uuid.UUID][]domain.PortOption{}
	if !fresh {
		for _, part := range []bool{false, true} {
			var ids []uuid.UUID
			for _, h := range hosts {
				if (h.PartItemID != nil) == part {
					ids = append(ids, h.ModelID)
				}
			}
			rows, e := repo.Options(ctx, ids, part)
			if e != nil {
				return nil, e
			}
			for _, o := range rows {
				options[o.ModelID] = append(options[o.ModelID], o)
			}
		}
	}

	return &portCatalog{options: options, cache: map[uuid.UUID]*domain.CatalogRevision{}}, nil
}

// The purchased revision always wins. A legacy host without templates can be
// explicitly mapped once. Subsequent previews pin the revision already in use.
func (catalog *portCatalog) resolve(ctx context.Context, r domain.ReceivingRepositories, h domain.PortHost, row *portHostPreview, existing []domain.DevicePort, chosen uuid.UUID) ([]domain.PortTemplate, error) {
	revs := r.CatalogRevisions
	if h.PartItemID != nil {
		revs = r.ComponentRevisions
	}
	load := func(key uuid.UUID) (*domain.CatalogRevision, error) {
		if v := catalog.cache[key]; v != nil {
			return v, nil
		}
		v, e := revs.Get(ctx, key, false)
		if e != nil {
			return nil, e
		}
		catalog.cache[key] = v
		return v, nil
	}
	rev, e := load(h.RevisionID)
	if e != nil {
		return nil, e
	}
	originalCount := rev.Spec.Data().PortCount
	explicit := chosen != uuid.Nil
	if len(rev.PortTemplates.Data()) == 0 {
		if len(existing) > 0 {
			pinned := existing[0].DeviceRevisionID
			if h.PartItemID != nil {
				pinned = existing[0].PartRevisionID
			}
			if explicit && chosen != *pinned {
				return nil, assetErr("STATE_CONFLICT", "已有端口不能切换模板")
			}
			chosen = *pinned
		} else {
			row.Options = append(row.Options, catalog.options[h.ModelID]...)
			if explicit && !slices.ContainsFunc(row.Options, func(o domain.PortOption) bool { return o.ID == chosen }) {
				return nil, assetErr("VALIDATION_FAILED", "请选择同型号的已发布可用端口模板")
			}
		}
		if chosen != uuid.Nil {
			rev, e = load(chosen)
			if e != nil {
				return nil, e
			}
		}
	} else if explicit {
		return nil, assetErr("STATE_CONFLICT", "原版本已有端口模板，不能替换")
	}
	if rev.ModelID != h.ModelID || rev.State != "published" {
		return nil, assetErr("STATE_CONFLICT", "型号版本不匹配")
	}
	row.RevisionID = rev.ID
	row.RevisionNo = rev.RevisionNo
	row.RevisionVersion = rev.Version
	templates := rev.PortTemplates.Data()
	if h.PartItemID != nil && originalCount != nil && len(templates) > 0 && *originalCount != len(templates) {
		row.Issue = "port_count_conflict"
	}
	return templates, nil
}

func missingPorts(host portHostPreview, templates []domain.PortTemplate, existing []domain.DevicePort) ([]domain.PortTemplate, string) {
	byName := map[string]domain.DevicePort{}
	for _, p := range existing {
		byName[strings.ToLower(p.PortName)] = p
	}
	missing := []domain.PortTemplate{}
	for _, t := range templates {
		key := strings.ToLower(t.Name)
		p, ok := byName[key]
		if !ok {
			missing = append(missing, t)
			continue
		}
		delete(byName, key)
		if !samePort(host, t, p) {
			return []domain.PortTemplate{}, "port_conflict"
		}
	}
	if len(byName) > 0 {
		return []domain.PortTemplate{}, "port_conflict"
	}
	return missing, ""
}

func samePort(h portHostPreview, t domain.PortTemplate, p domain.DevicePort) bool {
	if h.AllocationID != nil {
		if p.AllocationID == nil || *p.AllocationID != *h.AllocationID || *p.SlotKey != h.SlotKey || *p.PartRevisionID != h.RevisionID {
			return false
		}
	} else if p.DeviceRevisionID == nil || *p.DeviceRevisionID != h.RevisionID {
		return false
	}
	if p.PortName != t.Name || p.Protocol != t.Protocol || p.ConnectorType != t.Connector || p.SpeedBps != t.SpeedMbps*1_000_000 || len(p.Terminations) != len(t.Channels) {
		return false
	}
	for i, c := range t.Channels {
		end := p.Terminations[i]
		if end.Channel != i+1 || end.Number != c.Number || (end.PortIndex == nil) != (c.Index == nil) || c.Index != nil && *c.Index != *end.PortIndex {
			return false
		}
	}
	return true
}

func createDevicePorts(ctx context.Context, r domain.ReceivingRepositories, plan portPreview, actor uuid.UUID, now time.Time, actionID uuid.UUID) (portResult, error) {
	result := portResult{DeviceID: plan.DeviceID, Skipped: plan.UnknownCount + plan.ConflictCount, PortIDs: []uuid.UUID{}}
	ports := make([]domain.DevicePort, 0, plan.CreateCount)
	for _, h := range plan.Hosts {
		if h.Issue != "" {
			continue
		}
		for _, t := range h.Missing {
			id, err := uuid.NewV7()
			if err != nil {
				return result, err
			}
			p := domain.DevicePort{ID: id, DeviceID: plan.DeviceID, PortName: t.Name, Protocol: t.Protocol, ConnectorType: t.Connector, SpeedBps: t.SpeedMbps * 1_000_000, ValidFrom: now, CreatedBy: actor, Version: 1}
			if h.AllocationID == nil {
				p.DeviceRevisionID = &h.RevisionID
			} else {
				p.PartRevisionID = &h.RevisionID
				p.PartItemID = &h.HostID
				p.AllocationID = h.AllocationID
				p.SlotKey = &h.SlotKey
			}
			for i, c := range t.Channels {
				endID, e := uuid.NewV7()
				if e != nil {
					return result, e
				}
				p.Terminations = append(p.Terminations, domain.PortTermination{ID: endID, DevicePortID: id, Channel: i + 1, Number: c.Number, PortIndex: c.Index})
			}
			ports = append(ports, p)
			result.PortIDs = append(result.PortIDs, p.ID)
			result.Terminations += len(p.Terminations)
		}
	}
	result.Created = len(ports)
	if err := r.Ports.Create(ctx, ports); err != nil {
		return result, err
	}
	if len(ports) == 0 && actionID == uuid.Nil {
		return result, nil
	}
	installs, err := r.Ports.Installations(ctx, plan.DeviceID)
	if err != nil {
		return result, err
	}
	for _, a := range installs {
		if a.Kind == "optical_module" && a.PortID == nil && (actionID == uuid.Nil || a.StartActionID == actionID) {
			active, e := r.Ports.Active(ctx, plan.DeviceID)
			if e != nil {
				return result, e
			}
			return result, linkPortModules(ctx, r.Ports, plan.DeviceID, installs, active, now, actionID, result.PortIDs)
		}
	}
	return result, nil
}
