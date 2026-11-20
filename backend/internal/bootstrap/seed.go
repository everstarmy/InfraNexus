package bootstrap

import (
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"gorm.io/gorm"

	"infranexus/internal/domain"
)

func Seed(db *gorm.DB, log *slog.Logger) error {
	return db.Transaction(func(tx *gorm.DB) error {
		_, err := ensureAdminRole(tx, log)
		if err != nil {
			return err
		}
		if err := seedPermissions(tx); err != nil {
			return err
		}
		return seedOrderAdmin(tx)
	})
}

func ensureAdminRole(tx *gorm.DB, log *slog.Logger) (*domain.Role, error) {
	var role domain.Role
	err := tx.First(&role, "code = ?", domain.AdminRoleCode).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		role = domain.Role{
			Code:        domain.AdminRoleCode,
			Name:        "超级管理员",
			Description: "拥有平台所有最高管理权限",
			Status:      domain.StatusEnabled,
			BuiltIn:     true,
		}
		if err := tx.Create(&role).Error; err != nil {
			return nil, fmt.Errorf("seed admin role: %w", err)
		}
		log.Info("Seeded default admin role")
		return &role, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load admin role: %w", err)
	}
	if !role.BuiltIn {
		if err := tx.Model(&role).Update("built_in", true).Error; err != nil {
			return nil, fmt.Errorf("mark admin role built-in: %w", err)
		}
	}
	return &role, nil
}

// Seed default grants only on creation. Never promote a pre-existing custom role
// and never re-add permissions removed by an administrator on restart.
func seedOrderAdmin(tx *gorm.DB) error {
	var role domain.Role
	err := tx.Where("code = ?", domain.OrderAdminRoleCode).First(&role).Error
	if err == nil {
		if !role.BuiltIn {
			return fmt.Errorf("reserved order-admin role code already in use")
		}
		return nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	role = domain.Role{Code: domain.OrderAdminRoleCode, Name: "订单管理员", Status: domain.StatusEnabled, BuiltIn: true}
	if err := tx.Create(&role).Error; err != nil {
		return err
	}
	codes := []string{"arrival-orders"}
	for _, route := range domain.ReceivingRoutes() {
		if strings.HasPrefix(route.Permission, "arrival-orders:") || route.Permission == "assets:devices:read" || route.Permission == "model-management:device-models:read" || route.Permission == "model-management:component-models:read" {
			codes = append(codes, route.Permission, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	codes = append(codes, "vendor-management:companies:read", domain.APIPermissionCode("GET", "/api/v1/vendor-management/companies"), domain.APIPermissionCode("GET", "/api/v1/vendor-management/companies/:id"))
	var grants []domain.Permission
	if err := tx.Where("code IN ?", codes).Find(&grants).Error; err != nil {
		return err
	}
	return tx.Model(&role).Association("Permissions").Append(&grants)
}
