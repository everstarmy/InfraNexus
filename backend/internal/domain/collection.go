package domain

import (
	"context"

	"github.com/google/uuid"
)

// CollectionCredential is the only credential projection returned to callers.
type CollectionCredential struct {
	ID         uuid.UUID `json:"id"`
	Name       string    `json:"name"`
	Kind       string    `json:"kind"`
	Version    int64     `json:"version"`
	References int64     `json:"references"`
	Revoked    bool      `json:"revoked"`
}

// AccessSecret is write-only. The whole payload, including username, is encrypted.
type AccessSecret struct {
	Username string `json:"-"`
	Value    string `json:"-"`
}

type CollectionCredentialService interface {
	Create(ctx context.Context, actor uuid.UUID, name, kind string, input AccessSecret) (CollectionCredential, error)
	Rotate(ctx context.Context, actor, id uuid.UUID, expected int64, input AccessSecret) (CollectionCredential, error)
	Revoke(ctx context.Context, actor, id uuid.UUID, expected int64) (CollectionCredential, error)
	List(ctx context.Context) ([]CollectionCredential, error)
}

type CollectionCredentialRepository interface {
	Insert(context.Context, uuid.UUID, CollectionCredential, string) error
	Get(context.Context, uuid.UUID) (CollectionCredential, error)
	List(context.Context) ([]CollectionCredential, error)
	Change(ctx context.Context, actor, id uuid.UUID, expected int64, encrypted string, revoke bool) (CollectionCredential, error)
}
