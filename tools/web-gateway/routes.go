package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"regexp"
	"sort"
	"strings"
)

// The controller resolves the owner and rate-limited NIC before issuing a full snapshot.
// No raw Caddy directives or arbitrary URLs cross the guest-agent boundary.
type route struct {
	Domain  string
	Address string
	Port    uint16
	HTTPS   bool
}

type snapshot struct {
	Revision uint64
	Routes   []route
}

var label = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")

func validDomain(name string) bool {
	parts := strings.Split(name, ".")
	if len(name) > 253 || len(parts) < 2 || !strings.ContainsAny(parts[len(parts)-1], "abcdefghijklmnopqrstuvwxyz") {
		return false
	}
	for _, part := range parts {
		if !label.MatchString(part) {
			return false
		}
	}
	return true
}

func decodeSnapshot(input io.Reader) (snapshot, error) {
	var cfg snapshot
	const maxSize = 1024 * 1024
	data, err := io.ReadAll(io.LimitReader(input, maxSize+1))
	if err != nil || len(data) > maxSize {
		return cfg, errors.New("invalid snapshot size")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&cfg); err != nil {
		return cfg, err
	}
	if decoder.Decode(new(any)) != io.EOF || cfg.Revision == 0 || cfg.Routes == nil {
		return cfg, errors.New("expected one versioned route list")
	}
	return cfg, nil
}

func (cfg snapshot) render(local map[netip.Addr]bool) ([]byte, error) {
	var b bytes.Buffer
	fmt.Fprintf(&b, "# idc-web-gateway %d %d\n", cfg.Revision, len(cfg.Routes))
	b.WriteString("{\n  skip_install_trust\n  servers {\n    strict_sni_host\n  }\n}\n")
	if len(cfg.Routes) == 0 {
		b.WriteString("http://:80 {\n  respond 404\n}\n")
	}
	sort.Slice(cfg.Routes, func(i, j int) bool { return cfg.Routes[i].Domain < cfg.Routes[j].Domain })
	previous := ""
	for _, r := range cfg.Routes {
		if !validDomain(r.Domain) || r.Domain == previous {
			return nil, errors.New("invalid or duplicate domain")
		}
		previous = r.Domain
		addr, err := netip.ParseAddr(r.Address)
		if err != nil || !addr.Is4() || !addr.IsPrivate() || local[addr] || r.Port == 0 {
			return nil, errors.New("invalid origin")
		}
		fmt.Fprintf(&b, "%s {\n", r.Domain)
		if strings.HasSuffix(r.Domain, ".test") {
			b.WriteString("  tls internal\n")
		}
		if r.HTTPS {
			fmt.Fprintf(&b, "  reverse_proxy https://%s:%d {\n    transport http {\n      tls_server_name %s\n    }\n  }\n", addr, r.Port, r.Domain)
		} else {
			fmt.Fprintf(&b, "  reverse_proxy %s:%d\n", addr, r.Port)
		}
		b.WriteString("}\n")
	}
	return b.Bytes(), nil
}
