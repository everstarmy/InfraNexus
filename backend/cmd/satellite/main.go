package main

import (
	"context"
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"sync"
	"syscall"

	"github.com/google/uuid"
	"infranexus/internal/config"
	"infranexus/internal/core/logger"
	"infranexus/internal/service/satellite"
)

func main() {
	var c satellite.Client
	flag.StringVar(&c.Address, "center", "", "center host:port")
	flag.StringVar(&c.Directory, "state", "", "private state directory")
	flag.StringVar(&c.Pin, "ca-sha256", "", "expected center CA digest")
	flag.BoolVar(&c.Reapply, "reapply", false, "request new approval after rejection, expiry of an application, or revocation")
	flag.StringVar(&c.SyslogCert, "syslog-cert", "", "local Syslog certificate")
	flag.StringVar(&c.SyslogKey, "syslog-key", "", "local Syslog key")
	worker := flag.Bool("worker", false, "internal supervised worker")
	pub := flag.String("release-key", "", "pinned Ed25519 public key in hex")
	flag.StringVar(&c.Version, "slot-version", "2", "installed release version")
	flag.Parse()
	if c.Directory == "" || c.Address == "" {
		flag.Usage()
		return
	}
	log, err := logger.New(&config.Config{Logging: config.DefaultLogging(true, "production"), App: config.AppConfig{Name: "satellite", Env: "production"}})
	if err != nil {
		return
	}
	defer log.Close()
	c.Log = log.Logger
	c.Pair = func(id uuid.UUID, pin, code string) error {
		f, err := os.OpenFile("/dev/tty", os.O_WRONLY, 0)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = fmt.Fprintf(f, "节点 %s\n中心 CA SHA-256 %s\n配对码 %s\n", id, pin, code)
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	key, e := hex.DecodeString(*pub)
	if e != nil || *pub != "" && len(key) != 32 {
		flag.Usage()
		return
	}
	if !*worker {
		err = satellite.Supervise(ctx, c.Directory, key, os.Args[1:])
	} else {
		c.ReleaseKey = key
		c.Supervised = true
		c.Ready = sync.OnceFunc(func() {
			f := os.NewFile(3, "ready")
			if f != nil {
				defer f.Close()
				_, _ = f.Write([]byte{1})
			}
		})
		err = c.Run(ctx)
	}
	if err != nil {
		c.Log.ErrorContext(ctx, "Satellite stopped", "component", "satellite", "event", "satellite.stopped")
	}
}
