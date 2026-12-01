package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infranexus/internal/domain"
)

type mountRepository struct {
	*BaseRepository[domain.MountOrder, uuid.UUID]
}

func NewMountRepository(db *gorm.DB) domain.MountRepository {
	return &mountRepository{BaseRepository: NewBaseRepository[domain.MountOrder, uuid.UUID](db)}
}

func nextWorkID() uuid.UUID {
	if id, err := uuid.NewV7(); err == nil {
		return id
	}
	return uuid.New()
}

func (r *mountRepository) AssetRecords(ctx context.Context) domain.ReceivingRepositories {
	return receivingRepositories(r.DB(ctx))
}

func (r *mountRepository) LockTopology(ctx context.Context) error {
	return lockLocationTopology(r.DB(ctx))
}

func (r *mountRepository) WorkflowTemplates(ctx context.Context) ([]domain.WorkflowTemplate, error) {
	rows := make([]domain.WorkflowTemplate, 0)
	err := r.DB(ctx).Where("is_enabled = true").Order("is_builtin DESC, created_at ASC").Find(&rows).Error
	return rows, err
}

func (r *mountRepository) WorkflowTemplate(ctx context.Context, id uuid.UUID) (*domain.WorkflowTemplate, error) {
	var row domain.WorkflowTemplate
	err := r.DB(ctx).Where("id = ?", id).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, domain.ErrManagedNotFound
	}
	return &row, err
}

const workflowOrderCountExpr = "(SELECT COUNT(*) FROM ast_ticket o WHERE o.workflow_template_id = ast_workflow_template.id)"

func (r *mountRepository) ListWorkflowTemplates(ctx context.Context, q domain.ManagedQuery, includeDisabled bool) ([]domain.WorkflowTemplate, int64, error) {
	db := r.DB(ctx).Model(&domain.WorkflowTemplate{}).
		Select("ast_workflow_template.*, " + workflowOrderCountExpr + " AS order_count")
	if !includeDisabled {
		db = db.Where("is_enabled = true")
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where(`(LOWER(code) LIKE LOWER(?) ESCAPE '\' OR LOWER(name) LIKE LOWER(?) ESCAPE '\' OR LOWER(description) LIKE LOWER(?) ESCAPE '\')`,
			pattern, pattern, pattern)
	}
	return managedPage[domain.WorkflowTemplate](db, q, "is_builtin DESC, created_at ASC, id ASC")
}

func (r *mountRepository) WorkflowTemplateDetail(ctx context.Context, id uuid.UUID) (*domain.WorkflowTemplate, error) {
	var row domain.WorkflowTemplate
	err := r.DB(ctx).Model(&domain.WorkflowTemplate{}).
		Select("ast_workflow_template.*, "+workflowOrderCountExpr+" AS order_count").
		Where("ast_workflow_template.id = ?", id).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, domain.ErrManagedNotFound
	}
	return &row, err
}

func (r *mountRepository) CreateWorkflowTemplate(ctx context.Context, tmpl *domain.WorkflowTemplate) error {
	return r.DB(ctx).Create(tmpl).Error
}

func (r *mountRepository) UpdateWorkflowTemplate(ctx context.Context, id uuid.UUID, expectedVersion int64, fields map[string]any) (*domain.WorkflowTemplate, error) {
	updates := make(map[string]any, len(fields)+2)
	for k, v := range fields {
		updates[k] = v
	}
	updates["version"] = gorm.Expr("version + 1")
	updates["updated_at"] = time.Now().UTC()
	res := r.DB(ctx).Model(&domain.WorkflowTemplate{}).
		Where("id = ? AND version = ?", id, expectedVersion).Updates(updates)
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected != 1 {
		return nil, domain.ErrEditRevisionConflict
	}
	return r.WorkflowTemplateDetail(ctx, id)
}

func (r *mountRepository) DeleteWorkflowTemplate(ctx context.Context, id uuid.UUID) error {
	res := r.DB(ctx).Where("id = ?", id).Delete(&domain.WorkflowTemplate{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return domain.ErrManagedNotFound
	}
	return nil
}

func (r *mountRepository) ExistingRoleCodes(ctx context.Context, codes []string) (map[string]bool, error) {
	out := make(map[string]bool, len(codes))
	if len(codes) == 0 {
		return out, nil
	}
	var found []string
	if err := r.DB(ctx).Model(&domain.Role{}).
		Where("code IN ? AND deleted_at IS NULL", codes).
		Pluck("code", &found).Error; err != nil {
		return nil, err
	}
	for _, code := range found {
		out[code] = true
	}
	return out, nil
}

const executorPermissionExistsSQL = `EXISTS (
	SELECT 1 FROM sys_user_roles ur
	JOIN roles r ON r.id = ur.role_id AND r.status = 1 AND r.deleted_at IS NULL
	WHERE ur.user_id = users.id AND (
		r.code = 'admin'
		OR EXISTS (
			SELECT 1 FROM sys_role_permissions srp
			JOIN permissions p ON p.id = srp.permission_id AND p.deleted_at IS NULL
			WHERE srp.role_id = r.id
			  AND p.code IN ('work-orders:execute', 'api:POST:/api/v1/work-orders/:id/execution')
		)
	)
)`

func (r *mountRepository) hydrateExecutorRoles(ctx context.Context, items []domain.WorkOrderExecutorOption) error {
	if len(items) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, len(items))
	for i := range items {
		ids[i] = items[i].ID
	}
	type userRoleRow struct {
		UserID uuid.UUID `gorm:"column:user_id"`
		Code   string    `gorm:"column:code"`
	}
	var rows []userRoleRow
	if err := r.DB(ctx).Table("sys_user_roles ur").
		Joins("JOIN roles r ON r.id = ur.role_id AND r.status = 1 AND r.deleted_at IS NULL").
		Select("ur.user_id, r.code").
		Where("ur.user_id IN ?", ids).
		Order("r.code ASC").
		Scan(&rows).Error; err != nil {
		return err
	}
	byUser := make(map[uuid.UUID][]string, len(items))
	for _, row := range rows {
		byUser[row.UserID] = append(byUser[row.UserID], row.Code)
	}
	for i := range items {
		if roles := byUser[items[i].ID]; roles != nil {
			items[i].Roles = roles
		} else {
			items[i].Roles = []string{}
		}
	}
	return nil
}

func (r *mountRepository) EligibleExecutors(ctx context.Context, q domain.ManagedQuery, roleCodes []string) ([]domain.WorkOrderExecutorOption, int64, error) {
	db := r.DB(ctx).Table("users").
		Select("users.id, users.username, coalesce(users.nickname, '') AS nickname, coalesce(users.email, '') AS email").
		Where("users.deleted_at IS NULL AND users.status = 1").
		Where(executorPermissionExistsSQL)
	if len(roleCodes) > 0 {
		db = db.Where(`EXISTS (
			SELECT 1 FROM sys_user_roles ur
			JOIN roles r ON r.id = ur.role_id AND r.status = 1 AND r.deleted_at IS NULL
			WHERE ur.user_id = users.id AND (r.code = 'admin' OR r.code IN ?)
		)`, roleCodes)
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where(`(LOWER(users.username) LIKE LOWER(?) ESCAPE '\' OR LOWER(coalesce(users.nickname,'')) LIKE LOWER(?) ESCAPE '\' OR LOWER(coalesce(users.email,'')) LIKE LOWER(?) ESCAPE '\')`,
			pattern, pattern, pattern)
	}
	items, total, err := managedPage[domain.WorkOrderExecutorOption](db, q, "coalesce(nullif(users.nickname,''), users.username) ASC, users.id ASC")
	if err != nil {
		return nil, 0, err
	}
	if err := r.hydrateExecutorRoles(ctx, items); err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func (r *mountRepository) ActiveExecutorUser(ctx context.Context, userID uuid.UUID) (*domain.WorkOrderExecutorOption, error) {
	var items []domain.WorkOrderExecutorOption
	if err := r.DB(ctx).Table("users").
		Select("users.id, users.username, coalesce(users.nickname, '') AS nickname, coalesce(users.email, '') AS email").
		Where("users.id = ? AND users.deleted_at IS NULL AND users.status = 1", userID).
		Where(executorPermissionExistsSQL).
		Limit(1).
		Scan(&items).Error; err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, domain.ErrManagedNotFound
	}
	if err := r.hydrateExecutorRoles(ctx, items); err != nil {
		return nil, err
	}
	return &items[0], nil
}

func buildApprovalPendingExpr(db *gorm.DB, actorID uuid.UUID, actorRoles []string, isAdmin bool) *gorm.DB {
	q := db.Where("ast_ticket.state = ? AND (ast_ticket.submitted_by IS NULL OR ast_ticket.submitted_by <> ?)", domain.MountSubmitted, actorID)
	stepWhere := `EXISTS (
		SELECT 1 FROM ast_ticket_approval_step s
		WHERE s.order_id = ast_ticket.id
		  AND s.state = 'pending'
		  AND s.step_order = (
		    SELECT MIN(s2.step_order) FROM ast_ticket_approval_step s2
		    WHERE s2.order_id = ast_ticket.id AND s2.state = 'pending'
		  )
		  AND NOT EXISTS (
		    SELECT 1 FROM ast_ticket_approval_decision d
		    WHERE d.step_id = s.id AND d.actor_id = ?
		  )`
	if isAdmin {
		return q.Where(stepWhere+`)`, actorID)
	}
	if len(actorRoles) == 0 {
		return q.Where(stepWhere+` AND jsonb_array_length(s.approver_roles) = 0)`, actorID)
	}
	return q.Where(stepWhere+` AND (
		jsonb_array_length(s.approver_roles) = 0
		OR (s.mode IN ('single', 'any') AND EXISTS (
			SELECT 1 FROM jsonb_array_elements_text(s.approver_roles) ar(val) WHERE ar.val IN ?
		))
		OR (s.mode = 'all' AND EXISTS (
			SELECT 1 FROM jsonb_array_elements_text(s.approver_roles) ar(val)
			WHERE ar.val IN ?
			  AND NOT EXISTS (
			    SELECT 1 FROM ast_ticket_approval_decision dec
			    WHERE dec.step_id = s.id AND dec.decision = 'approved' AND dec.role_code = ar.val
			  )
		))
	))`, actorID, actorRoles, actorRoles)
}

func buildExecutionEligibleExpr(db *gorm.DB, actorID uuid.UUID, actorRoles []string, isAdmin bool) *gorm.DB {
	q := db.Where("ast_ticket.state IN ?", []string{domain.MountApproved, domain.MountExecuting})
	if isAdmin {
		return q.Where("EXISTS (SELECT 1 FROM ast_ticket_task t WHERE t.order_id = ast_ticket.id AND t.state NOT IN ('completed', 'canceled'))")
	}
	if len(actorRoles) == 0 {
		return q.Where(`EXISTS (
			SELECT 1 FROM ast_ticket_task t
			WHERE t.order_id = ast_ticket.id
			  AND t.state NOT IN ('completed', 'canceled')
			  AND (t.assignee_id = ? OR (t.assignee_id IS NULL AND jsonb_array_length(t.executor_roles) = 0))
		)`, actorID)
	}
	return q.Where(`EXISTS (
		SELECT 1 FROM ast_ticket_task t
		WHERE t.order_id = ast_ticket.id
		  AND t.state NOT IN ('completed', 'canceled')
		  AND (t.assignee_id = ? OR (t.assignee_id IS NULL AND (
		    jsonb_array_length(t.executor_roles) = 0
		    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.executor_roles) er(val) WHERE er.val IN ?)
		  )))
	)`, actorID, actorRoles)
}

func buildAcceptanceEligibleExpr(db *gorm.DB, actorID uuid.UUID, actorRoles []string, isAdmin bool) *gorm.DB {
	q := db.Where(`ast_ticket.state = ?
		AND (ast_ticket.acceptance_submitted_by IS NULL OR ast_ticket.acceptance_submitted_by <> ?)
		AND NOT EXISTS (SELECT 1 FROM ast_execution_fact f WHERE f.order_id = ast_ticket.id AND f.recorded_by = ?)`,
		domain.MountAcceptancePending, actorID, actorID)
	if isAdmin {
		return q
	}
	if len(actorRoles) == 0 {
		return q.Where("jsonb_array_length(coalesce(ast_ticket.workflow_snapshot->'acceptor_roles', '[]'::jsonb)) = 0")
	}
	return q.Where(`(
		jsonb_array_length(coalesce(ast_ticket.workflow_snapshot->'acceptor_roles', '[]'::jsonb)) = 0
		OR EXISTS (
			SELECT 1 FROM jsonb_array_elements_text(coalesce(ast_ticket.workflow_snapshot->'acceptor_roles', '[]'::jsonb)) acc(val)
			WHERE acc.val IN ?
		)
	)`, actorRoles)
}

func applyOrderVisibilityFilter(db *gorm.DB, viewer domain.WorkOrderViewer) *gorm.DB {
	if viewer.IsAdmin {
		return db
	}
	newSess := func() *gorm.DB {
		return db.Session(&gorm.Session{NewDB: true})
	}
	id := viewer.ActorID
	cond := newSess().Where(`(
		ast_ticket.created_by = ?
		OR ast_ticket.submitted_by = ?
		OR ast_ticket.approved_by = ?
		OR ast_ticket.started_by = ?
		OR ast_ticket.acceptance_submitted_by = ?
		OR ast_ticket.completed_by = ?
		OR ast_ticket.rejected_by = ?
		OR ast_ticket.canceled_by = ?
		OR EXISTS (SELECT 1 FROM ast_ticket_action a WHERE a.order_id = ast_ticket.id AND a.actor_id = ?)
		OR EXISTS (SELECT 1 FROM ast_ticket_approval_decision d WHERE d.order_id = ast_ticket.id AND d.actor_id = ?)
		OR EXISTS (SELECT 1 FROM ast_execution_fact f WHERE f.order_id = ast_ticket.id AND f.recorded_by = ?)
		OR (ast_ticket.state <> 'draft' AND EXISTS (SELECT 1 FROM ast_ticket_task tk WHERE tk.order_id = ast_ticket.id AND tk.assignee_id = ?))
	)`, id, id, id, id, id, id, id, id, id, id, id, id)
	if viewer.CanApprove {
		cond = cond.Or(buildApprovalPendingExpr(newSess(), id, viewer.ActorRoles, false))
	}
	if viewer.CanExecute {
		cond = cond.Or(buildExecutionEligibleExpr(newSess(), id, viewer.ActorRoles, false))
	}
	if viewer.CanAccept {
		cond = cond.Or(buildAcceptanceEligibleExpr(newSess(), id, viewer.ActorRoles, false))
	}
	return db.Where(cond)
}

func (r *mountRepository) CanViewOrder(ctx context.Context, orderID uuid.UUID, viewer domain.WorkOrderViewer) (bool, error) {
	if viewer.IsAdmin {
		return true, nil
	}
	var count int64
	db := applyOrderVisibilityFilter(
		r.DB(ctx).Model(&domain.MountOrder{}).Where("ast_ticket.id = ?", orderID),
		viewer,
	)
	err := db.Count(&count).Error
	return count > 0, err
}

func (r *mountRepository) EligibleUserIDsByPermissionAndRoles(ctx context.Context, permCodes []string, roleCodes []string, excludeUserIDs []uuid.UUID) ([]uuid.UUID, error) {
	db := r.DB(ctx).Table("users").
		Where("users.deleted_at IS NULL AND users.status = 1")
	if len(excludeUserIDs) > 0 {
		db = db.Where("users.id NOT IN ?", excludeUserIDs)
	}
	if len(permCodes) > 0 {
		db = db.Where(`EXISTS (
			SELECT 1 FROM sys_user_roles ur
			JOIN roles r ON r.id = ur.role_id AND r.status = 1 AND r.deleted_at IS NULL
			WHERE ur.user_id = users.id AND (
				r.code = 'admin'
				OR EXISTS (
					SELECT 1 FROM sys_role_permissions srp
					JOIN permissions p ON p.id = srp.permission_id AND p.deleted_at IS NULL
					WHERE srp.role_id = r.id AND p.code IN ?
				)
			)
		)`, permCodes)
	}
	if len(roleCodes) > 0 {
		db = db.Where(`EXISTS (
			SELECT 1 FROM sys_user_roles ur
			JOIN roles r ON r.id = ur.role_id AND r.status = 1 AND r.deleted_at IS NULL
			WHERE ur.user_id = users.id AND (r.code = 'admin' OR r.code IN ?)
		)`, roleCodes)
	}
	var ids []uuid.UUID
	err := db.Distinct("users.id").Pluck("users.id", &ids).Error
	return ids, err
}

func (r *mountRepository) UserDisplayNames(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]string, error) {
	out := make(map[uuid.UUID]string, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	type userNameRow struct {
		ID   uuid.UUID `gorm:"column:id"`
		Name string    `gorm:"column:name"`
	}
	var rows []userNameRow
	if err := r.DB(ctx).Table("users").
		Select("id, coalesce(nullif(nickname,''), username, '') AS name").
		Where("id IN ?", ids).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ID] = row.Name
	}
	return out, nil
}

func (r *mountRepository) OrderHasFacts(ctx context.Context, orderID uuid.UUID) (bool, error) {
	var count int64
	err := r.DB(ctx).Table("ast_execution_fact").Where("order_id = ?", orderID).Limit(1).Count(&count).Error
	return count > 0, err
}

func (r *mountRepository) List(ctx context.Context, q domain.ManagedQuery, filter domain.WorkOrderListFilter) ([]domain.MountOrder, int64, error) {
	db := r.DB(ctx).Model(&domain.MountOrder{})
	viewer := domain.WorkOrderViewer{
		ActorID:    filter.ActorID,
		ActorRoles: filter.ActorRoles,
		IsAdmin:    filter.IsAdmin,
		CanApprove: filter.CanApprove,
		CanExecute: filter.CanExecute,
		CanAccept:  filter.CanAccept,
	}
	db = applyOrderVisibilityFilter(db, viewer)
	if filter.State != "" {
		db = db.Where("state = ?", filter.State)
	}
	if filter.TaskType != "" {
		db = db.Where("EXISTS (SELECT 1 FROM ast_ticket_task t WHERE t.order_id = ast_ticket.id AND t.task_type = ?)", filter.TaskType)
	}
	newSess := func() *gorm.DB {
		return db.Session(&gorm.Session{NewDB: true})
	}
	switch filter.Scope {
	case "", "all":
	case "expiring_reservations":
		now := time.Now().UTC()
		db = expirableOrders(db).Where("reservation_expires_at > ? AND reservation_expires_at <= ?", now, now.Add(24*time.Hour))
	case "my_created":
		db = db.Where("ast_ticket.created_by = ?", filter.ActorID)
	case "my_approval":
		if !filter.CanApprove && !filter.IsAdmin {
			return []domain.MountOrder{}, 0, nil
		}
		db = db.Where(buildApprovalPendingExpr(newSess(), filter.ActorID, filter.ActorRoles, filter.IsAdmin))
	case "my_execution":
		if !filter.CanExecute && !filter.IsAdmin {
			return []domain.MountOrder{}, 0, nil
		}
		db = db.Where(buildExecutionEligibleExpr(newSess(), filter.ActorID, filter.ActorRoles, filter.IsAdmin))
	case "my_acceptance":
		if !filter.CanAccept && !filter.IsAdmin {
			return []domain.MountOrder{}, 0, nil
		}
		db = db.Where(buildAcceptanceEligibleExpr(newSess(), filter.ActorID, filter.ActorRoles, filter.IsAdmin))
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where(`(LOWER(number) LIKE LOWER(?) ESCAPE '\' OR LOWER(title) LIKE LOWER(?) ESCAPE '\' OR LOWER(notes) LIKE LOWER(?) ESCAPE '\')`,
			pattern, pattern, pattern)
	}
	items, total, err := managedPage[domain.MountOrder](db, q, "updated_at DESC, id DESC")
	if err != nil || len(items) == 0 {
		return items, total, err
	}
	orderIDs := make([]uuid.UUID, 0, len(items))
	for _, item := range items {
		orderIDs = append(orderIDs, item.ID)
	}
	var tasks []domain.WorkOrderTask
	if err := r.DB(ctx).Table("ast_ticket_task t").
		Joins("LEFT JOIN users u ON u.id = t.assignee_id").
		Select("t.*, coalesce(nullif(u.nickname,''), u.username, '') AS assignee_name").
		Where("t.order_id IN ?", orderIDs).
		Order("t.order_id ASC, t.stage_order ASC, t.sequence ASC, t.id ASC").Find(&tasks).Error; err != nil {
		return nil, 0, err
	}
	byOrder := make(map[uuid.UUID][]domain.WorkOrderTask, len(items))
	for _, task := range tasks {
		byOrder[task.OrderID] = append(byOrder[task.OrderID], task)
	}
	for i := range items {
		if rows := byOrder[items[i].ID]; rows != nil {
			items[i].Tasks = rows
		} else {
			items[i].Tasks = []domain.WorkOrderTask{}
		}
	}
	return items, total, nil
}

func (r *mountRepository) Order(ctx context.Context, id uuid.UUID) (*domain.MountOrder, []domain.WorkOrderTask, error) {
	var order domain.MountOrder
	if err := r.DB(ctx).Where("id = ?", id).First(&order).Error; err != nil {
		return nil, nil, err
	}
	tasks := make([]domain.WorkOrderTask, 0)
	if err := r.DB(ctx).Table("ast_ticket_task t").
		Joins("LEFT JOIN users u ON u.id = t.assignee_id").
		Select("t.*, coalesce(nullif(u.nickname,''), u.username, '') AS assignee_name").
		Where("t.order_id = ?", id).Order("t.stage_order ASC, t.sequence ASC, t.id ASC").Find(&tasks).Error; err != nil {
		return nil, nil, err
	}
	order.Tasks = tasks
	return &order, tasks, nil
}

func (r *mountRepository) Detail(ctx context.Context, id uuid.UUID) (*domain.MountOrder, []domain.WorkOrderTask, []domain.WorkOrderApprovalStep, []domain.MountAction, []domain.MountExecutionFact, error) {
	order, tasks, err := r.Order(ctx, id)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	steps, err := r.ApprovalStepsWithDecisions(ctx, id)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	actions := make([]domain.MountAction, 0)
	if err := r.DB(ctx).Table("ast_ticket_action a").
		Joins("LEFT JOIN users u ON u.id = a.actor_id").
		Select("a.*, coalesce(nullif(u.nickname,''), u.username, '') AS actor_name").
		Where("a.order_id = ?", id).Order("a.created_at DESC, a.id DESC").Find(&actions).Error; err != nil {
		return nil, nil, nil, nil, nil, err
	}
	facts, err := r.LatestFacts(ctx, id)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	return order, tasks, steps, actions, facts, nil
}

func (r *mountRepository) History(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountAction, int64, error) {
	db := r.DB(ctx).Table("ast_ticket_action a").
		Joins("LEFT JOIN users u ON u.id = a.actor_id").
		Select("a.*, coalesce(nullif(u.nickname,''), u.username, '') AS actor_name").
		Where("a.order_id = ?", id)
	return managedPage[domain.MountAction](db, q, "a.created_at DESC, a.id DESC")
}

func (r *mountRepository) ExecutionFacts(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountExecutionFact, int64, error) {
	db := r.DB(ctx).Model(&domain.MountExecutionFact{}).Where("order_id = ?", id)
	return managedPage[domain.MountExecutionFact](db, q, "recorded_at DESC, id DESC")
}

func (r *mountRepository) LatestFacts(ctx context.Context, orderID uuid.UUID) ([]domain.MountExecutionFact, error) {
	rows := make([]domain.MountExecutionFact, 0)
	err := r.DB(ctx).Where("order_id = ? AND is_latest = true", orderID).
		Order("recorded_at ASC, id ASC").Find(&rows).Error
	return rows, err
}

func (r *mountRepository) PositionHistory(ctx context.Context, deviceID uuid.UUID, q domain.ManagedQuery) ([]domain.MountPositionEvent, int64, error) {
	db := r.DB(ctx).Table("ast_device_position_history h").
		Joins("JOIN ast_ticket o ON o.id = h.order_id").
		Joins("JOIN ast_ticket_task t ON t.id = h.task_id").
		Joins("JOIN ast_ticket_action a ON a.id = h.action_id").
		Joins("LEFT JOIN users u ON u.id = a.actor_id").
		Joins("LEFT JOIN dc_location rack ON rack.uid = h.rack_id").
		Select(`h.*, o.number AS order_number, t.task_type, t.title AS task_title,
			coalesce(rack.name, '') AS rack_name, coalesce(nullif(u.nickname,''), u.username, '') AS actor_name`).
		Where("h.device_id = ?", deviceID)
	return managedPage[domain.MountPositionEvent](db, q, "h.effective_at DESC, h.id DESC")
}

func (r *mountRepository) IPHistory(ctx context.Context, deviceID uuid.UUID, q domain.ManagedQuery) ([]domain.MountDeviceIPEvent, int64, error) {
	db := r.DB(ctx).Table("ipam_ip_history h").
		Joins("JOIN ast_ticket o ON o.id = h.order_id").
		Joins("JOIN ast_ticket_task t ON t.id = h.task_id").
		Joins("JOIN ast_ticket_action a ON a.id = h.action_id").
		Joins("LEFT JOIN users u ON u.id = a.actor_id").
		Select(`h.*, o.number AS order_number, t.task_type, t.title AS task_title,
			coalesce(nullif(u.nickname,''), u.username, '') AS actor_name`).
		Where("h.device_id = ?", deviceID)
	return managedPage[domain.MountDeviceIPEvent](db, q, "h.effective_at DESC, h.id DESC")
}

type deviceProfileScan struct {
	ID                   uuid.UUID            `gorm:"column:id"`
	AssetCode            string               `gorm:"column:asset_code"`
	SerialNumber         string               `gorm:"column:serial_number"`
	ManufacturerName     string               `gorm:"column:manufacturer_name"`
	ModelName            string               `gorm:"column:model_name"`
	ConfigurationName    string               `gorm:"column:configuration_name"`
	HeightU              int                  `gorm:"column:height_u"`
	LifecycleState       string               `gorm:"column:lifecycle_state"`
	WarehouseID          *uuid.UUID           `gorm:"column:warehouse_id"`
	WarehouseName        string               `gorm:"column:warehouse_name"`
	CustodyPath          string               `gorm:"column:custody_path"`
	RackID               *uuid.UUID           `gorm:"column:rack_id"`
	RackName             string               `gorm:"column:rack_name"`
	RackPath             string               `gorm:"column:rack_path"`
	StartUnit            *int                 `gorm:"column:start_unit"`
	SecurityZoneID       *uuid.UUID           `gorm:"column:security_zone_id"`
	SecurityZoneName     string               `gorm:"column:security_zone_name"`
	ClaimedByOrderID     *uuid.UUID           `gorm:"column:claimed_by_order_id"`
	ClaimedOrderNumber   string               `gorm:"column:claimed_order_number"`
	Warranty             domain.WarrantyTerms `gorm:"embedded;embeddedPrefix:warranty_"`
	Version              int64                `gorm:"column:version"`
	ConfigurationVersion int64                `gorm:"column:configuration_version"`
}

func (s deviceProfileScan) toOption(ips []domain.WorkDeviceIP, hw []domain.HardwareGroup) domain.MountDeviceOption {
	return domain.MountDeviceOption{
		ID: s.ID, AssetCode: s.AssetCode, SerialNumber: s.SerialNumber,
		ManufacturerName: s.ManufacturerName, ModelName: s.ModelName, ConfigurationName: s.ConfigurationName,
		HeightU: s.HeightU, LifecycleState: s.LifecycleState,
		WarehouseID: s.WarehouseID, WarehouseName: s.WarehouseName, CustodyPath: s.CustodyPath,
		RackID: s.RackID, RackName: s.RackName, RackPath: s.RackPath, StartUnit: s.StartUnit,
		SecurityZoneID: s.SecurityZoneID, SecurityZoneName: s.SecurityZoneName,
		ClaimedByOrderID: s.ClaimedByOrderID, ClaimedOrderNumber: s.ClaimedOrderNumber,
		AllocatedIPs: ips, Hardware: hw, Warranty: s.Warranty, Version: s.Version, ConfigurationVersion: s.ConfigurationVersion,
	}
}

func deviceProfileQuery(db *gorm.DB) *gorm.DB {
	return db.Table("ast_device d").
		Joins("JOIN ast_device_model_revision v ON v.id = d.device_model_revision_id").
		Joins("JOIN ast_device_model m ON m.id = v.model_id").
		Joins("LEFT JOIN org_company mf ON mf.id = d.manufacturer_id").
		Joins("LEFT JOIN ast_receipt_baseline bl ON bl.device_id = d.id").
		Joins("LEFT JOIN ast_custody_location l ON l.id = d.current_custody_location_id").
		Joins("LEFT JOIN dc_bin b ON b.id = l.bin_id").
		Joins("LEFT JOIN dc_shelf s ON s.id = b.shelf_id").
		Joins("LEFT JOIN dc_warehouse w ON w.id = coalesce(l.warehouse_id, s.warehouse_id)").
		Joins(`LEFT JOIN LATERAL (
			SELECT u.rack_id, min(u.unit)::integer AS start_unit
			FROM dc_rack_unit_allocation u
			WHERE u.subject_id = d.id AND u.state = 'in_use' AND u.deleted_at IS NULL
			GROUP BY u.rack_id ORDER BY u.rack_id LIMIT 1
		) pos ON d.lifecycle_state = 'in_service'`).
		Joins("LEFT JOIN dc_location rack ON rack.uid = pos.rack_id").
		Joins("LEFT JOIN dc_location room ON room.uid = rack.parent").
		Joins("LEFT JOIN dc_location building ON building.uid = room.parent").
		Joins("LEFT JOIN dc_location center ON center.uid = building.parent").
		Joins("LEFT JOIN dc_rack_security_zone rz ON rz.rack_id = rack.uid").
		Joins("LEFT JOIN ipam_security_zone z ON z.id = rz.security_zone_id").
		Joins("LEFT JOIN ast_ticket_device_claim cl ON cl.device_id = d.id").
		Joins("LEFT JOIN ast_ticket co ON co.id = cl.order_id").
		Select(`d.id, d.asset_code, d.serial_number,
			coalesce(mf.name, '') AS manufacturer_name,
			coalesce(nullif(m.model_name,''), m.name) AS model_name,
			coalesce(v.name, '') AS configuration_name,
			coalesce(nullif((` + devicePhysicalSpecSQL + `)->>'height_u','')::integer, 0) AS height_u,
			d.lifecycle_state,
			coalesce(l.warehouse_id, s.warehouse_id) AS warehouse_id,
			coalesce(w.name, '') AS warehouse_name,
			concat_ws(' / ', w.name, s.name, b.name) AS custody_path,
			pos.rack_id, coalesce(rack.name, '') AS rack_name,
			concat_ws(' / ', center.name, building.name, room.name, rack.name) AS rack_path,
			pos.start_unit,
			rz.security_zone_id, coalesce(z.name, '') AS security_zone_name,
			cl.order_id AS claimed_by_order_id, coalesce(co.number, '') AS claimed_order_number,
			d.warranty_months, d.warranty_start_date, d.warranty_end_date, d.warranty_provider, d.warranty_contract_no, d.warranty_sla,
			d.version, d.configuration_version`)
}

func (r *mountRepository) hardwareGroupsByDevices(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID][]domain.HardwareGroup, error) {
	out := make(map[uuid.UUID][]domain.HardwareGroup, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var groups []domain.HardwareGroup
	err := r.DB(ctx).Raw(`SELECT a.device_id, v.id AS revision_id, m.kind, m.name, v.spec, count(*)::integer AS quantity
		FROM part_slot_allocation a
		JOIN part_item p ON p.id = a.part_item_id
		JOIN part_model_revision v ON v.id = p.part_model_revision_id
		JOIN part_model m ON m.id = v.model_id
		WHERE a.device_id IN ? AND a.ended_recorded_at IS NULL
		GROUP BY a.device_id, v.id, m.id
		ORDER BY a.device_id, m.kind, m.name, v.id`, ids).Scan(&groups).Error
	if err != nil {
		return nil, err
	}
	for _, g := range groups {
		out[g.DeviceID] = append(out[g.DeviceID], g)
	}
	return out, nil
}

func (r *mountRepository) Devices(ctx context.Context, q domain.ManagedQuery, filter domain.WorkDeviceFilter) ([]domain.MountDeviceOption, int64, error) {
	db := deviceProfileQuery(r.DB(ctx)).Where("cl.id IS NULL")
	switch filter.TaskType {
	case domain.TaskDeviceMount:
		db = db.Where(`d.lifecycle_state = 'in_stock'
			AND (` + devicePhysicalSpecSQL + `)->>'mounting_type' = 'rack'
			AND coalesce(nullif((` + devicePhysicalSpecSQL + `)->>'height_u','')::integer, 0) BETWEEN 1 AND 100`)
	case domain.TaskDeviceRelocate, domain.TaskDeviceManagementIP:
		db = db.Where("d.lifecycle_state = 'in_service' AND pos.rack_id IS NOT NULL")
	case domain.TaskDeviceOffboard:
		db = db.Where("d.lifecycle_state = 'in_service'")
	case domain.TaskDeviceConfiguration, domain.TaskDeviceWarranty, "":
		db = db.Where("d.lifecycle_state IN ('in_stock', 'in_service')")
	}
	if filter.RackID != nil && *filter.RackID != uuid.Nil {
		db = db.Where("pos.rack_id = ?", *filter.RackID)
	}
	if filter.WarehouseID != nil && *filter.WarehouseID != uuid.Nil {
		db = db.Where("coalesce(l.warehouse_id, s.warehouse_id) = ?", *filter.WarehouseID)
	}
	if filter.SecurityZoneID != nil && *filter.SecurityZoneID != uuid.Nil {
		db = db.Where("rz.security_zone_id = ?", *filter.SecurityZoneID)
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where(`(
			LOWER(d.serial_number) LIKE LOWER(?) ESCAPE '\'
			OR LOWER(coalesce(nullif(m.model_name,''), m.name)) LIKE LOWER(?) ESCAPE '\'
			OR LOWER(coalesce(mf.name, '')) LIKE LOWER(?) ESCAPE '\'
			OR LOWER(coalesce(rack.name, '')) LIKE LOWER(?) ESCAPE '\'
			OR LOWER(coalesce(w.name, '')) LIKE LOWER(?) ESCAPE '\'
			OR LOWER(d.asset_code) LIKE LOWER(?) ESCAPE '\'
			OR EXISTS (
				SELECT 1 FROM ipam_allocation ia
				JOIN ipam_ip_address ip ON ip.id = ia.address_id
				WHERE ia.device_id = d.id AND ip.allocation_state = 'in_use'
				  AND host('0.0.0.0'::inet + ip.ip_integer) LIKE ? ESCAPE '\'
			)
		)`, pattern, pattern, pattern, pattern, pattern, pattern, pattern)
	}
	rows, total, err := managedPage[deviceProfileScan](db, q, "d.created_at DESC, d.id DESC")
	if err != nil {
		return nil, 0, err
	}
	ids := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	ips, err := r.DeviceIPsByDevices(ctx, ids)
	if err != nil {
		return nil, 0, err
	}
	hw, err := r.hardwareGroupsByDevices(ctx, ids)
	if err != nil {
		return nil, 0, err
	}
	out := make([]domain.MountDeviceOption, 0, len(rows))
	for _, row := range rows {
		out = append(out, row.toOption(ips[row.ID], hw[row.ID]))
	}
	return out, total, nil
}

func (r *mountRepository) DeviceProfiles(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.MountDeviceOption, error) {
	out := make(map[uuid.UUID]domain.MountDeviceOption, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []deviceProfileScan
	if err := deviceProfileQuery(r.DB(ctx)).Where("d.id IN ?", ids).Scan(&rows).Error; err != nil {
		return nil, err
	}
	ips, err := r.DeviceIPsByDevices(ctx, ids)
	if err != nil {
		return nil, err
	}
	hw, err := r.hardwareGroupsByDevices(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ID] = row.toOption(ips[row.ID], hw[row.ID])
	}
	return out, nil
}

func (r *mountRepository) LocationNames(ctx context.Context, warehouseIDs, binIDs []uuid.UUID) (map[uuid.UUID]string, map[uuid.UUID]string, error) {
	whMap := make(map[uuid.UUID]string, len(warehouseIDs))
	binMap := make(map[uuid.UUID]string, len(binIDs))
	if len(warehouseIDs) > 0 {
		type whRow struct {
			ID   uuid.UUID `gorm:"column:id"`
			Name string    `gorm:"column:name"`
		}
		var rows []whRow
		if err := r.DB(ctx).Table("dc_warehouse").Select("id, name").Where("id IN ?", warehouseIDs).Scan(&rows).Error; err != nil {
			return nil, nil, err
		}
		for _, row := range rows {
			whMap[row.ID] = row.Name
		}
	}
	if len(binIDs) > 0 {
		type binRow struct {
			ID   uuid.UUID `gorm:"column:id"`
			Path string    `gorm:"column:path"`
		}
		var rows []binRow
		if err := r.DB(ctx).Table("dc_bin b").
			Joins("LEFT JOIN dc_shelf s ON s.id = b.shelf_id").
			Joins("LEFT JOIN dc_warehouse w ON w.id = s.warehouse_id").
			Select("b.id, concat_ws(' / ', w.name, s.name, b.name) AS path").
			Where("b.id IN ?", binIDs).Scan(&rows).Error; err != nil {
			return nil, nil, err
		}
		for _, row := range rows {
			binMap[row.ID] = row.Path
		}
	}
	return whMap, binMap, nil
}

func (r *mountRepository) DeviceSpecSummaries(ctx context.Context, deviceIDs []uuid.UUID) (map[uuid.UUID]domain.AssetDevice, error) {
	out := make(map[uuid.UUID]domain.AssetDevice, len(deviceIDs))
	if len(deviceIDs) == 0 {
		return out, nil
	}
	var rows []domain.AssetDevice
	if err := r.DB(ctx).Where("id IN ?", deviceIDs).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ID] = row
	}
	return out, nil
}

type rackScan struct {
	ID               uuid.UUID  `gorm:"column:id"`
	Name             string     `gorm:"column:name"`
	Path             string     `gorm:"column:path"`
	Type             string     `gorm:"column:type"`
	ParentID         *uuid.UUID `gorm:"column:parent_id"`
	DatacenterID     *uuid.UUID `gorm:"column:datacenter_id"`
	DatacenterName   string     `gorm:"column:datacenter_name"`
	BuildingID       *uuid.UUID `gorm:"column:building_id"`
	BuildingName     string     `gorm:"column:building_name"`
	RoomID           *uuid.UUID `gorm:"column:room_id"`
	RoomName         string     `gorm:"column:room_name"`
	HeightU          int        `gorm:"column:height_u"`
	FreeUnits        int        `gorm:"column:free_units"`
	SecurityZoneID   *uuid.UUID `gorm:"column:security_zone_id"`
	SecurityZoneName string     `gorm:"column:security_zone_name"`
	Active           bool       `gorm:"column:active"`
}

func rackBaseQuery(db *gorm.DB) *gorm.DB {
	return db.Table("dc_location rack").
		Joins("LEFT JOIN dc_location room ON room.uid = rack.parent").
		Joins("LEFT JOIN dc_location building ON building.uid = room.parent").
		Joins("LEFT JOIN dc_location center ON center.uid = building.parent").
		Joins("LEFT JOIN dc_rack_security_zone rz ON rz.rack_id = rack.uid").
		Joins("LEFT JOIN ipam_security_zone z ON z.id = rz.security_zone_id AND z.deleted_at IS NULL AND z.status = 1").
		Where("rack.type = 'rack' AND rack.deleted_at IS NULL").
		Select(`rack.uid AS id, rack.name,
			concat_ws(' / ', center.name, building.name, room.name, rack.name) AS path,
			'rack' AS type,
			rack.parent AS parent_id,
			center.uid AS datacenter_id, coalesce(center.name, '') AS datacenter_name,
			building.uid AS building_id, coalesce(building.name, '') AS building_name,
			room.uid AS room_id, coalesce(room.name, '') AS room_name,
			coalesce(nullif(rack.ext->>'height_u','')::integer, 0) AS height_u,
			greatest(coalesce(nullif(rack.ext->>'height_u','')::integer, 0) - (
				SELECT count(*)::integer FROM dc_rack_unit_allocation u WHERE u.rack_id = rack.uid AND u.deleted_at IS NULL
			), 0) AS free_units,
			z.id AS security_zone_id, coalesce(z.name, '') AS security_zone_name,
			(rack.status = 1 AND rack.deleted_at IS NULL) AS active`)
}

func (r *mountRepository) Racks(ctx context.Context, q domain.ManagedQuery, filter domain.WorkRackFilter) ([]domain.MountRackOption, int64, error) {
	switch filter.Level {
	case "datacenter", "building", "room":
		type nodeScan struct {
			ID       uuid.UUID  `gorm:"column:id"`
			Name     string     `gorm:"column:name"`
			Type     string     `gorm:"column:type"`
			ParentID *uuid.UUID `gorm:"column:parent_id"`
		}
		db := r.DB(ctx).Table("dc_location n").
			Where("n.type = ? AND n.status = 1 AND n.deleted_at IS NULL", filter.Level).
			Select("n.uid AS id, n.name, n.type, n.parent AS parent_id")
		if filter.ParentID != nil {
			db = db.Where("n.parent = ?", *filter.ParentID)
		}
		if q.Search != "" {
			db = db.Where(`LOWER(n.name) LIKE LOWER(?) ESCAPE '\'`, containsPattern(q.Search))
		}
		rows, total, err := managedPage[nodeScan](db, q, "n.name ASC, n.uid ASC")
		if err != nil {
			return nil, 0, err
		}
		out := make([]domain.MountRackOption, 0, len(rows))
		for _, row := range rows {
			out = append(out, domain.MountRackOption{
				ID:       row.ID,
				Name:     row.Name,
				Path:     row.Name,
				Type:     row.Type,
				ParentID: row.ParentID,
				Active:   true,
			})
		}
		return out, total, nil
	}

	db := rackBaseQuery(r.DB(ctx)).Where("rack.status = 1")
	if filter.RackID != nil {
		db = db.Where("rack.uid = ?", *filter.RackID)
	}
	if filter.RoomID != nil {
		db = db.Where("rack.parent = ?", *filter.RoomID)
	} else if filter.ParentID != nil {
		db = db.Where("rack.parent = ?", *filter.ParentID)
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where(`(LOWER(rack.name) LIKE LOWER(?) ESCAPE '\' OR LOWER(concat_ws(' / ', center.name, building.name, room.name, rack.name)) LIKE LOWER(?) ESCAPE '\')`,
			pattern, pattern)
	}
	rows, total, err := managedPage[rackScan](db, q, "path ASC, rack.uid ASC")
	if err != nil {
		return nil, 0, err
	}
	out := make([]domain.MountRackOption, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.MountRackOption(row))
	}
	return out, total, nil
}

func (r *mountRepository) RackInfos(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.MountRackOption, error) {
	out := make(map[uuid.UUID]domain.MountRackOption, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []rackScan
	if err := rackBaseQuery(r.DB(ctx)).Where("rack.uid IN ?", ids).Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ID] = domain.MountRackOption(row)
	}
	return out, nil
}

func (r *mountRepository) RackUnits(ctx context.Context, rackID uuid.UUID) ([]domain.RackUnitSlot, error) {
	var rack rackScan
	if err := rackBaseQuery(r.DB(ctx)).Where("rack.uid = ?", rackID).Scan(&rack).Error; err != nil {
		return nil, err
	}
	if rack.ID == uuid.Nil {
		return nil, domain.ErrManagedNotFound
	}
	type allocRow struct {
		Unit        int        `gorm:"column:unit"`
		State       string     `gorm:"column:state"`
		SubjectID   uuid.UUID  `gorm:"column:subject_id"`
		OrderID     *uuid.UUID `gorm:"column:order_id"`
		TaskID      *uuid.UUID `gorm:"column:task_id"`
		AssetCode   string     `gorm:"column:asset_code"`
		DeviceLabel string     `gorm:"column:device_label"`
		OrderNumber string     `gorm:"column:order_number"`
	}
	var rows []allocRow
	if err := r.DB(ctx).Table("dc_rack_unit_allocation u").
		Joins("LEFT JOIN ast_device d ON d.id = u.subject_id").
		Joins("LEFT JOIN ast_device_model_revision v ON v.id = d.device_model_revision_id").
		Joins("LEFT JOIN ast_device_model m ON m.id = v.model_id").
		Joins("LEFT JOIN org_company mfr ON mfr.id = d.manufacturer_id").
		Joins("LEFT JOIN ast_ticket o ON o.id = u.order_id").
		Select(`u.unit, u.state, u.subject_id, u.order_id, u.task_id,
			coalesce(d.asset_code, '') AS asset_code,
			concat_ws(' · ',
				nullif(trim(concat_ws(' ', nullif(mfr.name, ''), nullif(coalesce(nullif(m.model_name,''), m.name), ''))), ''),
				CASE WHEN coalesce(d.serial_number, '') <> '' THEN 'SN:' || d.serial_number END
			) AS device_label,
			coalesce(o.number, '') AS order_number`).
		Where("u.rack_id = ? AND u.deleted_at IS NULL", rackID).
		Order("u.unit ASC").Scan(&rows).Error; err != nil {
		return nil, err
	}
	byUnit := make(map[int]allocRow, len(rows))
	for _, row := range rows {
		byUnit[row.Unit] = row
	}
	slots := make([]domain.RackUnitSlot, 0, rack.HeightU)
	for unit := 1; unit <= rack.HeightU; unit++ {
		if row, ok := byUnit[unit]; ok {
			subj := row.SubjectID
			slots = append(slots, domain.RackUnitSlot{
				Unit: unit, State: row.State, Available: false,
				SubjectID: &subj, OrderID: row.OrderID, TaskID: row.TaskID,
				AssetCode: row.AssetCode, DeviceLabel: row.DeviceLabel, OrderNumber: row.OrderNumber,
			})
			continue
		}
		slots = append(slots, domain.RackUnitSlot{Unit: unit, State: "free", Available: true})
	}
	return slots, nil
}

func (r *mountRepository) RackUnitAllocationsByRack(ctx context.Context, rackIDs []uuid.UUID) (map[uuid.UUID][]domain.RackUnitAllocation, error) {
	out := make(map[uuid.UUID][]domain.RackUnitAllocation, len(rackIDs))
	if len(rackIDs) == 0 {
		return out, nil
	}
	var rows []domain.RackUnitAllocation
	if err := r.DB(ctx).Where("rack_id IN ? AND deleted_at IS NULL", rackIDs).
		Order("rack_id ASC, unit ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.RackID] = append(out[row.RackID], row)
	}
	return out, nil
}

func (r *mountRepository) Subnets(ctx context.Context, q domain.ManagedQuery, zoneID *uuid.UUID, usage string) ([]domain.Subnet, int64, error) {
	db := r.DB(ctx).Model(&domain.Subnet{}).Where("status = 1 AND is_allocatable = true AND deleted_at IS NULL")
	if zoneID != nil && *zoneID != uuid.Nil {
		db = db.Where("security_zone_id = ?", *zoneID)
	}
	if usage != "" {
		db = db.Where("usage_type = ?", usage)
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where(`(LOWER(name) LIKE LOWER(?) ESCAPE '\' OR cidr::text LIKE ? ESCAPE '\')`, pattern, pattern)
	}
	return managedPage[domain.Subnet](db, q, "name ASC, created_at DESC, id DESC")
}

func (r *mountRepository) SubnetsByIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.Subnet, error) {
	out := make(map[uuid.UUID]domain.Subnet, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []domain.Subnet
	if err := r.DB(ctx).Where("id IN ?", ids).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ID] = row
	}
	return out, nil
}

func (r *mountRepository) AddressesByIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.IPAddress, error) {
	out := make(map[uuid.UUID]domain.IPAddress, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []domain.IPAddress
	if err := r.DB(ctx).Where("id IN ?", ids).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ID] = row
	}
	return out, nil
}

func (r *mountRepository) AddressesByIP(ctx context.Context, pairs []domain.ScopeAddressKey) (map[domain.ScopeAddressKey]domain.IPAddress, error) {
	out := make(map[domain.ScopeAddressKey]domain.IPAddress, len(pairs))
	if len(pairs) == 0 {
		return out, nil
	}
	scopes := make([]uuid.UUID, 0, len(pairs))
	ints := make([]int64, 0, len(pairs))
	wanted := make(map[domain.ScopeAddressKey]bool, len(pairs))
	for _, p := range pairs {
		if !wanted[p] {
			wanted[p] = true
			scopes = append(scopes, p.ScopeID)
			ints = append(ints, p.IPInteger)
		}
	}
	var rows []domain.IPAddress
	if err := r.DB(ctx).Where("network_scope_id IN ? AND ip_integer IN ?", scopes, ints).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		key := domain.ScopeAddressKey{ScopeID: row.NetworkScopeID, IPInteger: row.IPInteger}
		if wanted[key] {
			out[key] = row
		}
	}
	return out, nil
}

func (r *mountRepository) ConflictedAddressIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]bool, error) {
	out := make(map[uuid.UUID]bool, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var conflicted []uuid.UUID
	if err := r.DB(ctx).Table("ipam_conflict").Where("address_id IN ? AND resolved_at IS NULL AND deleted_at IS NULL", ids).
		Pluck("address_id", &conflicted).Error; err != nil {
		return nil, err
	}
	for _, id := range conflicted {
		out[id] = true
	}
	return out, nil
}

func (r *mountRepository) DeviceClaimsByDevices(ctx context.Context, deviceIDs []uuid.UUID) (map[uuid.UUID]domain.MountDeviceClaim, error) {
	out := make(map[uuid.UUID]domain.MountDeviceClaim, len(deviceIDs))
	if len(deviceIDs) == 0 {
		return out, nil
	}
	var rows []domain.MountDeviceClaim
	if err := r.DB(ctx).Where("device_id IN ?", deviceIDs).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.DeviceID] = row
	}
	return out, nil
}

func (r *mountRepository) CreateOrder(ctx context.Context, order *domain.MountOrder, tasks []domain.WorkOrderTask) error {
	db := r.DB(ctx)
	if err := db.Create(order).Error; err != nil {
		return err
	}
	if len(tasks) > 0 {
		if err := db.Create(&tasks).Error; err != nil {
			return err
		}
	}
	order.Tasks = tasks
	return nil
}

func (r *mountRepository) UpdateDraft(ctx context.Context, order *domain.MountOrder, expectedVersion int64, tasks []domain.WorkOrderTask) error {
	db := r.DB(ctx)
	now := time.Now().UTC()
	res := db.Model(&domain.MountOrder{}).
		Where("id = ? AND version = ? AND state = ?", order.ID, expectedVersion, domain.MountDraft).
		Updates(map[string]any{
			"order_kind":           order.OrderKind,
			"title":                order.Title,
			"notes":                order.Notes,
			"workflow_template_id": order.WorkflowTemplateID,
			"workflow_snapshot":    order.WorkflowSnapshot,
			"version":              gorm.Expr("version + 1"),
			"updated_at":           now,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		var existing domain.MountOrder
		if err := db.Select("id, state, version").First(&existing, "id = ?", order.ID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return domain.ErrManagedNotFound
			}
			return err
		}
		if existing.State != domain.MountDraft {
			return fmt.Errorf("work order %s is not editable in state %s: %w", order.ID, existing.State, domain.ErrEditRevisionConflict)
		}
		return domain.ErrEditRevisionConflict
	}
	if err := db.Where("order_id = ?", order.ID).Delete(&domain.WorkOrderTask{}).Error; err != nil {
		return err
	}
	if len(tasks) > 0 {
		if err := db.Create(&tasks).Error; err != nil {
			return err
		}
	}
	order.Version = expectedVersion + 1
	order.UpdatedAt = now
	order.Tasks = tasks
	return nil
}

func (r *mountRepository) UpdateOrderState(ctx context.Context, order *domain.MountOrder, expectedVersion int64, fields map[string]any) error {
	updates := make(map[string]any, len(fields)+2)
	for k, v := range fields {
		updates[k] = v
	}
	now := time.Now().UTC()
	updates["version"] = gorm.Expr("version + 1")
	updates["updated_at"] = now
	res := r.DB(ctx).Model(&domain.MountOrder{}).Where("id = ? AND version = ?", order.ID, expectedVersion).Updates(updates)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return domain.ErrEditRevisionConflict
	}
	var refreshed domain.MountOrder
	if err := r.DB(ctx).Where("id = ?", order.ID).First(&refreshed).Error; err != nil {
		return err
	}
	*order = refreshed
	return nil
}

func (r *mountRepository) ReplaceApprovalSteps(ctx context.Context, orderID uuid.UUID, steps []domain.WorkOrderApprovalStep) error {
	db := r.DB(ctx)
	if err := db.Where("order_id = ?", orderID).Delete(&domain.WorkOrderApprovalDecision{}).Error; err != nil {
		return err
	}
	if err := db.Where("order_id = ?", orderID).Delete(&domain.WorkOrderApprovalStep{}).Error; err != nil {
		return err
	}
	if len(steps) == 0 {
		return nil
	}
	return db.Create(&steps).Error
}

func (r *mountRepository) ApprovalStepsWithDecisions(ctx context.Context, orderID uuid.UUID) ([]domain.WorkOrderApprovalStep, error) {
	steps := make([]domain.WorkOrderApprovalStep, 0)
	if err := r.DB(ctx).Table("ast_ticket_approval_step s").
		Joins("LEFT JOIN users u ON u.id = s.acted_by").
		Select("s.*, coalesce(nullif(u.nickname,''), u.username, '') AS acted_by_name").
		Where("s.order_id = ?", orderID).
		Order("s.step_order ASC, s.id ASC").
		Find(&steps).Error; err != nil {
		return nil, err
	}
	if len(steps) == 0 {
		return steps, nil
	}
	decisions := make([]domain.WorkOrderApprovalDecision, 0)
	if err := r.DB(ctx).Table("ast_ticket_approval_decision d").
		Joins("LEFT JOIN users u ON u.id = d.actor_id").
		Select("d.*, coalesce(nullif(u.nickname,''), u.username, '') AS actor_name").
		Where("d.order_id = ?", orderID).
		Order("d.step_order ASC, d.created_at ASC, d.id ASC").
		Find(&decisions).Error; err != nil {
		return nil, err
	}
	byStep := make(map[uuid.UUID][]domain.WorkOrderApprovalDecision, len(steps))
	for _, dec := range decisions {
		byStep[dec.StepID] = append(byStep[dec.StepID], dec)
	}
	for i := range steps {
		if rows := byStep[steps[i].ID]; rows != nil {
			steps[i].Decisions = rows
		} else {
			steps[i].Decisions = []domain.WorkOrderApprovalDecision{}
		}
	}
	return steps, nil
}

func (r *mountRepository) RecordApprovalDecision(ctx context.Context, decision *domain.WorkOrderApprovalDecision) error {
	if decision.ID == uuid.Nil {
		decision.ID = nextWorkID()
	}
	return r.DB(ctx).Create(decision).Error
}

func (r *mountRepository) UpdateApprovalStep(ctx context.Context, stepID uuid.UUID, fields map[string]any) error {
	res := r.DB(ctx).Model(&domain.WorkOrderApprovalStep{}).Where("id = ?", stepID).Updates(fields)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return domain.ErrManagedNotFound
	}
	return nil
}

func (r *mountRepository) UpdateTask(ctx context.Context, taskID uuid.UUID, fields map[string]any) error {
	updates := make(map[string]any, len(fields)+1)
	for k, v := range fields {
		updates[k] = v
	}
	updates["updated_at"] = time.Now().UTC()
	res := r.DB(ctx).Model(&domain.WorkOrderTask{}).Where("id = ?", taskID).Updates(updates)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return domain.ErrManagedNotFound
	}
	return nil
}

func (r *mountRepository) ClaimTask(ctx context.Context, taskID, actorID uuid.UUID, at time.Time) (bool, error) {
	res := r.DB(ctx).Model(&domain.WorkOrderTask{}).
		Where("id = ? AND assignee_id IS NULL AND state NOT IN ?", taskID, []string{domain.TaskCompleted, domain.TaskCanceled}).
		Updates(map[string]any{
			"assignee_id": actorID,
			"assigned_by": actorID,
			"assigned_at": at,
			"updated_at":  at,
		})
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected == 1, nil
}

func (r *mountRepository) OrderExecutionActorIDs(ctx context.Context, orderID uuid.UUID) ([]uuid.UUID, error) {
	var actorIDs []uuid.UUID
	err := r.DB(ctx).Table("ast_execution_fact").
		Distinct("recorded_by").
		Where("order_id = ?", orderID).
		Pluck("recorded_by", &actorIDs).Error
	return actorIDs, err
}

func (r *mountRepository) MarkTaskCanceled(ctx context.Context, taskID uuid.UUID, actorID uuid.UUID, reason string, at time.Time) error {
	res := r.DB(ctx).Model(&domain.WorkOrderTask{}).Where("id = ? AND canceled_at IS NULL", taskID).
		Updates(map[string]any{
			"state":         domain.TaskCanceled,
			"canceled_at":   at,
			"canceled_by":   actorID,
			"cancel_reason": reason,
			"updated_at":    at,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return domain.ErrEditRevisionConflict
	}
	return nil
}

func (r *mountRepository) RecordAction(ctx context.Context, action *domain.MountAction) error {
	if action.ID == uuid.Nil {
		action.ID = nextWorkID()
	}
	return r.DB(ctx).Create(action).Error
}

func (r *mountRepository) RecordOutbox(ctx context.Context, events ...domain.LifecycleOutbox) error {
	if len(events) == 0 {
		return nil
	}
	for i := range events {
		if events[i].ID == uuid.Nil {
			events[i].ID = nextWorkID()
		}
	}
	return r.DB(ctx).Create(&events).Error
}

func (r *mountRepository) UpsertLatestFact(ctx context.Context, fact *domain.MountExecutionFact) error {
	db := r.DB(ctx)
	if fact.ID == uuid.Nil {
		fact.ID = nextWorkID()
	}
	if err := db.Model(&domain.MountExecutionFact{}).
		Where("task_id = ? AND subject_key = ? AND is_latest = true", fact.TaskID, fact.SubjectKey).
		Update("is_latest", false).Error; err != nil {
		return err
	}
	fact.IsLatest = true
	return db.Create(fact).Error
}

func (r *mountRepository) ClaimDevice(ctx context.Context, orderID, taskID, deviceID uuid.UUID, kind string) error {
	db := r.DB(ctx)
	now := time.Now().UTC()
	claim := domain.MountDeviceClaim{
		ID: nextWorkID(), OrderID: orderID, DeviceID: deviceID, ClaimKind: kind, CreatedAt: now,
	}
	if err := db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "device_id"}}, DoNothing: true}).Create(&claim).Error; err != nil {
		return err
	}
	var current domain.MountDeviceClaim
	if err := db.Where("device_id = ?", deviceID).First(&current).Error; err != nil {
		return err
	}
	if current.OrderID != orderID {
		return gorm.ErrDuplicatedKey
	}
	taskClaim := domain.WorkOrderTaskDeviceClaim{
		ID: nextWorkID(), OrderID: orderID, TaskID: taskID, DeviceID: deviceID, ClaimKind: kind, CreatedAt: now,
	}
	return db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "task_id"}, {Name: "device_id"}},
		DoNothing: true,
	}).Create(&taskClaim).Error
}

func (r *mountRepository) ReleaseTaskClaims(ctx context.Context, orderID, taskID uuid.UUID) error {
	db := r.DB(ctx)
	if err := db.Where("order_id = ? AND task_id = ?", orderID, taskID).Delete(&domain.WorkOrderTaskDeviceClaim{}).Error; err != nil {
		return err
	}
	return db.Exec(`DELETE FROM ast_ticket_device_claim c
		WHERE c.order_id = ? AND NOT EXISTS (
			SELECT 1 FROM ast_ticket_task_device_claim tc
			WHERE tc.order_id = c.order_id AND tc.device_id = c.device_id
		)`, orderID).Error
}

func (r *mountRepository) ReleaseAllOrderClaims(ctx context.Context, orderID uuid.UUID) error {
	db := r.DB(ctx)
	if err := db.Where("order_id = ?", orderID).Delete(&domain.WorkOrderTaskDeviceClaim{}).Error; err != nil {
		return err
	}
	return db.Where("order_id = ?", orderID).Delete(&domain.MountDeviceClaim{}).Error
}

func (r *mountRepository) ReserveRackUnits(ctx context.Context, units []domain.RackUnitAllocation) error {
	if len(units) == 0 {
		return nil
	}
	for i := range units {
		if units[i].ID == uuid.Nil {
			units[i].ID = nextWorkID()
		}
	}
	return r.DB(ctx).Create(&units).Error
}

func (r *mountRepository) ReleaseTaskRackUnits(ctx context.Context, orderID, taskID uuid.UUID) error {
	return r.DB(ctx).Unscoped().Where("order_id = ? AND task_id = ? AND state = ?", orderID, taskID, "reserved").
		Delete(&domain.RackUnitAllocation{}).Error
}

func (r *mountRepository) ReleaseOrderRackUnits(ctx context.Context, orderID uuid.UUID) error {
	return r.DB(ctx).Unscoped().Where("order_id = ? AND state = ?", orderID, "reserved").
		Delete(&domain.RackUnitAllocation{}).Error
}

func (r *mountRepository) DeleteDeviceRackUnitsOutside(ctx context.Context, deviceID, rackID uuid.UUID, keepStart, keepHeight int) error {
	keepEnd := keepStart + keepHeight - 1
	return r.DB(ctx).Unscoped().
		Where("subject_id = ? AND state = ? AND NOT (rack_id = ? AND unit BETWEEN ? AND ?)",
			deviceID, "in_use", rackID, keepStart, keepEnd).
		Delete(&domain.RackUnitAllocation{}).Error
}

func (r *mountRepository) PromoteTaskRackUnits(ctx context.Context, orderID, taskID uuid.UUID) error {
	return r.DB(ctx).Model(&domain.RackUnitAllocation{}).
		Where("order_id = ? AND task_id = ? AND state = ?", orderID, taskID, "reserved").
		Updates(map[string]any{"state": "in_use", "updated_at": time.Now().UTC()}).Error
}

func (r *mountRepository) DeleteRackUnitsByDevice(ctx context.Context, deviceID uuid.UUID) ([]domain.RackUnitAllocation, error) {
	db := r.DB(ctx)
	var rows []domain.RackUnitAllocation
	if err := db.Where("subject_id = ? AND state = ? AND deleted_at IS NULL", deviceID, "in_use").
		Order("rack_id ASC, unit ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) > 0 {
		if err := db.Unscoped().Where("subject_id = ? AND state = ?", deviceID, "in_use").
			Delete(&domain.RackUnitAllocation{}).Error; err != nil {
			return nil, err
		}
	}
	return rows, nil
}

func (r *mountRepository) AppendPositionHistory(ctx context.Context, events ...domain.MountPositionEvent) error {
	if len(events) == 0 {
		return nil
	}
	for i := range events {
		if events[i].ID == uuid.Nil {
			events[i].ID = nextWorkID()
		}
	}
	return r.DB(ctx).Create(&events).Error
}

func (r *mountRepository) AppendIPHistory(ctx context.Context, events ...domain.MountIPEvent) error {
	if len(events) == 0 {
		return nil
	}
	for i := range events {
		if events[i].ID == uuid.Nil {
			events[i].ID = nextWorkID()
		}
	}
	return r.DB(ctx).Create(&events).Error
}

func expirableOrders(db *gorm.DB) *gorm.DB {
	return db.Where(`(state IN ? OR (state = ? AND NOT EXISTS (SELECT 1 FROM ast_execution_fact f WHERE f.order_id = ast_ticket.id)))`,
		[]string{domain.MountSubmitted, domain.MountApproved}, domain.MountExecuting)
}

func (r *mountRepository) ExpiredApprovedOrders(ctx context.Context, now time.Time, limit int) ([]uuid.UUID, error) {
	ids := make([]uuid.UUID, 0)
	err := expirableOrders(r.DB(ctx).Model(&domain.MountOrder{})).
		Where("reservation_expires_at <= ?", now).
		Order("reservation_expires_at ASC").Limit(max(1, limit)).Pluck("id", &ids).Error
	return ids, err
}

func (r *mountRepository) SetDevicesLifecycle(ctx context.Context, deviceIDs []uuid.UUID, fromState, toState string, clearCustody bool, custodyID *uuid.UUID, expectedVersions map[uuid.UUID]int64) error {
	db := r.DB(ctx)
	now := time.Now().UTC()
	for _, id := range deviceIDs {
		updates := map[string]any{
			"lifecycle_state": toState,
			"version":         gorm.Expr("version + 1"),
			"updated_at":      now,
		}
		if clearCustody {
			updates["current_custody_location_id"] = nil
		} else if custodyID != nil {
			updates["current_custody_location_id"] = *custodyID
		}
		q := db.Model(&domain.AssetDevice{}).Where("id = ? AND lifecycle_state = ?", id, fromState)
		if ver, ok := expectedVersions[id]; ok {
			q = q.Where("version = ?", ver)
		}
		res := q.Updates(updates)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return domain.ErrEditRevisionConflict
		}
	}
	return nil
}

func (r *mountRepository) UpdateDeviceWarranty(ctx context.Context, deviceID, contractID, orderID uuid.UUID, terms domain.WarrantyTerms, expectedVersion int64) error {
	now := time.Now().UTC()
	db := r.DB(ctx)
	if err := db.Exec("INSERT INTO ast_maintenance_contract(id,order_id,registered_at,warranty) VALUES(?,?,?,?::jsonb) ON CONFLICT(id) DO NOTHING", contractID, orderID, now, datatypes.NewJSONType(terms)).Error; err != nil {
		return err
	}
	if err := db.Exec("INSERT INTO ast_device_maintenance_contract(device_id,contract_id) VALUES(?,?)", deviceID, contractID).Error; err != nil {
		return err
	}
	res := r.DB(ctx).Model(&domain.AssetDevice{}).
		Where("id = ? AND version = ?", deviceID, expectedVersion).
		Updates(map[string]any{
			"current_maintenance_contract_id": contractID,
			"warranty_months":                 terms.Months,
			"warranty_start_date":             terms.StartDate,
			"warranty_end_date":               terms.EndDate,
			"warranty_provider":               terms.Provider,
			"warranty_contract_no":            terms.ContractNo,
			"warranty_sla":                    terms.SLA,
			"version":                         gorm.Expr("version + 1"),
			"updated_at":                      now,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return domain.ErrEditRevisionConflict
	}
	return nil
}

func (r *mountRepository) BumpDeviceVersion(ctx context.Context, deviceID uuid.UUID, expectedVersion int64) error {
	now := time.Now().UTC()
	res := r.DB(ctx).Model(&domain.AssetDevice{}).
		Where("id = ? AND version = ?", deviceID, expectedVersion).
		Updates(map[string]any{
			"version":    gorm.Expr("version + 1"),
			"updated_at": now,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return domain.ErrEditRevisionConflict
	}
	return nil
}

// Work-order writes already serialize through managedUnitOfWork.Write. Read inside that transaction.
func (r *mountRepository) ConflictingRenewals(ctx context.Context, orderID uuid.UUID, ids []uuid.UUID) ([]domain.AssetDevice, error) {
	db := r.DB(ctx)
	var rows []domain.AssetDevice
	err := db.Table("ast_device").Select("id,asset_code").Where("id IN ? AND id IN (SELECT device_id FROM active_device_renewals WHERE order_id<>?)", ids, orderID).Order("asset_code,id").Scan(&rows).Error
	return rows, err
}
