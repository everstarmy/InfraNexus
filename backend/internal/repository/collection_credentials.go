package repository

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type collectionCredentialRepository struct{ db *gorm.DB }

func NewCollectionCredentialRepository(db *gorm.DB) domain.CollectionCredentialRepository {
	return &collectionCredentialRepository{db}
}

const credentialProjection = "id, name, kind, version, revoked_at IS NOT NULL AS revoked"

func (r *collectionCredentialRepository) List(ctx context.Context) ([]domain.CollectionCredential, error) {
	rows := []domain.CollectionCredential{}
	err := r.db.WithContext(ctx).Table("mon_credential").Select(credentialProjection + `, (SELECT count(*) FROM mon_endpoint e WHERE
 e.credential_id=mon_credential.id OR EXISTS (SELECT 1 FROM mon_endpoint_address a
 WHERE a.endpoint_id=e.id AND a.valid_until IS NULL AND a.credential_id=mon_credential.id)) +
 (SELECT count(*) FROM (SELECT DISTINCT ON(node) policy FROM mon_passive_policy WHERE protocol='snmp' ORDER BY node,version DESC) bindings
 WHERE policy->>'credential'=mon_credential.id::text AND (policy->>'enabled')::boolean) AS "references"`).Order("name,id").Find(&rows).Error
	return rows, err
}

func (r *collectionCredentialRepository) Get(ctx context.Context, id uuid.UUID) (domain.CollectionCredential, error) {
	var c domain.CollectionCredential
	err := r.db.WithContext(ctx).Table("mon_credential").Select(credentialProjection).Where("id = ?", id).Take(&c).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return c, apperr.ErrResourceConflict
	}
	return c, err
}

func credentialAudit(tx *gorm.DB, actor uuid.UUID, c domain.CollectionCredential, op string) error {
	return tx.Exec("INSERT INTO mon_credential_change(id,credential_id,version,actor_id,operation) VALUES(?,?,?,?,?)", uuid.New(), c.ID, c.Version, actor, op).Error
}

func (r *collectionCredentialRepository) Insert(ctx context.Context, actor uuid.UUID, c domain.CollectionCredential, encrypted string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		err := tx.Exec("INSERT INTO mon_credential(id,name,kind,version,encrypted_payload) VALUES(?,?,?,?,?)", c.ID, c.Name, c.Kind, c.Version, encrypted).Error
		if pg, ok := errors.AsType[*pgconn.PgError](err); ok && pg.Code == "23505" {
			return apperr.ErrResourceConflict
		}
		if err != nil {
			return fmt.Errorf("insert collection credential: %w", err)
		}
		return credentialAudit(tx, actor, c, "create")
	})
}

func (r *collectionCredentialRepository) Change(ctx context.Context, actor, id uuid.UUID, expected int64, encrypted string, revoke bool) (domain.CollectionCredential, error) {
	var c domain.CollectionCredential
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		op := "rotate"
		if revoke {
			op = "revoke"
		}
		result := tx.Raw(`UPDATE mon_credential SET
 version=version+1,updated_at=now(),
 encrypted_payload=CASE WHEN ? THEN NULL ELSE ? END,
 revoked_at=CASE WHEN ? THEN now() ELSE NULL END
 WHERE id=? AND version=? AND revoked_at IS NULL RETURNING `+credentialProjection,
			revoke, encrypted, revoke, id, expected).Scan(&c)
		if result.Error != nil {
			return fmt.Errorf("update collection credential: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return apperr.ErrResourceConflict
		}
		// Include overrides and bump each affected endpoint exactly once.
		if err := tx.Exec(`UPDATE mon_endpoint SET version=version+1 WHERE credential_id=? OR id IN
 (SELECT endpoint_id FROM mon_endpoint_address WHERE credential_id=? AND valid_until IS NULL)`, id, id).Error; err != nil {
			return fmt.Errorf("invalidate collection endpoints: %w", err)
		}
		return credentialAudit(tx, actor, c, op)
	})
	if err != nil {
		return domain.CollectionCredential{}, err
	}
	return c, nil
}
