// Command device-mock exposes one read-only capture on an IPv4 loopback TLS socket.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"infranexus/internal/devicemock"
)

func main() {
	if stage := run(); stage != "" {
		slog.Error("Device mock stopped", "component", "device_mock", "event", "device_mock.failure", "stage", stage)
		os.Exit(1)
	}
}

func run() string {
	dir := flag.String("dir", "", "capture directory")
	adapter := flag.String("adapter", "", "brocade.fos, huawei.oceanstor or h3c.redfish")
	port := flag.String("port", "9444", "local TCP port")
	cert := flag.String("cert", "", "TLS certificate")
	key := flag.String("key", "", "TLS key")
	flag.Parse()
	root, err := os.OpenRoot(*dir)
	if err != nil {
		return "open_capture"
	}
	defer root.Close()
	device, err := devicemock.New(root.FS(), *adapter, os.Getenv("INFRANEXUS_MOCK_USER"), os.Getenv("INFRANEXUS_MOCK_PASSWORD"))
	if err != nil {
		return "check_export_and_mock_credentials"
	}
	pair, err := tls.LoadX509KeyPair(*cert, *key)
	if err != nil {
		return "load_tls"
	}
	addr, err := net.ResolveTCPAddr("tcp4", net.JoinHostPort("127.0.0.1", *port))
	if err != nil || !addr.IP.IsLoopback() || addr.Port == 0 {
		return "invalid_port"
	}
	listener, err := net.ListenTCP("tcp4", addr)
	if err != nil {
		return "listen"
	}
	srv := http.Server{Handler: device, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16384, ErrorLog: log.New(io.Discard, "", 0), TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}}}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	done := make(chan error, 1)
	go func() { done <- srv.ServeTLS(listener, "", "") }()
	select {
	case <-done:
		return "serve"
	case <-ctx.Done():
		end, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if srv.Shutdown(end) != nil {
			_ = srv.Close()
			return "shutdown"
		}
		if !errors.Is(<-done, http.ErrServerClosed) {
			return "serve"
		}
		return ""
	}
}
