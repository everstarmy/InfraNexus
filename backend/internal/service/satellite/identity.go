package satellite

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type authority struct {
	Key ed25519.PrivateKey
	DER []byte
}

var invalid = errors.New("invalid satellite identity or private state directory")

func privateDir(dir string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return invalid
	}
	return nil
}

func readState(path string, v any) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return invalid
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, v)
}
func save(path string, v any, create bool) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".pending-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(v)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if create {
		return os.Link(f.Name(), path)
	}
	return os.Rename(f.Name(), path)
}

func roots(ca *x509.Certificate) *x509.CertPool {
	p := x509.NewCertPool()
	p.AddCert(ca)
	return p
}

// Center keeps the signing key local and issues a fresh server leaf per start.
func Center(dir string, hosts []string, repo domain.SatelliteRepository) (domain.SatelliteTrust, *tls.Config, error) {
	if len(hosts) == 0 {
		return nil, nil, invalid
	}
	if err := privateDir(dir); err != nil {
		return nil, nil, err
	}
	path := filepath.Join(dir, "authority.json")
	var a authority
	now := time.Now()
	err := readState(path, &a)
	if errors.Is(err, os.ErrNotExist) {
		pub, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return nil, nil, err
		}
		template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "InfraNexus satellite CA"}, IsCA: true, BasicConstraintsValid: true, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign, NotBefore: now.Add(-time.Minute), NotAfter: now.AddDate(10, 0, 0)}
		der, err := x509.CreateCertificate(rand.Reader, template, template, pub, key)
		if err != nil {
			return nil, nil, err
		}
		a = authority{key, der}
		if err = save(path, a, true); err != nil {
			return nil, nil, err
		}
	} else if err != nil {
		return nil, nil, err
	}
	ca, err := x509.ParseCertificate(a.DER)
	if err != nil || len(a.Key) != ed25519.PrivateKeySize || now.Before(ca.NotBefore) || !now.Before(ca.NotAfter) {
		return nil, nil, invalid
	}
	trust, err := New(repo, ca, a.Key, time.Now)
	if err != nil {
		return nil, nil, err
	}
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	id := uuid.New()
	leaf := &x509.Certificate{SerialNumber: new(big.Int).SetBytes(id[:]), NotBefore: now.Add(-time.Minute), NotAfter: now.AddDate(1, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	for _, h := range hosts {
		if ip := net.ParseIP(h); ip != nil {
			leaf.IPAddresses = append(leaf.IPAddresses, ip)
		} else if h != "" && !strings.ContainsAny(h, "*/: ") {
			leaf.DNSNames = append(leaf.DNSNames, h)
		} else {
			return nil, nil, invalid
		}
	}
	der, err := x509.CreateCertificate(rand.Reader, leaf, ca, pub, a.Key)
	if err != nil {
		return nil, nil, err
	}
	return trust, &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{{Certificate: [][]byte{der, a.DER}, PrivateKey: key}}, ClientAuth: tls.VerifyClientCertIfGiven, ClientCAs: roots(ca)}, nil
}

// The unauthenticated discovery handshake sends no application data or client
// certificate. VerifyConnection replaces system roots with the advertised CA.
func discover(ctx context.Context, addr, pin string) ([]byte, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil || host == "" {
		return nil, invalid
	}
	var der []byte
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, ServerName: host, NextProtos: []string{"h2"}, InsecureSkipVerify: true, VerifyConnection: func(st tls.ConnectionState) error {
		if len(st.PeerCertificates) != 2 {
			return invalid
		}
		ca := st.PeerCertificates[1]
		sum := sha256.Sum256(ca.Raw)
		if !ca.IsCA || ca.CheckSignatureFrom(ca) != nil || pin != "" && !strings.EqualFold(pin, hex.EncodeToString(sum[:])) {
			return invalid
		}
		if _, err := st.PeerCertificates[0].Verify(x509.VerifyOptions{Roots: roots(ca), DNSName: host}); err != nil {
			return invalid
		}
		der = ca.Raw
		return nil
	}}
	d := tls.Dialer{Config: cfg, NetDialer: &net.Dialer{Timeout: 10 * time.Second}}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	conn.Close()
	return der, nil
}
