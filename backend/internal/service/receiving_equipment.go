package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
)

// Counts refer only to currently installed components. Missing specifications
// make the corresponding total unknown even if other components have values.
type equipmentFact struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Value *int64 `json:"value"`
	Unit  string `json:"unit"`
}
type equipmentBreakdown struct {
	Label    string `json:"label"`
	Quantity int    `json:"quantity"`
}
type equipmentInventory struct {
	Facts          []equipmentFact      `json:"facts"`
	BreakdownTitle string               `json:"breakdown_title"`
	Breakdown      []equipmentBreakdown `json:"breakdown"`
}
type equipmentReading struct {
	Subject    string    `json:"subject"`
	Value      float64   `json:"value"`
	ObservedAt time.Time `json:"observed_at"`
	Source     string    `json:"source"`
}
type equipmentMetric struct {
	Key      string             `json:"key"`
	Label    string             `json:"label"`
	Unit     string             `json:"unit"`
	Scope    string             `json:"scope"`
	Readings []equipmentReading `json:"readings"`
}
type equipmentMonitoring struct {
	Status        string            `json:"status"`
	PlannedSource string            `json:"planned_source"`
	Metrics       []equipmentMetric `json:"metrics"`
}

func installedTotal(groups []domain.HardwareGroup, kind string, field func(domain.AssetSpec) *int64) *int64 {
	var total int64
	found := false
	for _, group := range groups {
		if group.Kind != kind {
			continue
		}
		value := field(group.Spec.Data())
		if value == nil || *value < 0 || group.Quantity <= 0 || *value > (math.MaxInt64-total)/int64(group.Quantity) {
			return nil
		}
		total += *value * int64(group.Quantity)
		found = true
	}
	if !found {
		return nil
	}
	return &total
}

func integerSpec(v *int) *int64 {
	if v == nil {
		return nil
	}
	n := int64(*v)
	return &n
}

func equipmentConfiguration(info domain.DeviceLedgerInfo) *equipmentInventory {
	groups := info.Hardware
	var facts []equipmentFact
	var kind, title string
	var classify func(domain.HardwareGroup) string
	count := func(key, label, kind, unit string, field func(domain.AssetSpec) *int64) equipmentFact {
		return equipmentFact{key, label, installedTotal(groups, kind, field), unit}
	}
	switch info.Category {
	case "server":
		ports := func(s domain.AssetSpec) *int64 { return integerSpec(s.PortCount) }
		facts = []equipmentFact{
			count("cpu_cores", "物理核心", "cpu", "核", func(s domain.AssetSpec) *int64 { return integerSpec(s.Cores) }),
			count("cpu_threads", "硬件线程", "cpu", "线程", func(s domain.AssetSpec) *int64 { return integerSpec(s.Threads) }),
			count("nic_ports", "网卡物理端口", "nic", "口", ports), count("hba_ports", "HBA 物理端口", "hba", "口", ports)}
		kind, title = "memory", "内存条按代际分布"
		classify = func(g domain.HardwareGroup) string {
			if v := g.Spec.Data().MemoryGeneration; v != nil {
				return *v
			}
			return ""
		}
	case "storage":
		facts = []equipmentFact{count("disk_raw_bytes", "在位磁盘原始容量", "disk", "B", func(s domain.AssetSpec) *int64 { return s.CapacityBytes }),
			count("controller_cache_bytes", "控制器标称缓存合计", "controller", "B", func(s domain.AssetSpec) *int64 { return s.CacheBytes })}
		kind, title = "disk", "在位硬盘按介质分布"
		classify = func(g domain.HardwareGroup) string {
			if v := g.Spec.Data().MediaType; v != nil {
				return *v
			}
			return ""
		}
	case "fc_switch":
		unit := func(domain.AssetSpec) *int64 { n := int64(1); return &n }
		facts = []equipmentFact{count("optical_modules", "在位光模块", "optical_module", "个", unit), count("power_supplies", "在位电源", "power_supply", "个", unit), count("fans", "在位风扇", "fan", "个", unit)}
		kind, title = "optical_module", "光模块按标称速率分布"
		classify = func(g domain.HardwareGroup) string {
			if v := g.Spec.Data().SpeedMbps; v != nil {
				return strconv.FormatFloat(float64(*v)/1000, 'f', -1, 64) + " Gbps"
			}
			return ""
		}
	default:
		return nil
	}
	counts := map[string]int{}
	for _, g := range groups {
		if g.Kind == kind {
			label := classify(g)
			if label == "" {
				label = "规格未登记"
			}
			counts[label] += g.Quantity
		}
	}
	breakdown := make([]equipmentBreakdown, 0, len(counts))
	for label, n := range counts {
		breakdown = append(breakdown, equipmentBreakdown{label, n})
	}
	sort.Slice(breakdown, func(i, j int) bool { return breakdown[i].Label < breakdown[j].Label })
	return &equipmentInventory{facts, title, breakdown}
}

func equipmentMetricFor(key, label, unit, scope string) equipmentMetric {
	return equipmentMetric{Key: key, Label: label, Unit: unit, Scope: scope, Readings: []equipmentReading{}}
}
func monitoringPlan(category string) *equipmentMonitoring {
	metric := equipmentMetricFor

	plan := equipmentMonitoring{Status: "not_connected"}
	switch category {
	case "server":
		plan.PlannedSource = "Redfish"
		plan.Metrics = []equipmentMetric{metric("inlet_temperature", "进风温度", "°C", "sensor"), metric("system_power", "整机功耗", "W", "device"), metric("fan_speed", "风扇转速", "RPM", "fan")}
	case "fc_switch":
		plan.PlannedSource = "Brocade FOS 只读接口"
		plan.Metrics = []equipmentMetric{metric("online_ports", "在线 FC 端口", "口", "device"), metric("port_rx_rate", "端口接收速率", "Mbps", "port"), metric("port_crc_errors", "端口 CRC 错误累计", "次", "port")}
	case "storage":
		plan.PlannedSource = "阵列只读管理接口"
		plan.Metrics = []equipmentMetric{metric("pool_free_bytes", "存储池可用容量", "B", "pool"), metric("array_iops", "阵列 IOPS", "IOPS", "array"), metric("io_latency", "I/O 平均时延", "ms", "array")}
	default:
		return nil
	}
	return &plan
}

func monitoringWithObservation(category string, obs *domain.EquipmentObservation) *equipmentMonitoring {
	plan := monitoringPlan(category)
	if plan == nil || obs == nil || obs.Metrics == nil || len(*obs.Metrics) == 0 {
		return plan
	}
	if category == "server" && obs.Source == "h3c.redfish" {
		plan.Metrics = append(plan.Metrics, equipmentMetricFor("temperature", "温度传感器", "°C", "sensor"))
	}
	byKey := make(map[string][]equipmentReading)
	for _, m := range *obs.Metrics {
		observedAt := obs.ObservedAt
		if sampled, ok := obs.SampleTimes[domain.Performance]; ok {
			observedAt = sampled
		}
		if m.ObservedAt != nil && !m.ObservedAt.IsZero() {
			observedAt = *m.ObservedAt
		}
		byKey[m.Key] = append(byKey[m.Key], equipmentReading{
			Subject:    m.Subject,
			Value:      m.Value,
			ObservedAt: observedAt,
			Source:     obs.Source,
		})
	}
	connected := false
	for i := range plan.Metrics {
		if readings, ok := byKey[plan.Metrics[i].Key]; ok && len(readings) > 0 {
			plan.Metrics[i].Readings = readings
			connected = true
		}
	}
	if connected {
		plan.Status = "connected"
	}
	return plan
}

func alertFingerprint(a domain.EquipmentAlert) string {
	keyPart := strings.TrimSpace(a.Message)
	if code := strings.TrimSpace(a.Code); code != "" {
		keyPart = code
	}
	sum := sha256.Sum256([]byte(strings.TrimSpace(a.Level) + "\x00" + strings.TrimSpace(a.Subject) + "\x00" + keyPart))
	return hex.EncodeToString(sum[:])[:24]
}

func enrichObservation(obs *domain.EquipmentObservation, handlings []domain.EquipmentAlertHandling) (*domain.EquipmentObservation, []domain.EquipmentAlertHandling) {
	byFP := make(map[string]domain.EquipmentAlertHandling, len(handlings))
	for _, h := range handlings {
		byFP[h.Fingerprint] = h
	}
	activeFPs := make(map[string]bool)
	var out *domain.EquipmentObservation
	if obs != nil {
		cloned := *obs
		if obs.Alerts != nil {
			alerts := make([]domain.EquipmentAlert, len(*obs.Alerts))
			for i, a := range *obs.Alerts {
				fp := strings.TrimSpace(a.Fingerprint)
				if fp == "" {
					fp = alertFingerprint(a)
				}
				a.Fingerprint = fp
				activeFPs[fp] = true
				if h, ok := byFP[fp]; ok {
					hc := h
					a.Handling = &hc
				}
				alerts[i] = a
			}
			cloned.Alerts = &alerts
		}
		out = &cloned
	}
	var history []domain.EquipmentAlertHandling
	for _, h := range handlings {
		if !activeFPs[h.Fingerprint] {
			history = append(history, h)
		}
	}
	return out, history
}

func alertIsHandled(status string) bool {
	return status == "resolved" || status == "suppressed"
}

func buildObservationSummary(obs *domain.EquipmentObservation, handlings []domain.EquipmentAlertHandling) *domain.ObservationSummary {
	if obs == nil && len(handlings) == 0 {
		return nil
	}
	if obs == nil {
		summary := &domain.ObservationSummary{Health: "unknown"}
		for _, h := range handlings {
			if !alertIsHandled(h.Status) {
				summary.ActiveAlertCount++
				summary.UnhandledAlertCount++
				if h.Level == "critical" {
					summary.CriticalAlertCount++
				}
			}
		}
		return summary
	}
	byFP := make(map[string]domain.EquipmentAlertHandling, len(handlings))
	for _, h := range handlings {
		byFP[h.Fingerprint] = h
	}
	observedAt := obs.ObservedAt
	summary := &domain.ObservationSummary{
		ObservedAt: &observedAt,
		Source:     obs.Source,
		Health:     obs.Health,
	}
	if obs.LogicalConfig != nil {
		summary.LogicalObjectCount = len(*obs.LogicalConfig)
	}
	if obs.Alerts != nil {
		summary.ActiveAlertCount = len(*obs.Alerts)
		for _, a := range *obs.Alerts {
			fp := strings.TrimSpace(a.Fingerprint)
			if fp == "" {
				fp = alertFingerprint(a)
			}
			if h, ok := byFP[fp]; !ok || !alertIsHandled(h.Status) {
				summary.UnhandledAlertCount++
			}
			if a.Level == "critical" {
				summary.CriticalAlertCount++
			}
		}
	}
	return summary
}

type equipmentAlertHandleInput struct {
	Fingerprint string     `json:"fingerprint,omitempty"`
	Level       string     `json:"level,omitempty"`
	Subject     string     `json:"subject,omitempty"`
	Message     string     `json:"message,omitempty"`
	Status      string     `json:"status"`
	Note        string     `json:"note"`
	WorkOrderID *uuid.UUID `json:"work_order_id,omitempty"`
}

func handleEquipmentAlert(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	in, err := assetDecode[equipmentAlertHandleInput](c.Body)
	if err != nil {
		return nil, err
	}
	if !slices.Contains([]string{"open", "acknowledged", "in_progress", "resolved", "suppressed"}, in.Status) {
		return nil, assetErr("VALIDATION_FAILED", "告警处理状态无效")
	}
	note := strings.TrimSpace(in.Note)
	if utf8.RuneCountInString(note) > 1024 {
		return nil, assetErr("VALIDATION_FAILED", "处理说明不能超过 1024 个字符")
	}
	obs, err := r.DeviceLedger.Observation(ctx, c.ID)
	if err != nil {
		return nil, err
	}
	handlings, err := r.DeviceLedger.ListAlertHandlings(ctx, c.ID)
	if err != nil {
		return nil, err
	}
	byFP := make(map[string]domain.EquipmentAlertHandling, len(handlings))
	for _, h := range handlings {
		byFP[h.Fingerprint] = h
	}
	fp := strings.TrimSpace(in.Fingerprint)
	var level, subject, message string
	matched := false
	if fp != "" && obs != nil && obs.Alerts != nil {
		for _, a := range *obs.Alerts {
			afp := strings.TrimSpace(a.Fingerprint)
			if afp == "" {
				afp = alertFingerprint(a)
			}
			if afp == fp {
				level, subject, message = a.Level, a.Subject, a.Message
				matched = true
				break
			}
		}
	}
	if !matched && fp != "" {
		if existing, ok := byFP[fp]; ok {
			level, subject, message = existing.Level, existing.Subject, existing.Message
			matched = true
		}
	}
	if !matched && fp == "" && slices.Contains([]string{"critical", "warning", "info"}, in.Level) && strings.TrimSpace(in.Message) != "" {
		level = in.Level
		subject = strings.TrimSpace(in.Subject)
		message = strings.TrimSpace(in.Message)
		fp = alertFingerprint(domain.EquipmentAlert{Level: level, Subject: subject, Message: message})
		matched = true
	}
	if !matched {
		return nil, assetErr("VALIDATION_FAILED", "未找到对应的告警记录，或告警信息不完整")
	}
	actorName, err := r.DeviceLedger.ActorDisplayName(ctx, c.ActorID)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	var history []domain.EquipmentAlertHistoryEntry
	if existing, ok := byFP[fp]; ok {
		history = append(history, existing.History...)
	}
	history = append(history, domain.EquipmentAlertHistoryEntry{
		Status:      in.Status,
		Note:        note,
		WorkOrderID: in.WorkOrderID,
		ActorID:     c.ActorID,
		ActorName:   actorName,
		At:          now,
	})
	rec := domain.EquipmentAlertHandling{
		DeviceID:      c.ID,
		Fingerprint:   fp,
		Level:         level,
		Subject:       subject,
		Message:       message,
		Status:        in.Status,
		Note:          note,
		WorkOrderID:   in.WorkOrderID,
		HandledBy:     c.ActorID,
		HandledByName: actorName,
		HandledAt:     now,
		UpdatedAt:     now,
		History:       datatypes.NewJSONSlice(history),
	}
	return r.DeviceLedger.UpsertAlertHandling(ctx, rec)
}

type observationReceipt struct {
	ObservedAt time.Time `json:"observed_at"`
}

func storeEquipmentObservation(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	if len(c.Body) > 1024*1024 {
		return nil, assetErr("LIMIT_EXCEEDED", "采集快照超过 1 MiB")
	}
	v, err := assetDecode[domain.EquipmentObservation](c.Body)
	if err != nil {
		return nil, err
	}
	info, err := r.DeviceLedger.Info(ctx, []uuid.UUID{c.ID})
	if err != nil {
		return nil, err
	}
	if err = validateObservation(v, info[c.ID].Category); err != nil {
		return nil, err
	}
	stored, err := r.DeviceLedger.StoreObservation(ctx, c.ID, v)
	if err != nil {
		return nil, err
	}
	if !stored {
		return nil, assetErr("RESOURCE_CONFLICT", "该设备已存在相同或更新采集时间的快照")
	}
	return observationReceipt{v.ObservedAt}, nil
}

func validateObservation(v domain.EquipmentObservation, category string) error {
	if !slices.Contains([]string{"server", "fc_switch", "storage"}, category) || v.ObservedAt.IsZero() || v.ObservedAt.After(time.Now()) || strings.TrimSpace(v.Source) == "" || !slices.Contains([]string{"healthy", "degraded", "critical", "offline", "unknown"}, v.Health) {
		return assetErr("VALIDATION_FAILED", "请提供有效的设备类型、采集时间、来源和运行状态")
	}
	if v.Alerts != nil {
		for _, alert := range *v.Alerts {
			if !slices.Contains([]string{"critical", "warning", "info"}, alert.Level) || strings.TrimSpace(alert.Message) == "" {
				return assetErr("VALIDATION_FAILED", "告警级别或消息无效")
			}
		}
	}
	if v.LogicalConfig != nil {
		if category == "fc_switch" {
			if err := validateSAN(*v.LogicalConfig, false); err != nil {
				return err
			}
		} else if category == "server" {
			for _, obj := range *v.LogicalConfig {
				if obj.Kind != "raid_volume" || strings.TrimSpace(obj.Name) == "" || len(obj.Members) == 0 {
					return assetErr("VALIDATION_FAILED", "服务器逻辑盘缺少有效成员")
				}
			}
		} else {
			for _, obj := range *v.LogicalConfig {
				if !slices.Contains([]string{"pool", "volume", "host", "host_group", "lun_group", "fc_port", "mapping"}, obj.Kind) || strings.TrimSpace(obj.Name) == "" {
					return assetErr("VALIDATION_FAILED", "逻辑对象类型或名称无效")
				}
			}
		}
	}
	if v.Metrics != nil {
		for _, m := range *v.Metrics {
			if strings.TrimSpace(m.Key) == "" || math.IsNaN(m.Value) || math.IsInf(m.Value, 0) {
				return assetErr("VALIDATION_FAILED", "采集指标键或数值无效")
			}
		}
	}
	return nil
}
