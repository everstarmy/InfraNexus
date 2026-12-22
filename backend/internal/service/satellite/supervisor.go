package satellite

import (
	"context"
	"crypto/ed25519"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"time"

	"github.com/google/uuid"
	"golang.org/x/sys/unix"
	"infranexus/internal/domain"
)

// The supervisor only runs the original binary or a locally verified slot.
// No command, path, arguments or environment are accepted over the wire.
type slots struct {
	Last              uuid.UUID
	Current, Previous *domain.SatelliteRelease
	HasPrevious       bool
}
type localControl struct {
	Attempted   bool
	Node        uuid.UUID
	Generation  int64
	Mode, Level string
	ID          uuid.UUID
	Result      string
	Switch      string
	Target      *domain.SatelliteRelease
	Expires     time.Time
}

func controlFile(dir string) string { return filepath.Join(dir, "control.json") }
func loadControl(dir string) (localControl, error) {
	v := localControl{Mode: "running", Level: "info"}
	err := readState(controlFile(dir), &v)
	if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	return v, err
}
func storeControl(dir string, v localControl) error {
	if err := save(controlFile(dir), v, false); err != nil {
		return err
	}
	return syncDir(dir)
}
func platform() string { return runtime.GOOS + "/" + runtime.GOARCH }
func slot(dir string, v *domain.SatelliteRelease) string {
	return filepath.Join(dir, "release-"+v.Digest)
}
func stage(dir string, key ed25519.PublicKey, v domain.SatelliteRelease, data []byte) error {
	if v.Platform != platform() || !verifyArtifact(key, v, data) {
		return invalid
	}
	free, err := diskFree(dir)
	if err != nil || free < int64(len(data))+(256<<20) {
		return invalid
	}
	f, err := os.CreateTemp(dir, ".release-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(0700)
	}
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = os.Rename(f.Name(), slot(dir, &v))
	}
	if err != nil {
		return err
	}
	return syncDir(dir)
}
func verifiedPath(dir, original string, key ed25519.PublicKey, v *domain.SatelliteRelease) (string, error) {
	if v == nil {
		return original, nil
	}
	if v.Platform != platform() || !verifyManifest(key, *v) {
		return "", invalid
	}
	p := slot(dir, v)
	st, err := os.Lstat(p)
	if err != nil || !st.Mode().IsRegular() || st.Size() > maxBinary || st.Mode().Perm() != 0700 {
		return "", invalid
	}
	b, err := os.ReadFile(p)
	if err != nil || !verifyArtifact(key, *v, b) {
		return "", invalid
	}
	return p, nil
}
func launch(ctx context.Context, path string, args []string, version string, trial bool) (<-chan error, error) {
	rd, wr, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer rd.Close()
	defer wr.Close()
	cmd := exec.CommandContext(ctx, path, append(args, "-worker", "-slot-version", version)...)
	cmd.ExtraFiles = []*os.File{wr}
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 15 * time.Second
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	wr.Close()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	if trial {
		ready := make(chan bool, 1)
		go func() { var b [1]byte; _, e := io.ReadFull(rd, b[:]); ready <- e == nil && b[0] == 1 }()
		select {
		case ok := <-ready:
			if ok {
				return done, nil
			}
		case <-time.After(90 * time.Second):
		case <-ctx.Done():
		}
		_ = cmd.Process.Kill()
		<-done
		return nil, invalid
	}
	return done, nil
}
func Supervise(ctx context.Context, dir string, key ed25519.PublicKey, args []string) error {
	if err := privateDir(dir); err != nil {
		return err
	}
	original, err := os.Executable()
	if err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "supervisor.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return err
	}
	return supervise(ctx, dir, key, original, args, launch)
}

type starter func(context.Context, string, []string, string, bool) (<-chan error, error)

func supervise(ctx context.Context, dir string, key ed25519.PublicKey, original string, args []string, start starter) error {
	path := filepath.Join(dir, "slots.json")
	var s slots
	if err := readState(path, &s); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for ctx.Err() == nil {
		ctrl, err := loadControl(dir)
		if err != nil {
			return err
		}
		if ctrl.Switch != "" && ctrl.Attempted {
			ctrl.Result = "rolled_back"
			if s.Last == ctrl.ID {
				ctrl.Result = "succeeded"
			}
			ctrl.Switch = ""
			ctrl.Attempted = false
			ctrl.Target = nil
			if err = storeControl(dir, ctrl); err != nil {
				return err
			}
		}
		trial := ctrl.Switch != ""
		target := s.Current
		if trial {
			ctrl.Attempted = true
			if err = storeControl(dir, ctrl); err != nil {
				return err
			}
			var n node
			if readState(filepath.Join(dir, "node.json"), &n) != nil || len(n.Key) != ed25519.PrivateKeySize {
				return invalid
			}
			cert, e := n.verify(n.Certificate)
			if e != nil || n.Request.NodeID != ctrl.Node || cert.Subject.SerialNumber != strconv.FormatInt(ctrl.Generation, 10) || !time.Now().Before(ctrl.Expires) {
				err = invalid
			}
			switch ctrl.Switch {
			case "upgrade":
				target = ctrl.Target
				if target == nil {
					err = invalid
				}
			case "rollback":
				if !s.HasPrevious {
					err = invalid
				}
				target = s.Previous
			case "restart":
			default:
				err = invalid
			}
		}
		var done <-chan error
		var bin string
		if err == nil {
			bin, err = verifiedPath(dir, original, key, target)
		}
		if err == nil {
			version := "2"
			if target != nil {
				version = target.Version
			}
			done, err = start(ctx, bin, args, version, trial)
		}
		if trial {
			if ctx.Err() != nil {
				return nil
			}
			if err == nil && ctrl.Switch != "restart" {
				s = slots{Last: ctrl.ID, Current: target, Previous: s.Current, HasPrevious: true}
				if e := save(path, s, false); e != nil {
					return e
				}
				if e := syncDir(dir); e != nil {
					return e
				}
			}
			ctrl.Result = "succeeded"
			if err != nil {
				ctrl.Result = "rolled_back"
			}
			ctrl.Attempted = false
			ctrl.Switch = ""
			ctrl.Target = nil
			if e := storeControl(dir, ctrl); e != nil {
				return e
			}
			if err != nil {
				continue
			}
		} else if err != nil {
			return err
		}
		err = <-done
		if ctx.Err() != nil {
			return nil
		}
		next, e := loadControl(dir)
		if e != nil {
			return e
		}
		if next.Switch == "" {
			return err
		}
	}
	return nil
}
