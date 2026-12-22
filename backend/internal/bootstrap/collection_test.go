package bootstrap

import (
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/config"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
	"infranexus/internal/testdb"
)

func TestCollectionMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261215_v46_cabling_work")
	if db.Migrator().HasTable("mon_executor") {
		t.Fatal("collection schema leaked into v46")
	}
	// A failed upgrade must roll back the earlier DDL, seed and ledger entry.
	if err = db.Exec("CREATE TABLE mon_endpoint_device(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if err = Migrate(db); err == nil || db.Migrator().HasTable("mon_executor") {
		t.Fatal("partial collection migration survived failure")
	}
	if err = db.Exec("DROP TABLE mon_endpoint_device").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	var n int64
	if err = db.Table("mon_executor").Where("kind='center' AND registration_status='approved'").Count(&n).Error; err != nil || n != 1 {
		t.Fatal("expected one center")
	}
	if db.Exec("INSERT INTO mon_executor(id,kind,name,registration_status) VALUES(?, 'center','other','approved')", uuid.New()).Error == nil {
		t.Fatal("duplicate center allowed")
	}
	if db.Exec("INSERT INTO mon_executor(id,kind,name,registration_status) VALUES(?, 'satellite','other','approved')", uuid.New()).Error == nil {
		t.Fatal("unidentified satellite allowed")
	}
}

func TestCollectionCredentials(t *testing.T) {
	f := mountFixtureForKind(t, 1, 1, "optical_module")
	db := f.container.DB.WithContext(t.Context())
	cipher, err := secret.New(uuid.NewString())
	if err != nil {
		t.Fatal(err)
	}
	svc := service.NewCollectionCredentialService(repository.NewCollectionCredentialRepository(db), cipher)
	actor := uuid.New()
	input := domain.AccessSecret{Username: "private-user", Value: "first-sentinel"}
	cred, err := svc.Create(t.Context(), actor, " SAN ", "password", input)
	if err != nil || cred.Version != 1 || cred.Name != "SAN" {
		t.Fatalf("create: %v", err)
	}
	if _, err = svc.Create(t.Context(), actor, "san", "password", input); !errors.Is(err, apperr.ErrResourceConflict) {
		t.Fatalf("duplicate: %v", err)
	}
	var sealed string
	if err = db.Raw("SELECT encrypted_payload FROM mon_credential WHERE id=?", cred.ID).Scan(&sealed).Error; err != nil || strings.Contains(sealed, input.Value) {
		t.Fatal("secret stored incorrectly")
	}
	body, err := cipher.Decrypt(sealed)
	if err != nil || !strings.Contains(body, input.Value) || !strings.Contains(body, cred.ID.String()) {
		t.Fatal("credential envelope mismatch")
	}
	endpoint := uuid.New()
	if err = db.Exec(`INSERT INTO mon_endpoint(id,name,executor_id,adapter_id,credential_id)
 SELECT ?, 'test', e.id,a.id,? FROM mon_executor e CROSS JOIN mon_adapter a WHERE e.kind='center' AND a.code='brocade.fos'`, endpoint, cred.ID).Error; err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 2; i++ {
		ip := domain.IPAddress{SubnetID: f.subnet.ID, NetworkScopeID: f.scope.ID, IPInteger: f.subnet.NetworkStart + 10 + int64(i), AllocationState: "in_use", Version: 1}
		if err = db.Create(&ip).Error; err != nil {
			t.Fatal(err)
		}
		insert := "INSERT INTO mon_endpoint_address(id,endpoint_id,ip_address_id,priority,credential_id) VALUES(?,?,?,?,?)"
		if i == 2 && db.Exec(insert, uuid.New(), endpoint, ip.ID, 1, cred.ID).Error == nil {
			t.Fatal("duplicate priority")
		}
		if err = db.Exec(insert, uuid.New(), endpoint, ip.ID, i, cred.ID).Error; err != nil {
			t.Fatal(err)
		}
	}
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := svc.Rotate(t.Context(), actor, cred.ID, 1, domain.AccessSecret{Username: "private-user", Value: "next-sentinel"})
			results <- err
		}()
	}
	wins, conflicts := 0, 0
	for range 2 {
		err = <-results
		if err == nil {
			wins++
		} else if errors.Is(err, apperr.ErrResourceConflict) {
			conflicts++
		} else {
			t.Errorf("rotate: %v", err)
		}
	}
	if wins != 1 || conflicts != 1 {
		t.Fatal("expected one winning rotation")
	}
	if err = db.Exec("ALTER TABLE mon_credential_change ADD CONSTRAINT reject_revoke CHECK(operation <> 'revoke')").Error; err != nil {
		t.Fatal(err)
	}
	if _, err = svc.Revoke(t.Context(), actor, cred.ID, 2); err == nil {
		t.Fatal("missing audit did not roll back change")
	}
	if err = db.Exec("ALTER TABLE mon_credential_change DROP CONSTRAINT reject_revoke").Error; err != nil {
		t.Fatal(err)
	}
	if _, err = svc.Revoke(t.Context(), actor, cred.ID, 2); err != nil {
		t.Fatal(err)
	}
	if _, err = svc.Rotate(t.Context(), actor, cred.ID, 3, input); !errors.Is(err, apperr.ErrResourceConflict) {
		t.Fatal("revoked credential reused")
	}
	rows, err := svc.List(t.Context())
	if err != nil || len(rows) != 1 || !rows[0].Revoked || rows[0].Version != 3 {
		t.Fatalf("metadata: %v", err)
	}
	encoded, err := json.Marshal(rows)
	if err != nil || strings.Contains(string(encoded), "sentinel") || strings.Contains(string(encoded), "private-user") || strings.Contains(string(encoded), "encrypted") {
		t.Fatal("secret exposed")
	}
	var count int64
	if err = db.Table("mon_credential").Where("id=? AND encrypted_payload IS NULL", cred.ID).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("revoked secret retained")
	}
	if err = db.Table("mon_endpoint").Where("id=? AND NOT enabled AND failback='sticky' AND version=3", endpoint).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("unexpected endpoint defaults or revision")
	}
	if err = db.Table("mon_credential_change").Where("actor_id=? AND credential_id=?", actor, cred.ID).Count(&count).Error; err != nil || count != 3 {
		t.Fatal("audit chain incomplete")
	}
}

func TestPollMigrationRollback(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261217_v48_collection_control")
	if err := db.Exec("CREATE TABLE mon_poll_task(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_poll_policy") {
		t.Fatal("partial v49 upgrade")
	}
	if err := db.Exec("DROP TABLE mon_poll_task").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	var count int64
	if err := db.Table("mon_poll_policy").Count(&count).Error; err != nil || count != 5 {
		t.Fatal("v49 seeds not idempotent")
	}
}

func TestFOSMigrationRollback(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261217_v49_collection_runtime")
	if err := db.Exec("CREATE TABLE mon_fos_event(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_sample") {
		t.Fatal("partial v50 upgrade")
	}
	if err := db.Exec("DROP TABLE mon_fos_event").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
}
