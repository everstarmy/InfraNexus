package service

import (
	"math"
	"sort"
	"strconv"
	"time"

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
				return strconv.FormatInt(*v, 10) + " Mbps"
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

func monitoringPlan(category string) *equipmentMonitoring {
	metric := func(key, label, unit, scope string) equipmentMetric {
		return equipmentMetric{Key: key, Label: label, Unit: unit, Scope: scope, Readings: []equipmentReading{}}
	}
	plan := equipmentMonitoring{Status: "not_connected"}
	switch category {
	case "server":
		plan.PlannedSource = "Redfish"
		plan.Metrics = []equipmentMetric{metric("inlet_temperature", "进风温度", "°C", "sensor"), metric("system_power", "整机功耗", "W", "device"), metric("fan_speed", "风扇转速", "RPM", "fan")}
	case "fc_switch":
		plan.PlannedSource = "光纤交换机只读接口或 SNMP"
		plan.Metrics = []equipmentMetric{metric("online_ports", "在线 FC 端口", "口", "device"), metric("port_rx_rate", "端口接收速率", "Mbps", "port"), metric("port_crc_errors", "端口 CRC 错误累计", "次", "port")}
	case "storage":
		plan.PlannedSource = "阵列只读管理接口"
		plan.Metrics = []equipmentMetric{metric("pool_free_bytes", "存储池可用容量", "B", "pool"), metric("array_iops", "阵列 IOPS", "IOPS", "array"), metric("io_latency", "I/O 平均时延", "ms", "array")}
	default:
		return nil
	}
	return &plan
}
