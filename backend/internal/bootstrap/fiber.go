package bootstrap

import (
	"context"
	_ "embed"
	"fmt"
	"infranexus/internal/service/passive"
	"infranexus/internal/service/satellite"
	"net"
	"strings"
	"time"

	"github.com/gofiber/contrib/v3/swaggerui"
	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/cors"
	"github.com/gofiber/fiber/v3/middleware/recover"
	"github.com/gofiber/fiber/v3/middleware/responsetime"
	"github.com/valyala/fasthttp"

	"infranexus/internal/core/errors"
	"infranexus/internal/domain"
	"infranexus/internal/handler"
	"infranexus/internal/middleware"
	"infranexus/internal/repository"
	"infranexus/internal/service"
	"infranexus/internal/service/brocade"

	"github.com/yokeTH/gofiber-scalar/scalar/v3"
)

//go:embed openapi.json
var openAPISpec []byte

func NewFiberApp(app *AppContainer) (*fiber.App, error) {
	fiberApp := fiber.New(fiber.Config{
		AppName:            app.Config.App.Name,
		BodyLimit:          11 * 1024 * 1024,
		ErrorHandler:       errors.GlobalErrorHandler,
		WriteTimeout:       30 * time.Second,
		TrustProxy:         true,
		ProxyHeader:        "X-Real-IP",
		EnableIPValidation: true,
		TrustProxyConfig:   fiber.TrustProxyConfig{Proxies: app.Config.Security.TrustedProxies},
	})
	fiberApp.Server().HeaderReceived = func(header *fasthttp.RequestHeader) fasthttp.RequestConfig {
		uri := string(header.RequestURI())
		if strings.HasPrefix(uri, "/api/v1/sse/notifications") || strings.HasPrefix(uri, "/api/v1/notifications/stream") {
			// SSE connections are deliberately rotated after two minutes. The
			// client resumes from Last-Event-ID, while a stalled socket is bounded.
			return fasthttp.RequestConfig{WriteTimeout: handler.SSEConnectionMaxLifetime}
		}
		return fasthttp.RequestConfig{}
	}
	fiberApp.Server().CloseOnShutdown = true
	fiberApp.Hooks().OnPreShutdown(func() error {
		app.cancelLifecycle()
		return nil
	})

	// 1. 全局中间件流水线
	fiberApp.Use(middleware.RequestID())
	fiberApp.Use(middleware.RequestLogger(app.Logger))
	fiberApp.Use(recover.New(recover.Config{PanicHandler: func(_ fiber.Ctx, _ any) error { return fiber.ErrInternalServerError }}))
	fiberApp.Use(responsetime.New())
	fiberApp.Use(cors.New(cors.Config{
		AllowOrigins:     app.Config.Security.TrustedOrigins,
		AllowCredentials: true,
		AllowHeaders:     []string{"Origin", "Content-Type", "Accept", "Authorization", "X-Request-Id", "Idempotency-Key"},
		AllowMethods:     []string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"},
	}))
	if app.Config.App.SwaggerEnabled {
		serveDocs := swaggerui.New(swaggerui.Config{
			BasePath:    "/api/",
			Path:        "docs",
			FilePath:    "docs/openapi.json",
			FileContent: openAPISpec,
			Title:       "InfraNexus API",
		})
		fiberApp.Get("/api/docs", serveDocs)
		fiberApp.Get("/api/docs/openapi.json", serveDocs)
		fiberApp.Get("/api/scalar/*", scalar.New(scalar.Config{
			BasePath:          "/api/scalar",
			Path:              "/docs",
			Theme:             scalar.ThemeMars,
			FileContentString: string(openAPISpec),
		}))
	}

	// 2. 初始化 Casbin Enforcer
	enforcer, err := InitCasbin(app.DB, app.Logger)
	if err != nil {
		return nil, err
	}

	if app.Config.Retention.Enabled {
		app.AddBackground(func(ctx context.Context) {
			service.RunRetention(ctx, repository.NewRetentionRepository(app.DB), app.Config.Retention, app.Logger)
		})
	}

	// 3. 数据访问层与业务逻辑层组装 (Dependency Injection)
	userRepo := repository.NewUserRepository(app.DB)
	roleRepo := repository.NewRoleRepository(app.DB)
	permRepo := repository.NewPermissionRepository(app.DB)

	deptRepo := repository.NewDepartmentRepository(app.DB)
	organization := repository.NewOrganizationUnitOfWork(app.DB)

	authRepo := repository.NewAuthRepository(app.Redis)
	authzState := repository.NewAuthorizationStateRepository(app.DB)
	authzNotifier := repository.NewRedisAuthorizationNotifier(app.Redis)
	authzSvc := service.NewAuthorizationService(enforcer, roleRepo, permRepo, authzState, authzNotifier, app.Logger)
	app.AddBackground(authzSvc.Run)
	directory := assembleDirectory(app, userRepo, roleRepo, deptRepo, organization)
	ldapRepo, ldapSvc, eventStore := directory.repo, directory.service, directory.events
	authSvc := service.NewAuthService(app.Config, userRepo, authRepo, authzSvc, ldapSvc, app.Logger)
	userSvc := service.NewUserService(userRepo, roleRepo, deptRepo, organization, authzSvc)
	roleSvc := service.NewRoleService(roleRepo, permRepo, authzSvc)
	permSvc := service.NewPermissionService(permRepo, authzSvc, func() ([]domain.RouteInfo, error) { return discoverAPIRoutes(fiberApp) })
	deptSvc := service.NewDepartmentService(deptRepo, userRepo, organization)

	managedWrites := repository.NewManagedUnitOfWork(app.DB)
	locationNodes := repository.NewLocationNodeRepository(app.DB)
	securityZoneRepo := repository.NewManagedRepository[domain.SecurityZone](app.DB, "datacenter_id")
	notifSvc := service.NewNotificationService(repository.NewNotificationRepository(app.DB))

	sqlDB, err := app.DB.DB()
	if err != nil {
		return nil, err
	}
	control := service.NewCollectionControlService(repository.NewCollectionControlRepository(app.DB))
	if networks := app.Config.Collection.ManagementNetworks; len(networks) > 0 && app.PollDriver == nil {
		app.PollDriver, err = brocade.NewHTTPSDriver(repository.NewFOSPaths(app.DB), app.Cipher, networks, nil, app.Logger)
		if err != nil {
			return nil, err
		}
	}
	if app.Config.Collection.LeaseHours < 0 || app.Config.Collection.LeaseHours > 720 {
		return nil, fmt.Errorf("invalid satellite lease hours")
	}
	var history domain.MetricRepository
	pollRepo := repository.NewPollRepository(app.DB)
	if app.Config.Collection.Timescale {
		pollRepo = repository.NewMetricPollRepository(app.DB)
		history = repository.NewMetricRepository(app.DB)
	}
	metrics, err := service.NewMetricService(history, domain.MetricRetention(app.Config.Collection.Metrics), app.Logger)
	if err != nil {
		return nil, err
	}
	app.AddBackground(metrics.Run)
	ops, err := satellite.NewOperations(repository.NewOpsRepository(app.DB), app.Config.Collection.ReleaseKey)
	if err != nil {
		return nil, err
	}
	forward, err := service.NewForwardService(repository.NewForwardRepository(app.DB), app.Config.Collection.Forward, notifSvc, app.Logger)
	if err != nil {
		return nil, err
	}
	app.AddBackground(forward.Run)
	incidents := service.NewIncidentService(repository.NewIncidentRepository(app.DB), notifSvc, app.Logger)
	app.AddBackground(incidents.Run)
	receiver := passive.New(repository.NewPassiveRepository(app.DB), app.Cipher, app.Logger, app.Config.Collection.Timescale, app.Config.Collection.LeaseHours, passive.TLSFiles{Cert: app.Config.Collection.SyslogCert, Key: app.Config.Collection.SyslogKey})
	app.AddBackground(receiver.Run)
	app.Polls = service.NewPollService(pollRepo, control, repository.NewFOSPaths(app.DB), app.Cipher, app.Logger, app.Config.Collection.LeaseHours)
	app.AddBackground(func(ctx context.Context) { app.Polls.Run(ctx, app.PollDriver) })
	app.AddBackground(func(ctx context.Context) {
		service.RunTaskArchive(ctx, repository.NewTaskArchiveRepository(app.DB), app.Config, app.Logger)
	})
	overviewRepo := repository.NewCollectionOverviewRepository(app.DB)
	platform := service.NewPlatformMonitor(overviewRepo, repository.NewPlatformRepository(app.DB), app.PollDriver != nil, app.Polls.RuntimeMetrics, app.Logger, metrics, app.Config)
	app.AddBackground(platform.Run)
	if cfg := app.Config.Collection; cfg.SatelliteListen != "" {
		trust, tlsCfg, err := satellite.Center(cfg.SatelliteStateDir, cfg.SatelliteHosts, repository.NewSatelliteRepository(app.DB))
		if err != nil {
			return nil, fmt.Errorf("initialize satellite authority: %w", err)
		}
		listener, err := net.Listen("tcp", cfg.SatelliteListen)
		if err != nil {
			return nil, fmt.Errorf("listen for satellites: %w", err)
		}
		app.Trust = trust
		app.OnClose(func() { _ = listener.Close() })
		app.AddBackground(func(ctx context.Context) {
			satellite.ServeOps(ctx, listener, tlsCfg, trust, app.Polls, app.Logger, ops, receiver)
		})
	}
	registerRoutes(fiberApp, routeDeps{
		overview:        service.NewCollectionOverviewService(overviewRepo, app.PollDriver != nil, app.Polls.RuntimeMetrics, app.Config, metrics),
		ops:             ops,
		forward:         forward,
		policy:          service.NewAlertPolicyService(repository.NewAlertPolicyRepository(app.DB)),
		incidents:       incidents,
		passive:         receiver,
		hardwareHistory: service.NewHardwareHistoryService(repository.NewHardwareHistoryRepository(app.DB)),
		configHistory:   service.NewConfigHistoryService(repository.NewConfigHistoryRepository(app.DB)),
		trust:           func() domain.SatelliteTrust { return app.Trust },
		metrics:         metrics, polls: app.Polls, pollLife: app.lifecycleContext(),
		collection:  control,
		credentials: service.NewCollectionCredentialService(repository.NewCollectionCredentialRepository(app.DB), app.Cipher),
		mounts:      assembleMountWorkOrders(app, managedWrites, notifSvc),
		receiving:   service.NewReceivingService(repository.NewReceivingUnitOfWork(app.DB)),
		health:      handler.NewHealthHandler(service.NewHealthService(repository.NewHealthRepository(sqlDB, app.Redis, app.Config.App.Env == "production"))),
		cfg:         app.Config,
		authSvc:     authSvc,
		authz:       authzSvc,
		casbin: middleware.NewCasbin(middleware.CasbinConfig{
			Enforcer:  enforcer,
			Authorize: authzSvc.Enforce,
			SuperRole: domain.AdminRoleCode,
		}),
		setup:            handler.NewSetupHandler(service.NewSetupService(repository.NewSetupRepository(app.DB))),
		auth:             handler.NewAuthHandler(app.Config, authSvc),
		users:            handler.NewUserHandler(userSvc, authSvc),
		roles:            handler.NewRoleHandler(roleSvc),
		permissions:      handler.NewPermissionHandler(permSvc),
		sse:              handler.NewSSEHandler(eventStore, authSvc, authzSvc, app.Logger, app.lifecycleContext()),
		notifications:    handler.NewNotificationHandler(notifSvc, app.Logger, app.lifecycleContext()),
		departments:      handler.NewDepartmentHandler(deptSvc),
		options:          handler.NewOptionsHandler(roleSvc, deptSvc),
		ldap:             handler.NewLDAPHandler(ldapSvc),
		location:         assembleLocation(app.DB, managedWrites, userRepo, locationNodes),
		ipam:             assembleIPAM(app.DB, managedWrites, locationNodes, securityZoneRepo),
		vendorManagement: assembleVendorManagement(app.DB, managedWrites),
		dashboard:        handler.NewDashboardHandler(service.NewDashboardService(userRepo, deptRepo, roleRepo, permRepo, ldapRepo)),
	})
	if _, err := discoverAPIRoutes(fiberApp); err != nil {
		return nil, fmt.Errorf("validate API route access classes: %w", err)
	}

	if _, _, err := authzSvc.SyncAllPolicies(context.Background()); err != nil {
		return nil, fmt.Errorf("sync casbin policies: %w", err)
	}

	return fiberApp, nil
}
