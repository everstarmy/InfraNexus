package service

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
)

type collectionCredentials struct {
	repo   domain.CollectionCredentialRepository
	cipher *secret.Cipher
}

func NewCollectionCredentialService(repo domain.CollectionCredentialRepository, cipher *secret.Cipher) domain.CollectionCredentialService {
	return &collectionCredentials{repo: repo, cipher: cipher}
}

func (s *collectionCredentials) seal(c domain.CollectionCredential, v domain.AccessSecret) (string, error) {

	if !utf8.ValidString(v.Username) || !utf8.ValidString(v.Value) || len(v.Username) > 256 || len(v.Value) > 16384 || strings.TrimSpace(v.Value) == "" {
		return "", apperr.ErrParamInvalid
	}
	switch c.Kind {
	case "password":
		if strings.TrimSpace(v.Username) == "" {
			return "", apperr.ErrParamInvalid
		}
	case "snmp_usm":
		auth, priv, ok := strings.Cut(v.Value, "\n")
		if !ok || len(auth) < 8 || len(priv) < 8 || len(auth) > 128 || len(priv) > 128 || strings.ContainsAny(priv, "\r\n") || len(v.Username) < 1 || len(v.Username) > 32 {
			return "", apperr.ErrParamInvalid
		}
	case "snmp_community":
		if len(v.Value) > 255 || v.Username != "" {
			return "", apperr.ErrParamInvalid
		}
	case "token":
		if v.Username != "" {
			return "", apperr.ErrParamInvalid
		}
	default:
		return "", apperr.ErrParamInvalid
	}
	// Execution must check all three identity fields after decrypting.
	payload, err := json.Marshal(struct {
		ID                    uuid.UUID
		Version               int64
		Kind, Username, Value string
	}{c.ID, c.Version, c.Kind, v.Username, v.Value})
	if err != nil {
		return "", err
	}
	return s.cipher.Encrypt(string(payload))
}

func (s *collectionCredentials) Create(ctx context.Context, actor uuid.UUID, name, kind string, input domain.AccessSecret) (domain.CollectionCredential, error) {
	var zero domain.CollectionCredential
	name = strings.TrimSpace(name)
	if actor == uuid.Nil || name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 128 || strings.ContainsAny(name, "\x00\r\n") {
		return zero, apperr.ErrParamInvalid
	}
	c := domain.CollectionCredential{ID: uuid.New(), Name: name, Kind: kind, Version: 1}
	encrypted, err := s.seal(c, input)
	if err != nil {
		return zero, err
	}
	if err = s.repo.Insert(ctx, actor, c, encrypted); err != nil {
		return zero, err
	}
	return c, nil
}

func (s *collectionCredentials) Rotate(ctx context.Context, actor, id uuid.UUID, expected int64, input domain.AccessSecret) (domain.CollectionCredential, error) {
	var zero domain.CollectionCredential
	if actor == uuid.Nil || id == uuid.Nil || expected < 1 {
		return zero, apperr.ErrParamInvalid
	}
	current, err := s.repo.Get(ctx, id)
	if err != nil {
		return zero, err
	}
	if current.Revoked || current.Version != expected {
		return zero, apperr.ErrResourceConflict
	}
	current.Version++
	encrypted, err := s.seal(current, input)
	if err != nil {
		return zero, err
	}
	return s.repo.Change(ctx, actor, id, expected, encrypted, false)
}

func (s *collectionCredentials) Revoke(ctx context.Context, actor, id uuid.UUID, expected int64) (domain.CollectionCredential, error) {
	if actor == uuid.Nil || id == uuid.Nil || expected < 1 {
		return domain.CollectionCredential{}, apperr.ErrParamInvalid
	}
	return s.repo.Change(ctx, actor, id, expected, "", true)
}

func (s *collectionCredentials) List(ctx context.Context) ([]domain.CollectionCredential, error) {
	return s.repo.List(ctx)
}
