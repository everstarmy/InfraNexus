package satellite

import (
	"bufio"
	"context"
	"crypto/hkdf"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"golang.org/x/sys/unix"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "github.com/glebarez/go-sqlite"
	"github.com/google/uuid"

	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
)

// An append and its SQLite index entry are serialized with reclamation.
// SQLite is the durable delivery index. Publishing a file precedes indexing;
// a crash in between is repaired by scanning the scope directory on open.
type outbox struct {
	mu      sync.Mutex
	tails   map[domain.Capability]uuid.UUID
	reserve int64
	free    func(string) (int64, error)
	db      *sql.DB
	dir     string
	cipher  *secret.Cipher
}
type segment struct {
	ID         uuid.UUID
	Capability domain.Capability
	Digest     string
	Payload    string
}

func openOutbox(ctx context.Context, dir string, n node, generation string) (*outbox, error) {
	scope := sha256.Sum256([]byte(n.Request.NodeID.String() + ":" + hex.EncodeToString(n.Request.CA[:]) + ":" + generation))
	key, err := hkdf.Key(sha256.New, n.Key.Seed(), scope[:], "InfraNexus result queue v1", 32)
	if err != nil {
		return nil, err
	}
	cipher, err := secret.New(string(key))
	if err != nil {
		return nil, err
	}
	dir = filepath.Join(dir, "queue-"+hex.EncodeToString(scope[:]))
	if err = privateDir(dir); err != nil {
		return nil, err
	}
	path, err := filepath.Abs(filepath.Join(dir, "delivery.sqlite"))
	if err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = file.Close(); err != nil {
		return nil, err
	}
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "_pragma=synchronous(FULL)&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	q := &outbox{db: db, dir: dir, cipher: cipher, free: diskFree, reserve: 256 << 20, tails: map[domain.Capability]uuid.UUID{}}
	if err = q.restore(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return q, nil
}

const segmentBytes = 32 << 20

func diskFree(dir string) (int64, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(dir, &st); err != nil {
		return 0, err
	}
	return int64(st.Bavail) * int64(st.Bsize), nil
}
func syncDir(dir string) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}
func (q *outbox) file(id uuid.UUID) string { return filepath.Join(q.dir, id.String()+".seg") }
func (q *outbox) restore(ctx context.Context) error {
	if _, err := q.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS messages(
 task TEXT PRIMARY KEY,segment TEXT NOT NULL,pos INTEGER NOT NULL,size INTEGER NOT NULL,
 capability TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS waiting ON messages(state,created);
 CREATE INDEX IF NOT EXISTS parts ON messages(segment,pos);
 CREATE TABLE IF NOT EXISTS gaps(id TEXT PRIMARY KEY,task TEXT NOT NULL,capability TEXT NOT NULL,reason TEXT NOT NULL,observed INTEGER NOT NULL,UNIQUE(task,reason));
 CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY,v TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS executing(task TEXT PRIMARY KEY,capability TEXT NOT NULL);`); err != nil {
		return err
	}
	files, err := os.ReadDir(q.dir)
	if err != nil {
		return err
	}
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".seg") {
			continue
		}
		id, err := uuid.Parse(strings.TrimSuffix(f.Name(), ".seg"))
		if err != nil || f.Name() != id.String()+".seg" || !f.Type().IsRegular() {
			return invalid
		}
		if err = q.scan(ctx, id); err != nil {
			return err
		}
	}
	if _, err = q.db.ExecContext(ctx, `INSERT OR IGNORE INTO gaps SELECT task,task,capability,'interrupted',? FROM executing WHERE NOT EXISTS(SELECT 1 FROM messages m WHERE m.task=executing.task)`, time.Now().UnixNano()); err != nil {
		return err
	}
	if _, err = q.db.ExecContext(ctx, "DELETE FROM executing"); err != nil {
		return err
	}
	return q.cleanup(ctx)
}
func (q *outbox) scan(ctx context.Context, id uuid.UUID) error {
	f, err := os.Open(q.file(id))
	if err != nil {
		return err
	}
	defer f.Close()
	r := bufio.NewReader(f)
	var offset int64
	for {
		line, err := r.ReadBytes('\n')
		if len(line) == 0 && err == io.EOF {
			return nil
		}
		if err != nil && err != io.EOF {
			return err
		}
		var s segment
		if err == io.EOF || json.Unmarshal(line, &s) != nil || s.ID == uuid.Nil {
			// A torn tail is never appended to again. Retain the bytes for diagnosis.
			if e := q.gap(ctx, id, "", "corrupt"); e != nil {
				return e
			}
			if err == io.EOF {
				return nil
			}
		} else if err = q.index(ctx, id, s, offset, len(line)); err != nil {
			return err
		}
		offset += int64(len(line))
	}
}
func (q *outbox) index(ctx context.Context, id uuid.UUID, s segment, offset int64, size int) error {
	_, err := q.db.ExecContext(ctx, "INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?,'pending',?)", s.ID.String(), id.String(), offset, size, s.Capability, time.Now().UnixNano())
	return err
}
func (q *outbox) gap(ctx context.Context, id uuid.UUID, c domain.Capability, reason string) error {
	_, err := q.db.ExecContext(ctx, "INSERT OR IGNORE INTO gaps VALUES(?,?,?,?,?)", uuid.NewString(), id.String(), c, reason, time.Now().UnixNano())
	return err
}
func (q *outbox) put(ctx context.Context, u domain.SatelliteUpload, c domain.Capability) error {
	raw, err := json.Marshal(u)
	if err != nil {
		return err
	}
	if len(raw) > maxFrame-1024 {
		err := q.gap(ctx, u.TaskID, c, "oversize")
		if u.Passive != nil && err == nil {
			return invalid
		}
		return err
	}
	hash := sha256.Sum256(raw)
	sealed, err := q.cipher.Encrypt(string(raw))
	if err != nil {
		return err
	}
	s := segment{u.TaskID, c, hex.EncodeToString(hash[:]), sealed}
	line, err := json.Marshal(s)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	q.mu.Lock()
	defer q.mu.Unlock()
	free, err := q.free(q.dir)
	if err != nil {
		return err
	}
	floor := q.reserve
	if c == domain.Alerts || c == domain.Configuration || c == domain.Health {
		floor /= 2
	}
	if free-int64(len(line)) < floor {
		err := q.gap(ctx, u.TaskID, c, "disk_reserve")
		if u.Passive != nil && err == nil {
			return invalid
		}
		return err
	}
	id := q.tails[c]
	var pos int64
	if id != uuid.Nil {
		st, err := os.Stat(q.file(id))
		if err != nil {
			return err
		}
		pos = st.Size()
		if pos+int64(len(line)) > segmentBytes {
			id = uuid.Nil
		}
	}
	flags := os.O_WRONLY | os.O_APPEND
	if id == uuid.Nil {
		id = uuid.New()
		flags |= os.O_CREATE | os.O_EXCL
		pos = 0
	}
	f, err := os.OpenFile(q.file(id), flags, 0600)
	if err != nil {
		return err
	}
	delete(q.tails, c)
	_, err = f.Write(line)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if pos == 0 {
		if err = syncDir(q.dir); err != nil {
			return err
		}
	}
	if err = q.index(ctx, id, s, pos, len(line)); err != nil {
		return err
	}
	q.tails[c] = id
	return nil
}

type message struct {
	task, part uuid.UUID
	pos, size  int64
	capability domain.Capability
}

func (q *outbox) load(m message) (domain.SatelliteUpload, string, error) {
	var u domain.SatelliteUpload
	if m.size <= 0 || m.size > segmentBytes {
		return u, "", invalid
	}
	f, err := os.Open(q.file(m.part))
	if err != nil {
		return u, "", err
	}
	defer f.Close()
	line := make([]byte, m.size)
	if _, err = f.ReadAt(line, m.pos); err != nil {
		return u, "", err
	}
	var s segment
	if json.Unmarshal(line, &s) != nil || s.ID != m.task {
		return u, "", invalid
	}
	raw, err := q.cipher.Decrypt(s.Payload)
	if err != nil {
		return u, "", invalid
	}
	h := sha256.Sum256([]byte(raw))
	if s.Digest != hex.EncodeToString(h[:]) || json.Unmarshal([]byte(raw), &u) != nil || u.TaskID != m.task {
		return u, "", invalid
	}
	return u, s.Digest, nil
}
func (q *outbox) depth(ctx context.Context) (int64, error) {
	var count int64
	err := q.db.QueryRowContext(ctx, "SELECT count(*) FROM messages WHERE state='pending'").Scan(&count)
	return count, err
}
func (q *outbox) cleanup(ctx context.Context) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	for {
		var id uuid.UUID
		err := q.db.QueryRowContext(ctx, "SELECT segment FROM messages GROUP BY segment HAVING sum(state!='acked')=0 LIMIT 1").Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err = os.Remove(q.file(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		for cap, v := range q.tails {
			if v == id {
				delete(q.tails, cap)
			}
		}
		if err = syncDir(q.dir); err != nil {
			return err
		}
		if _, err = q.db.ExecContext(ctx, "DELETE FROM messages WHERE segment=?", id.String()); err != nil {
			return err
		}
	}
}
