package bootstrap

import (
	"context"

	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

func assembleMountWorkOrders(app *AppContainer, writes domain.ManagedUnitOfWork, notifs domain.NotificationService) domain.MountService {
	svc := service.NewMountService(repository.NewMountRepository(app.DB), writes,
		repository.NewLocationInventoryRepository(app.DB), repository.NewAddressPoolRepository(app.DB), notifs)
	app.AddBackground(func(ctx context.Context) { service.RunMountReservationExpiry(ctx, svc, app.Logger) })
	return svc
}

func mountPermissionSeed() permSeed {
	groups := make(map[string][]permSeed)
	for _, route := range domain.MountRoutes() {
		groups[route.Permission] = append(groups[route.Permission], apiPerm(route.Method, route.Path, route.Label))
	}
	return menuPerm("work-orders", "设备工单", "/work-orders", "ClipboardList",
		buttonPerm("work-orders:change", "办理服务器变更工单"),
		buttonPerm("work-orders:workflow:read", "查看流程模板", groups["workflow:read"]...),
		buttonPerm("work-orders:workflow:manage", "管理流程模板", groups["workflow:manage"]...),
		buttonPerm("work-orders:read", "查看设备工单", groups["read"]...),
		buttonPerm("work-orders:plan", "新建和编辑设备工单", groups["plan"]...),
		buttonPerm("work-orders:submit", "提交和撤回审批", groups["submit"]...),
		buttonPerm("work-orders:approve", "审批和延期", groups["approve"]...),
		buttonPerm("work-orders:execute", "现场执行和提交验收", groups["execute"]...),
		buttonPerm("work-orders:accept", "验收和退回执行", groups["accept"]...),
		buttonPerm("work-orders:cancel", "撤销设备工单", groups["cancel"]...),
	)
}
