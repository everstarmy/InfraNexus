// Offline release signer. The service and the worker only need the public key.
package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"flag"
	"fmt"
	"infranexus/internal/domain"
	"infranexus/internal/service/satellite"
	"os"
)

func main() {
	key := flag.String("key", "", "private Ed25519 PKCS8 PEM path")
	file := flag.String("file", "", "satellite executable")
	platform := flag.String("platform", "", "target OS/architecture")
	version := flag.String("version", "", "version label")
	flag.Parse()
	b, err := os.ReadFile(*key)
	p, _ := pem.Decode(b)
	if err != nil || p == nil || *platform == "" || *version == "" {
		flag.Usage()
		os.Exit(2)
	}
	v, err := x509.ParsePKCS8PrivateKey(p.Bytes)
	priv, ok := v.(ed25519.PrivateKey)
	if err != nil || !ok {
		flag.Usage()
		os.Exit(2)
	}
	data, err := os.ReadFile(*file)
	if err != nil || len(data) == 0 || len(data) > 96<<20 {
		flag.Usage()
		os.Exit(2)
	}
	release := domain.SatelliteRelease{Version: *version, Platform: *platform, Digest: fmt.Sprintf("%x", sha256.Sum256(data))}
	release.Signature = ed25519.Sign(priv, satellite.Manifest(release))
	fmt.Fprintf(os.Stderr, "Ed25519 public key %x\n", priv.Public().(ed25519.PublicKey))
	if err = json.NewEncoder(os.Stdout).Encode(release); err != nil {
		os.Exit(1)
	}
}
