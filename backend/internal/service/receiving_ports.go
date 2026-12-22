package service

import (
	"fmt"
	"slices"
	"strings"
	"unicode"

	"infranexus/internal/domain"
)

func portLabel(s string) bool {
	return len(s) > 0 && len(s) <= 64 && s == strings.TrimSpace(s) && strings.IndexFunc(s, unicode.IsControl) < 0
}

func validatePortTemplates(ports []domain.PortTemplate, kind string, component bool, spec domain.AssetSpec) error {
	if len(ports) == 0 {
		return nil
	}
	if component && !slices.Contains([]string{"nic", "hba", "controller", "other"}, kind) {
		return assetErr("VALIDATION_FAILED", "该组件类型不能配置端口")
	}
	if len(ports) > 1024 {
		return assetErr("LIMIT_EXCEEDED", "每个版本最多配置 1024 个端口")
	}
	if component && spec.PortCount != nil && *spec.PortCount != len(ports) {
		return assetErr("VALIDATION_FAILED", "物理端口数与组件规格不符")
	}
	names, numbers, indices := map[string]bool{}, map[string]bool{}, map[int]bool{}
	for i, p := range ports {
		invalid := func(message string) error {
			return assetErr("VALIDATION_FAILED", fmt.Sprintf("端口模板第 %d 行%s", i+1, message))
		}
		name := strings.ToLower(p.Name)
		if !portLabel(p.Name) || names[name] {
			return invalid("名称无效或重复")
		}
		names[name] = true
		if !portLabel(p.Connector) || !portLabel(p.Protocol) || p.SpeedMbps < 1 || p.SpeedMbps > 1_000_000_000 {
			return invalid("协议、连接器或通道速率无效")
		}
		if len(p.Channels) < 1 || len(p.Channels) > 64 {
			return invalid("应包含 1 至 64 个逻辑通道")
		}
		for _, c := range p.Channels {
			number := strings.ToLower(c.Number)
			if !portLabel(c.Number) || numbers[number] {
				return invalid("通道编号无效或重复")
			}
			numbers[number] = true
			if c.Index != nil {
				if *c.Index < 0 || *c.Index > 2147483647 || indices[*c.Index] {
					return invalid("Index 无效或重复")
				}
				indices[*c.Index] = true
			}
		}
	}
	return nil
}
