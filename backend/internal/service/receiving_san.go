package service

import (
	"context"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type sanInput struct {
	ExpectedVersion *int64                 `json:"expected_version"`
	Objects         []domain.LogicalObject `json:"objects"`
}

func saveSAN(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	if len(c.Body) > 1<<20 {
		return nil, assetErr("LIMIT_EXCEEDED", "SAN 台账超过 1 MiB")
	}
	in, err := assetDecode[sanInput](c.Body)
	if err != nil {
		return nil, err
	}
	if in.ExpectedVersion == nil || *in.ExpectedVersion < 0 || *in.ExpectedVersion == math.MaxInt64 || in.Objects == nil {
		return nil, assetErr("VALIDATION_FAILED", "请提供台账版本与对象列表")
	}
	info, err := r.DeviceLedger.Info(ctx, []uuid.UUID{c.ID})
	if err != nil {
		return nil, err
	}
	if info[c.ID].Category != "fc_switch" {
		return nil, assetErr("VALIDATION_FAILED", "仅光纤交换机可登记 SAN 台账")
	}
	if err = validateSAN(in.Objects, true); err != nil {
		return nil, err
	}
	v := domain.SANLedger{Version: *in.ExpectedVersion + 1, UpdatedAt: time.Now().UTC(), UpdatedBy: c.ActorID, Objects: in.Objects}
	ok, err := r.DeviceLedger.SaveSAN(ctx, c.ID, v)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, assetErr("RESOURCE_CONFLICT", "SAN 台账已更新，请刷新后重新核对")
	}
	return v, nil
}

var (
	sanWWPN        = regexp.MustCompile(`(?i)^([a-f0-9]{16}|([a-f0-9]{2}:){7}[a-f0-9]{2}|([a-f0-9]{2}-){7}[a-f0-9]{2})$`)
	sanPort        = regexp.MustCompile(`^([1-9][0-9]?/)?(0|[1-9][0-9]{0,2})$`)
	sanDomainIndex = regexp.MustCompile(`^[0-9]{1,3},[0-9]{1,6}$`)
)

func sanID(s string) string {
	return strings.ToLower(strings.NewReplacer(":", "", "-", "").Replace(s))
}
func sanMember(s string) bool { return sanWWPN.MatchString(s) || sanDomainIndex.MatchString(s) }

func validateSAN(rows []domain.LogicalObject, manual bool) error {
	invalid := func(message string) error { return assetErr("VALIDATION_FAILED", message) }
	type key struct {
		fabric     string
		fid        int
		kind, name string
	}
	seen := map[key]bool{}
	required := map[key]bool{}
	for i := range rows {
		o := &rows[i]
		o.Name = strings.TrimSpace(o.Name)
		o.Context = strings.TrimSpace(o.Context)
		if o.Name == "" || manual && o.Context == "" {
			return invalid("请填写名称和 Fabric 标识")
		}
		fid := 0
		if o.FID != nil {
			fid = *o.FID
			if fid < 1 || fid > 128 {
				return invalid("FID 应为 1 到 128")
			}
		}
		k := key{o.Context, fid, o.Kind, o.Name}
		a := o.Attributes
		for j, m := range o.Members {
			m = strings.TrimSpace(m)
			if m == "" {
				return invalid("成员不能为空")
			}
			o.Members[j] = m
		}
		if manual && (o.Kind == "zone" || o.Kind == "alias" || o.Kind == "defined_config" || o.Kind == "active_config" || o.Kind == "effective_zone") {
			if len(o.Members) == 0 || strings.ContainsAny(o.Name, " ;；=\n\t") {
				return invalid("配置名称不能包含分隔符，成员不能为空")
			}
			unique := map[string]bool{}
			for _, m := range o.Members {
				if sanWWPN.MatchString(m) {
					m = sanID(m)
				}
				if unique[m] {
					return invalid("同一配置的成员重复：" + m)
				}
				unique[m] = true
			}
		}
		switch o.Kind {
		case "fabric":
		case "zone":
			for _, m := range o.Members {
				if !sanMember(m) {
					required[key{o.Context, fid, "alias", m}] = true
				}
			}
		case "defined_config":
			for _, m := range o.Members {
				required[key{o.Context, fid, "zone", m}] = true
			}
		case "active_config":
			k.name = ""
			for _, name := range o.Members {
				required[key{o.Context, fid, "effective_zone", name}] = true
			}
		case "alias", "effective_zone":
			for _, m := range o.Members {
				if !sanMember(m) {
					return invalid("Alias 和生效 Zone 成员必须为 WWPN 或 Domain,Index")
				}
			}
		case "port":
			if manual {
				if !sanPort.MatchString(o.Name) {
					return invalid("端口请填写数字或 Slot/Port")
				}
				k = key{kind: "port", name: o.Name}
				for _, field := range []string{"index", "domain"} {
					if s := a[field]; s != "" {
						n, err := strconv.Atoi(s)
						if err != nil || n < 0 || n > 999999 || field == "domain" && (n < 1 || n > 239) {
							return invalid("请核对 Domain 和 Index")
						}
						a[field] = strconv.Itoa(n)
						if field == "index" {
							index := key{o.Context, fid, "index", a[field]}
							if seen[index] {
								return invalid("同一 Fabric 和 FID 内 Index 重复")
							}
							seen[index] = true
						}
					}
				}
			}
		case "endpoint":
			if !sanWWPN.MatchString(o.Name) || (a["role"] != "initiator" && a["role"] != "target" && a["role"] != "unknown") {
				return invalid("请核对端点 WWPN 和角色")
			}
			k.name = sanID(o.Name)
			seen[key{o.Context, fid, a["role"], k.name}] = true
			if a["port"] != "" {
				required[key{o.Context, fid, "port", a["port"]}] = true
			}
		case "mapping":
			if len(o.Members) != 2 || !sanWWPN.MatchString(o.Members[0]) || !sanWWPN.MatchString(o.Members[1]) || sanID(o.Members[0]) == sanID(o.Members[1]) {
				return invalid("映射需提供不同的主机和存储 WWPN")
			}
			required[key{o.Context, fid, "initiator", sanID(o.Members[0])}] = true
			required[key{o.Context, fid, "target", sanID(o.Members[1])}] = true
			k.name = sanID(o.Members[0]) + sanID(o.Members[1]) + o.Name
		default:
			return invalid("不支持的 Brocade 逻辑对象类型")
		}
		if seen[k] {
			return invalid("同一范围内存在重复对象、端口或多个 Active Config")
		}
		seen[k] = true
		if o.Kind == "port" {
			seen[key{o.Context, fid, "port", o.Name}] = true
		}
	}
	if manual {
		for k := range seen {
			if k.kind == "effective_zone" && !required[k] {
				return invalid("生效 Zone 必须属于当前 Active Config")
			}
		}
		for k := range required {
			if !seen[k] {
				return invalid("同一 Fabric 和 FID 下缺少被引用的 " + k.kind + " " + k.name + "，请先登记或解除引用")
			}
		}
	}
	return nil
}
