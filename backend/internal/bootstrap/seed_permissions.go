package bootstrap

import (
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type permSeed struct {
	Code     string
	Name     string
	Type     domain.PermissionType
	Path     string
	Method   string
	Icon     string
	Children []permSeed
}

const apiPrefix = "/api/v1"

func apiPerm(method, path, name string) permSeed {
	full := apiPrefix + path
	return permSeed{Code: domain.APIPermissionCode(method, full), Name: name, Type: domain.PermTypeAPI, Path: full, Method: method}
}

func buttonPerm(code, name string, apis ...permSeed) permSeed {
	return permSeed{Code: code, Name: name, Type: domain.PermTypeButton, Children: apis}
}

func menuPerm(code, name, path, icon string, children ...permSeed) permSeed {
	return permSeed{Code: code, Name: name, Type: domain.PermTypeMenu, Path: path, Icon: icon, Children: children}
}

var permissionSeeds = append([]permSeed{
	menuPerm("dashboard", "仪表盘", "/dashboard", "LayoutDashboard",
		apiPerm("GET", "/dashboard/overview", "查看概览指标"),
	),
	menuPerm("collection", "采集管理", "", "Activity",
		menuPerm("collection:overview", "采集运维工作台", "/collection/overview", "Activity", apiPerm("GET", "/collection/overview", "查看采集运维统计与任务")),
		menuPerm("collection:operations", "卫星运维", "/collection/operations", "Activity",
			apiPerm("GET", "/collection/operations", "查看运维记录"),
			buttonPerm("collection:operations:manage", "执行运维", apiPerm("POST", "/collection/operations", "执行运维")),
			buttonPerm("collection:operations:publish", "上传签名版本", apiPerm("POST", "/collection/operations/releases", "上传签名版本"))),
		menuPerm("collection:forward", "通知通道", "/collection/forward", "Activity",
			apiPerm("GET", "/collection/forward", "查看通知回执"),
			buttonPerm("collection:forward:manage", "管理通道", apiPerm("POST", "/collection/forward", "管理通知通道"))),
		menuPerm("collection:alert-policy", "告警策略", "/collection/alert-policy", "Activity",
			apiPerm("GET", "/collection/alert-policy", "查看告警策略"),
			buttonPerm("collection:alert-policy:manage", "发布告警策略", apiPerm("PUT", "/collection/alert-policy", "发布告警策略"))),
		menuPerm("collection:incidents", "采集告警", "/collection/incidents", "Activity",
			apiPerm("GET", "/collection/incidents", "查看采集告警"),
			buttonPerm("collection:incidents:notify", "接收站内告警"),
			buttonPerm("collection:incidents:manage", "处置告警", apiPerm("POST", "/collection/incidents/:id/actions", "处置告警"))),
		menuPerm("collection:snmp", "SNMP 接收", "/collection/snmp", "Activity",
			apiPerm("GET", "/collection/snmp/catalog", "查看解析版本"),
			apiPerm("GET", "/collection/snmp/records", "查看接收记录"),
			apiPerm("POST", "/collection/snmp/trial", "历史试算"),
			buttonPerm("collection:snmp:publish", "发布SNMP 接收策略", apiPerm("POST", "/collection/snmp/publish", "发布接收及解析策略")),
		),
		menuPerm("collection:syslog", "Syslog 日志", "/collection/syslog", "Activity",
			apiPerm("GET", "/collection/syslog/catalog", "查看解析版本"),
			apiPerm("GET", "/collection/syslog/records", "查看接收记录"),
			apiPerm("POST", "/collection/syslog/trial", "历史试算"),
			buttonPerm("collection:syslog:publish", "发布Syslog 日志策略", apiPerm("POST", "/collection/syslog/publish", "发布接收及解析策略")),
		),
		menuPerm("collection:satellites", "卫星节点", "/collection/satellites", "Satellite",
			apiPerm("GET", "/collection/satellites", "查询卫星节点"),
			buttonPerm("collection:approve", "卫星准入审批", apiPerm("POST", "/collection/satellites/:id/approve", "批准卫星"), apiPerm("POST", "/collection/satellites/:id/reject", "拒绝卫星")),
			buttonPerm("collection:revoke", "吊销卫星", apiPerm("POST", "/collection/satellites/:id/revoke", "吊销卫星证书"))),
		buttonPerm("collection:hardware-history", "查看硬件履历", apiPerm("GET", "/collection/hardware-history/:id", "查询采购、验收、装机和观测")),
		buttonPerm("collection:hardware-review", "核查硬件差异", apiPerm("POST", "/collection/hardware-history/:id/review", "登记核查结论与工单")),
		buttonPerm("collection:config-history", "查看业务配置历史", apiPerm("GET", "/collection/config-history/:id", "读取自动留版的业务配置")),
		buttonPerm("collection:history", "查看性能历史", apiPerm("GET", "/collection/metrics/:id", "查询设备性能曲线")),
		buttonPerm("collection:test", "只读连接测试", apiPerm("POST", "/collection/test", "验证管理入口身份")),
		buttonPerm("collection:run", "立即采集与查询本人任务", apiPerm("POST", "/collection/tasks", "发起立即采集"), apiPerm("GET", "/collection/tasks/:id", "查询本人采集进度")),
		buttonPerm("collection:policy", "管理采集策略", apiPerm("GET", "/collection/policies", "读取采集策略"), apiPerm("PUT", "/collection/policies", "保存采集策略")),
		buttonPerm("collection:read", "查看采集配置", apiPerm("POST", "/collection/devices/query", "查询设备采集配置")),
		buttonPerm("collection:configure", "配置采集与使用凭据", apiPerm("GET", "/collection/catalog", "查看节点和可用凭据"), apiPerm("POST", "/collection/devices/preview", "预览采集变更"), apiPerm("POST", "/collection/devices/apply", "提交采集变更")),
		buttonPerm("collection:models", "关联采集适配器", apiPerm("PUT", "/collection/model", "关联型号与采集适配器")),
		buttonPerm("collection:credentials", "管理采集凭据", apiPerm("GET", "/collection/credentials", "查看凭据列表"), apiPerm("POST", "/collection/credentials", "新增采集凭据"), apiPerm("POST", "/collection/credentials/:id/rotate", "轮换采集凭据"), apiPerm("POST", "/collection/credentials/:id/revoke", "撤销采集凭据")),
	),
	menuPerm("org", "组织与人员", "", "Building2",
		menuPerm("users", "用户管理", "/users", "Users",
			apiPerm("GET", "/users", "查询用户列表"),
			apiPerm("GET", "/users/stats", "查看用户统计"),
			apiPerm("GET", "/users/:id", "查看用户详情"),
			buttonPerm("users:create", "新建用户", apiPerm("POST", "/users", "创建用户")),
			buttonPerm("users:update", "编辑用户", apiPerm("PUT", "/users/:id", "更新用户资料")),
			buttonPerm("users:delete", "删除用户", apiPerm("DELETE", "/users/:id", "删除用户")),
			buttonPerm("users:status", "启停用户", apiPerm("PATCH", "/users/:id/status", "切换用户状态"), apiPerm("POST", "/users/batch-status/preview", "预检批量启停"), apiPerm("POST", "/users/batch-status", "批量启停用户")),
			buttonPerm("users:export", "导出用户", apiPerm("POST", "/users/export", "导出用户数据")),
			buttonPerm("users:reset-password", "重置密码", apiPerm("POST", "/users/:id/reset-password", "重置用户密码")),
			buttonPerm("users:assign-roles", "分配角色",
				apiPerm("PUT", "/users/:id/roles", "更新用户角色"),
				apiPerm("POST", "/users/batch-assign-roles", "批量分配角色"),
			),
			buttonPerm("users:move", "人员调岗",
				apiPerm("POST", "/users/batch-move-department", "批量调整部门"),
				apiPerm("PUT", "/users/:id/department", "调整用户部门"),
			),
		),
		menuPerm("departments", "部门管理", "/departments", "Network",
			apiPerm("GET", "/departments/tree", "查询部门树"),
			apiPerm("GET", "/departments/:id", "查看部门详情"),
			buttonPerm("departments:create", "新建部门", apiPerm("POST", "/departments", "创建部门")),
			buttonPerm("departments:update", "编辑部门",
				apiPerm("PUT", "/departments/:id", "更新部门"),
				apiPerm("POST", "/departments/:id/move", "移动部门"),
				apiPerm("PUT", "/departments/reorder", "调整部门排序"),
			),
			buttonPerm("departments:delete", "删除部门", apiPerm("DELETE", "/departments/:id", "删除部门")),
		),
	),
	menuPerm("access", "权限中心", "", "ShieldCheck",
		menuPerm("roles", "角色管理", "/roles", "ShieldCheck",
			apiPerm("GET", "/roles", "查询角色列表"),
			apiPerm("GET", "/roles/:id", "查看角色详情"),
			buttonPerm("roles:create", "新建角色", apiPerm("POST", "/roles", "创建角色")),
			buttonPerm("roles:update", "编辑角色", apiPerm("PUT", "/roles/:id", "更新角色"), apiPerm("PATCH", "/roles/:id/status", "切换角色状态")),
			buttonPerm("roles:delete", "删除角色", apiPerm("DELETE", "/roles/:id", "删除角色")),
			buttonPerm("roles:assign", "分配权限",
				apiPerm("GET", "/roles/permission-tree", "读取可分配权限树"),
				apiPerm("POST", "/roles/:id/permissions", "分配角色权限"),
			),
		),
		menuPerm("permissions", "权限清单", "/permissions", "KeyRound",
			apiPerm("GET", "/permissions", "查询权限树"),
			apiPerm("GET", "/permissions/nodes", "按需查询权限节点"),
			buttonPerm("permissions:create", "新建权限点", apiPerm("POST", "/permissions", "创建权限点")),
			buttonPerm("permissions:update", "编辑权限点", apiPerm("PUT", "/permissions/:id", "更新权限点")),
			buttonPerm("permissions:delete", "删除权限点", apiPerm("DELETE", "/permissions/:id", "删除权限点")),
			buttonPerm("permissions:sync", "同步路由", apiPerm("POST", "/permissions/sync", "同步路由至 Casbin")),
		),
	),
	menuPerm("integration", "集成中心", "", "Plug",
		menuPerm("ldap", "身份源集成", "/ldap", "Waypoints",
			apiPerm("GET", "/ldap/configs", "查询目录配置"),
			apiPerm("GET", "/ldap/configs/:id", "查看目录配置"),
			apiPerm("GET", "/ldap/sync-logs", "查看同步日志"),
			apiPerm("GET", "/ldap/sync-logs/:id", "查看同步任务明细"),
			apiPerm("GET", "/ldap/sync-plans/:id/items", "查看同步计划明细"),
			buttonPerm("ldap:create", "新建目录配置", apiPerm("POST", "/ldap/configs", "创建目录配置")),
			buttonPerm("ldap:update", "编辑目录配置", apiPerm("PUT", "/ldap/configs/:id", "更新目录配置")),
			buttonPerm("ldap:toggle-status", "变更域登录状态", apiPerm("PATCH", "/ldap/configs/:id/status", "切换域账号登录状态")),
			buttonPerm("ldap:delete", "删除目录配置", apiPerm("DELETE", "/ldap/configs/:id", "删除目录配置")),
			buttonPerm("ldap:test", "测试连接", apiPerm("POST", "/ldap/test", "测试目录连接")),
			buttonPerm("ldap:sync", "执行同步",
				apiPerm("POST", "/ldap/preview", "预览同步计划"),
				apiPerm("POST", "/ldap/sync", "执行目录同步"),
			),
		),
	),
	menuPerm("locations", "位置管理", locationPath, "MapPin",
		menuPerm("locations:nodes", "空间位置", locationPath, "MapPin",
			buttonPerm("locations:nodes:type:datacenter", "数据中心范围"),
			buttonPerm("locations:nodes:type:building", "楼栋范围"),
			buttonPerm("locations:nodes:type:room", "机房范围"),
			buttonPerm("locations:nodes:type:rack", "机柜范围"),
			apiPerm("GET", locationPath+"/nodes", "查询位置"),
			apiPerm("GET", locationPath+"/nodes/search", "搜索位置"),
			apiPerm("GET", locationPath+"/nodes/:id", "查看位置"),
			apiPerm("GET", locationPath+"/nodes/:id/units", "查看机柜 U 位"),
			apiPerm("GET", locationPath+"/nodes/:id/references", "查看位置引用"),
			buttonPerm("locations:nodes:history", "查看位置历史", apiPerm("GET", locationPath+"/nodes/:id/history", "查看位置历史")),
			buttonPerm("locations:nodes:create", "创建位置", apiPerm("POST", locationPath+"/nodes", "创建位置")),
			buttonPerm("locations:nodes:update", "编辑位置", apiPerm("PUT", locationPath+"/nodes/:id", "编辑位置"), apiPerm("PUT", locationPath+"/nodes/:id/security-zone", "设置机柜安全域")),
			buttonPerm("locations:nodes:status", "启停位置", apiPerm("PATCH", locationPath+"/nodes/:id/status", "启停位置")),
			buttonPerm("locations:nodes:delete", "删除位置", apiPerm("DELETE", locationPath+"/nodes/:id", "删除位置")),
		),
		managedResourcePermissions("locations", warehousePath, "库房"),
		managedResourcePermissions("locations", shelfPath, "货架"),
		managedResourcePermissions("locations", binPath, "库位"),
		managedResourcePermissions("locations", temporaryLocationPath, "临时保管位置"),
	),
	menuPerm("ipam", "IP 管理", ipamPath, "Network",
		managedResourcePermissions("ipam", networkScopePath, "地址空间"),
		managedResourcePermissions("ipam", securityZonePath, "安全域"),
		managedResourcePermissions("ipam", subnetPath, "子网"),
	),
	menuPerm("vendor-management", "制造商与供应商", vendorManagementPath, "Building2",
		managedResourcePermissions("vendor-management", companyPath, "厂商档案"),
		managedResourcePermissions("vendor-management", companyContactPath, "厂商联系人"),
	),
}, append(receivingPermissionSeeds(), mountPermissionSeed())...)

func seedPermissions(tx *gorm.DB) error {
	return upsertPermissionSeeds(tx, nil, permissionSeeds)
}

func upsertPermissionSeeds(tx *gorm.DB, parentID *uuid.UUID, seeds []permSeed) error {
	for i, seed := range seeds {
		var perm domain.Permission
		err := tx.First(&perm, "code = ?", seed.Code).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			perm = domain.Permission{
				ParentID:  parentID,
				Code:      seed.Code,
				Name:      seed.Name,
				Type:      seed.Type,
				Path:      seed.Path,
				Method:    seed.Method,
				Icon:      seed.Icon,
				SortOrder: i + 1,
				BuiltIn:   true,
			}
			if err := tx.Create(&perm).Error; err != nil {
				return fmt.Errorf("seed permission %s: %w", seed.Code, err)
			}
		case err != nil:
			return fmt.Errorf("load permission %s: %w", seed.Code, err)
		default:
			locked := map[string]any{
				"parent_id": parentID,
				"type":      seed.Type,
				"path":      seed.Path,
				"method":    seed.Method,
				"built_in":  true,
			}
			if seed.Code == "ldap" && perm.Name == "目录同步" {
				locked["name"] = seed.Name
				locked["icon"] = seed.Icon
			}
			if seed.Code == domain.APIPermissionCode("PATCH", "/api/v1/ldap/configs/:id/status") && perm.Name == "切换目录启用状态" {
				locked["name"] = seed.Name
			}
			if err := tx.Model(&perm).Updates(locked).Error; err != nil {
				return fmt.Errorf("refresh permission %s: %w", seed.Code, err)
			}
		}
		if err := upsertPermissionSeeds(tx, &perm.ID, seed.Children); err != nil {
			return err
		}
	}
	return nil
}
