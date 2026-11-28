package domain

type MountRoute struct {
	Method      string
	Path        string
	Action      string
	Permission  string
	Label       string
	ResourceKey string
}

// MountRoutes defines every RBAC endpoint under /api/v1/work-orders.
func MountRoutes() []MountRoute {
	const root = "/work-orders"
	const detail = root + "/:id"
	return []MountRoute{
		{"GET", root, "list", "read", "查询设备工单", ""},
		{"POST", root, "create", "plan", "新建设备工单", ""},
		{"GET", root + "/task-types", "task-types", "read", "查询工单任务插件目录", ""},
		{"GET", root + "/workflows", "workflows", "read", "查询工单流程模板", ""},
		{"GET", root + "/workflow-templates", "workflow-list", "workflow:read", "查询流程模板列表", ""},
		{"GET", root + "/workflow-templates/:id", "workflow-detail", "workflow:read", "查看流程模板详情", ""},
		{"POST", root + "/workflow-templates", "workflow-create", "workflow:manage", "新建工单流程模板", ""},
		{"PUT", root + "/workflow-templates/:id", "workflow-update", "workflow:manage", "修改工单流程模板", ""},
		{"PATCH", root + "/workflow-templates/:id/status", "workflow-status", "workflow:manage", "启停工单流程模板", ""},
		{"DELETE", root + "/workflow-templates/:id", "workflow-delete", "workflow:manage", "删除工单流程模板", ""},
		{"GET", root + "/options/devices", "devices", "plan", "查询可选工单设备", ""},
		{"GET", root + "/options/racks", "racks", "plan", "查询可规划机柜", ""},
		{"GET", root + "/options/racks/:id/units", "units", "plan", "查询机柜可用 U 位", ""},
		{"GET", root + "/options/subnets", "subnets", "plan", "查询可分配子网", ""},
		{"GET", root + "/options/parts", "parts", "plan", "查询可安装的在库组件", ""},
		{"GET", root + "/options/parts/:id", "parts", "plan", "查询设备在位组件", ""},
		{"GET", root + "/options/executors", "executors", "read", "查询可选工单执行人", ""},
		{"GET", detail, "detail", "read", "查看设备工单", ""},
		{"GET", detail + "/history", "history", "read", "查看工单操作历史", ""},
		{"GET", detail + "/execution", "facts", "read", "查看现场执行记录", ""},
		{"GET", detail + "/preview", "preview", "read", "检查工单计划及资源", ""},
		{"PUT", detail, "update", "plan", "编辑设备工单草稿", ""},
		{"POST", detail + "/submit", "submit", "submit", "提交工单审批", ""},
		{"POST", detail + "/withdraw", "withdraw", "submit", "撤回审批", ""},
		{"POST", detail + "/approve", "approve", "approve", "批准工单并预占", ""},
		{"POST", detail + "/reject", "reject", "approve", "驳回工单申请", ""},
		{"POST", detail + "/renew", "renew", "approve", "延长工单预占", ""},
		{"POST", detail + "/assign", "assign", "read", "指派或转派工单任务执行人", ""},
		{"POST", detail + "/start", "start", "execute", "开始执行工单", ""},
		{"POST", detail + "/tasks/:taskID/claim", "claim-task", "execute", "认领工单子任务", ""},
		{"POST", detail + "/execution", "record", "execute", "登记现场执行结果", ""},
		{"POST", detail + "/tasks/:taskID/cancel", "cancel-task", "cancel", "撤销工单子任务", ""},
		{"POST", detail + "/submit-acceptance", "submit-acceptance", "execute", "提交工单验收", ""},
		{"POST", detail + "/return", "return", "accept", "退回工单执行", ""},
		{"POST", detail + "/accept", "accept", "accept", "确认验收并归档", ""},
		{"POST", detail + "/cancel", "cancel", "cancel", "撤销设备工单", ""},
		{"GET", root + "/devices/:id/position-history", "positions", "read", "查看设备机位履历", ""},
		{"GET", root + "/devices/:id/ip-history", "ip-history", "read", "查看设备地址履历", ""},
	}
}
