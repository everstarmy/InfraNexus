package bootstrap

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/gofiber/fiber/v3"

	"infranexus/internal/config"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"infranexus/internal/handler"
	"infranexus/internal/middleware"
)

type routeDeps struct {
	overview         domain.CollectionOverviewService
	ops              domain.OpsService
	forward          domain.ForwardService
	policy           domain.AlertPolicyService
	incidents        domain.IncidentService
	passive          domain.PassiveService
	hardwareHistory  domain.HardwareHistoryService
	configHistory    domain.ConfigHistoryService
	metrics          domain.MetricService
	trust            func() domain.SatelliteTrust
	polls            domain.PollService
	pollLife         context.Context
	collection       domain.CollectionControlService
	credentials      domain.CollectionCredentialService
	receiving        domain.ReceivingService
	mounts           domain.MountService
	authz            domain.AuthorizationService
	health           *handler.HealthHandler
	cfg              *config.Config
	authSvc          domain.AuthService
	casbin           *middleware.Casbin
	setup            *handler.SetupHandler
	auth             *handler.AuthHandler
	users            *handler.UserHandler
	roles            *handler.RoleHandler
	permissions      *handler.PermissionHandler
	sse              *handler.SSEHandler
	notifications    *handler.NotificationHandler
	departments      *handler.DepartmentHandler
	options          *handler.OptionsHandler
	ldap             *handler.LDAPHandler
	dashboard        *handler.DashboardHandler
	location         locationServices
	ipam             ipamServices
	vendorManagement vendorManagementServices
}

var publicRoutes = map[string]struct{}{
	"GET /api/v1/auth/setup":    {},
	"POST /api/v1/auth/setup":   {},
	"GET /api/v1/ready":         {},
	"GET /api/v1/health":        {},
	"POST /api/v1/auth/login":   {},
	"POST /api/v1/auth/token":   {},
	"POST /api/v1/auth/refresh": {},
	"GET /api/v1/auth/domains":  {},
}

var authenticatedRoutes = map[string]struct{}{
	"POST /api/v1/auth/logout":             {},
	"GET /api/v1/auth/me":                  {},
	"PUT /api/v1/users/me/preferences":     {},
	"GET /api/v1/options/roles":            {},
	"GET /api/v1/options/departments":      {},
	"GET /api/v1/sse/notifications":        {},
	"GET /api/v1/notifications":            {},
	"PATCH /api/v1/notifications/:id/read": {},
	"POST /api/v1/notifications/read-all":  {},
	"GET /api/v1/notifications/stream":     {},
}

const (
	locationPath = "/locations"

	warehousePath         = "/warehouses"
	shelfPath             = "/shelves"
	binPath               = "/bins"
	temporaryLocationPath = "/temporary-locations"
	ipamPath              = "/ipam"
	networkScopePath      = "/network-scopes"
	securityZonePath      = "/security-zones"
	subnetPath            = "/subnets"
	vendorManagementPath  = "/vendor-management"
	companyPath           = "/companies"
	companyContactPath    = "/company-contacts"
)

var rbacRouteRoots = []string{
	"/api/v1/collection",
	"/api/v1/model-management", "/api/v1/arrival-orders", "/api/v1/receipts", "/api/v1/assets", "/api/v1/asset-attachments", "/api/v1/asset-management",
	"/api/v1/receiving-jobs", "/api/v1/work-orders",
	"/api/v1/dashboard",
	"/api/v1/users",
	"/api/v1/departments",
	"/api/v1/roles",
	"/api/v1/permissions",
	"/api/v1/ldap",
	"/api/v1/reports",
	apiPrefix + locationPath,
	apiPrefix + ipamPath,
	apiPrefix + vendorManagementPath,
}

func discoverAPIRoutes(app *fiber.App) ([]domain.RouteInfo, error) {
	seen := make(map[string]bool)
	routes := make([]domain.RouteInfo, 0)
	for _, r := range app.GetRoutes(true) {
		switch r.Method {
		case fiber.MethodGet, fiber.MethodPost, fiber.MethodPut, fiber.MethodPatch, fiber.MethodDelete:
		default:
			continue
		}
		if !strings.HasPrefix(r.Path, "/api/v1/") {
			continue
		}
		key := r.Method + " " + r.Path
		if _, ok := publicRoutes[key]; ok {
			continue
		}
		if _, ok := authenticatedRoutes[key]; ok {
			continue
		}
		if !isRBACRoute(r.Path) {
			return nil, fmt.Errorf("API route has no declared access class: %s", key)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		routes = append(routes, domain.RouteInfo{Method: r.Method, Path: r.Path})
	}
	sort.Slice(routes, func(i, j int) bool {
		if routes[i].Path == routes[j].Path {
			return routes[i].Method < routes[j].Method
		}
		return routes[i].Path < routes[j].Path
	})
	return routes, nil
}

func isRBACRoute(path string) bool {
	for _, root := range rbacRouteRoots {
		if path == root || strings.HasPrefix(path, root+"/") {
			return true
		}
	}
	return false
}

func registerRoutes(app *fiber.App, d routeDeps) {
	api := app.Group("/api/v1")

	api.Get("/health", func(c fiber.Ctx) error {
		return response.Success(c, fiber.Map{
			"status":  "ok",
			"app":     d.cfg.App.Name,
			"env":     d.cfg.App.Env,
			"storage": d.cfg.Storage.Driver,
		})
	})

	api.Get("/ready", d.health.Ready)

	authPublic := api.Group("/auth")
	authPublic.Get("/setup", d.setup.Status)
	authPublic.Post("/setup", middleware.TrustedOrigin(d.cfg.Security.TrustedOrigins), middleware.LoginRateLimit(d.cfg.Security.LoginRateLimit), d.setup.Initialize)
	authPublic.Post("/login", middleware.TrustedOrigin(d.cfg.Security.TrustedOrigins), middleware.LoginRateLimit(d.cfg.Security.LoginRateLimit), d.auth.Login)
	authPublic.Post("/token", middleware.LoginRateLimit(d.cfg.Security.LoginRateLimit), d.auth.Token)
	authPublic.Post("/refresh", d.auth.Refresh)
	authPublic.Get("/domains", d.auth.Domains)

	authRequired := api.Group("", middleware.DualAuth(d.authSvc, d.cfg))
	authRequired.Use(middleware.TrustedOrigin(d.cfg.Security.TrustedOrigins))
	authRequired.Post("/auth/logout", d.auth.Logout)
	authRequired.Get("/auth/me", d.auth.Me)
	authRequired.Put("/users/me/preferences", d.users.UpdateMyPreferences)
	authRequired.Get("/options/roles", d.options.Roles)
	authRequired.Get("/options/departments", d.options.Departments)
	authRequired.Get("/sse/notifications", d.casbin.RequiresPermissions([]string{"/api/v1/ldap/sync-logs:GET"}), d.sse.StreamNotifications)
	authRequired.Get("/notifications", d.notifications.List)
	authRequired.Patch("/notifications/:id/read", d.notifications.MarkRead)
	authRequired.Post("/notifications/read-all", d.notifications.MarkAllRead)
	authRequired.Get("/notifications/stream", d.notifications.Stream)

	rbac := authRequired.Group("", d.casbin.RoutePermission())
	handler.RegisterOverviewRoutes(rbac, d.overview, d.authz)
	handler.RegisterSatelliteRoutes(rbac, d.trust)
	handler.RegisterOperations(rbac, d.ops)
	handler.RegisterForward(rbac, d.forward)
	handler.RegisterAlertPolicy(rbac, d.policy)
	handler.RegisterIncidents(rbac, d.incidents)
	handler.RegisterPassive(rbac, d.passive)
	handler.RegisterHardwareRoutes(rbac, d.hardwareHistory, d.authz)
	handler.RegisterConfigHistoryRoutes(rbac, d.configHistory, d.authz)
	handler.RegisterMetricRoutes(rbac, d.metrics, d.authz)
	handler.RegisterPollRoutes(rbac, d.polls, d.authz, d.pollLife)
	handler.RegisterCollectionRoutes(rbac, d.collection, d.credentials, d.authz, d.polls)
	handler.RegisterReceivingRoutes(rbac, d.receiving, d.authz)
	handler.RegisterMountRoutes(rbac, d.mounts, d.authz)

	rbac.Get("/dashboard/overview", d.dashboard.Overview)

	location := rbac.Group(locationPath)
	handler.RegisterLocationNodeRoutes(location.Group("/nodes"), d.location.nodes, d.authz)
	handler.RegisterManagedRoutes(location.Group(warehousePath), d.location.warehouse)
	handler.RegisterManagedRoutes(location.Group(shelfPath), d.location.shelf)
	handler.RegisterManagedRoutes(location.Group(binPath), d.location.bin)
	handler.RegisterManagedRoutes(location.Group(temporaryLocationPath), d.location.temporaryLocation)

	ipam := rbac.Group(ipamPath)
	handler.RegisterManagedRoutes(ipam.Group(networkScopePath), d.ipam.networkScope)
	handler.RegisterManagedRoutes(ipam.Group(securityZonePath), d.ipam.securityZone)
	subnetRouter := ipam.Group(subnetPath)
	handler.RegisterManagedRoutes(subnetRouter, d.ipam.subnet)
	handler.RegisterAddressPoolRoutes(subnetRouter, d.ipam.addresses)

	vendorManagement := rbac.Group(vendorManagementPath)
	handler.RegisterManagedRoutes(vendorManagement.Group(companyPath), d.vendorManagement.companies)
	handler.RegisterManagedRoutes(vendorManagement.Group(companyContactPath), d.vendorManagement.contacts)

	users := rbac.Group("/users")
	users.Get("", d.users.List)
	users.Post("", d.users.Create)
	users.Get("/stats", d.users.Stats)
	users.Post("/batch-status/preview", d.users.PreviewStatus)
	users.Post("/batch-status", d.users.BatchStatus)
	users.Post("/export", d.users.Export)
	users.Post("/batch-move-department", d.users.BatchMoveDepartment)
	users.Post("/batch-assign-roles", d.users.BatchAssignRoles)
	users.Get("/:id", d.users.GetByID)
	users.Put("/:id", d.users.Update)
	users.Delete("/:id", d.users.Delete)
	users.Patch("/:id/status", d.users.ToggleStatus)
	users.Post("/:id/reset-password", d.users.ResetPassword)
	users.Put("/:id/roles", d.users.AssignRoles)
	users.Put("/:id/department", d.users.SetDepartment)

	departments := rbac.Group("/departments")
	departments.Get("/tree", d.departments.Tree)
	departments.Put("/reorder", d.departments.Reorder)
	departments.Post("", d.departments.Create)
	departments.Get("/:id", d.departments.GetByID)
	departments.Put("/:id", d.departments.Update)
	departments.Delete("/:id", d.departments.Delete)
	departments.Post("/:id/move", d.departments.Move)

	roles := rbac.Group("/roles")
	roles.Get("", d.roles.List)
	roles.Post("", d.roles.Create)
	roles.Get("/permission-tree", d.permissions.Tree)
	roles.Get("/:id", d.roles.GetByID)
	roles.Put("/:id", d.roles.Update)
	roles.Patch("/:id/status", d.roles.ToggleStatus)
	roles.Delete("/:id", d.roles.Delete)
	roles.Post("/:id/permissions", d.roles.AssignPermissions)

	permissions := rbac.Group("/permissions")
	permissions.Get("", d.permissions.Tree)
	permissions.Get("/nodes", d.permissions.Nodes)
	permissions.Post("", d.permissions.Create)
	permissions.Post("/sync", d.permissions.Sync)
	permissions.Put("/:id", d.permissions.Update)
	permissions.Delete("/:id", d.permissions.Delete)

	ldap := rbac.Group("/ldap")
	ldap.Get("/configs", d.ldap.ListConfigs)
	ldap.Post("/configs", d.ldap.CreateConfig)
	ldap.Get("/configs/:id", d.ldap.GetConfig)
	ldap.Put("/configs/:id", d.ldap.UpdateConfig)
	ldap.Patch("/configs/:id/status", d.ldap.ToggleStatus)
	ldap.Delete("/configs/:id", d.ldap.DeleteConfig)
	ldap.Post("/test", d.ldap.Test)
	ldap.Post("/preview", d.ldap.Preview)
	ldap.Post("/sync", d.ldap.Sync)
	ldap.Get("/sync-logs", d.ldap.SyncLogs)
	ldap.Get("/sync-logs/:id", d.ldap.SyncLog)
	ldap.Get("/sync-plans/:id/items", d.ldap.SyncPlanItems)
}
