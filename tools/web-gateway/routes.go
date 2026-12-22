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
	"strconv"
	"strings"
)

// The controller resolves the owner and rate-limited NIC before issuing a full snapshot.
// No raw Caddy directives or arbitrary URLs cross the guest-agent boundary.
type route struct {
	Domain  string
	Address string
	Port    uint16
	HTTPS   bool
	Proxy   *proxyConfig
}

type proxyHeader struct {
	Name  string
	Value string
}

type proxyConfig struct {
	ForceHTTPS      bool
	Compression     string
	UpstreamHost    string
	UpstreamSNI     string
	RequestHeaders  []proxyHeader
	ResponseHeaders []proxyHeader
	AccessLog       bool
	Websocket       bool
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

var proxyHostPattern = regexp.MustCompile("^[a-zA-Z0-9.-]+$")
var proxyHeaderNamePattern = regexp.MustCompile("^[!#$%&'*+.^_|~0-9A-Za-z-]+$")

func validProxyHost(value string) bool {
	if value == "" || len(value) > 253 || strings.ContainsAny(value, "{}\r\n") {
		return false
	}
	parts := strings.Split(value, ":")
	if len(parts) > 2 || parts[0] == "" || !proxyHostPattern.MatchString(parts[0]) {
		return false
	}
	if len(parts) == 2 {
		port, err := strconv.Atoi(parts[1])
		if err != nil || port < 1 || port > 65535 {
			return false
		}
	}
	return true
}

func validProxyHeaders(headers []proxyHeader) bool {
	if len(headers) > 16 {
		return false
	}
	for _, header := range headers {
		if len(header.Name) == 0 || len(header.Name) > 64 || len(header.Value) == 0 || len(header.Value) > 512 || !proxyHeaderNamePattern.MatchString(header.Name) || strings.ContainsAny(header.Value, "{}\r\n") {
			return false
		}
	}
	return true
}

func validProxy(proxy *proxyConfig) bool {
	if proxy == nil {
		return true
	}
	if proxy.Compression != "" && proxy.Compression != "off" && proxy.Compression != "gzip" && proxy.Compression != "zstd" && proxy.Compression != "gzip zstd" || !validProxyHost(proxy.UpstreamHost) || !validProxyHost(proxy.UpstreamSNI) || !validProxyHeaders(proxy.RequestHeaders) || !validProxyHeaders(proxy.ResponseHeaders) {
		return false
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
		if !validDomain(r.Domain) || r.Domain == previous || !validProxy(r.Proxy) {
			return nil, errors.New("invalid or duplicate domain")
		}
		previous = r.Domain
		addr, err := netip.ParseAddr(r.Address)
		if err != nil || !addr.Is4() || !addr.IsPrivate() || local[addr] || r.Port == 0 {
			return nil, errors.New("invalid origin")
		}
		fmt.Fprintf(&b, "%s {\n", r.Domain)
		if r.Proxy != nil {
			if r.Proxy.ForceHTTPS {
				b.WriteString("  @http protocol http\n  redir @http https://{host}{uri} permanent\n")
			}
			switch r.Proxy.Compression {
			case "gzip", "zstd", "gzip zstd":
				fmt.Fprintf(&b, "  encode %s\n", r.Proxy.Compression)
			}
			if r.Proxy.AccessLog {
				b.WriteString("  log\n")
			}
		}
		if strings.HasSuffix(r.Domain, ".test") {
			b.WriteString("  tls internal\n")
		}
		if r.HTTPS {
			sni := r.Domain
			if r.Proxy != nil && r.Proxy.UpstreamSNI != "" {
				sni = r.Proxy.UpstreamSNI
			}
			fmt.Fprintf(&b, "  reverse_proxy https://%s:%d {\n", addr, r.Port)
			writeProxyHeaders(&b, r.Proxy)
			fmt.Fprintf(&b, "    transport http {\n      tls_server_name %s\n    }\n  }\n", sni)
		} else {
			if r.Proxy == nil || (r.Proxy.UpstreamHost == "" && len(r.Proxy.RequestHeaders) == 0 && len(r.Proxy.ResponseHeaders) == 0) {
				fmt.Fprintf(&b, "  reverse_proxy %s:%d\n", addr, r.Port)
			} else {
				fmt.Fprintf(&b, "  reverse_proxy %s:%d {\n", addr, r.Port)
				writeProxyHeaders(&b, r.Proxy)
				b.WriteString("  }\n")
			}
		}
		b.WriteString("}\n")
	}
	return b.Bytes(), nil
}

func writeProxyHeaders(b *bytes.Buffer, proxy *proxyConfig) {
	if proxy == nil {
		return
	}
	if proxy.UpstreamHost != "" {
		fmt.Fprintf(b, "    header_up Host %s\n", proxy.UpstreamHost)
	}
	if !proxy.Websocket {
		b.WriteString("    header_up Connection \"\"\n    header_up Upgrade \"\"\n")
	}
	for _, header := range proxy.RequestHeaders {
		fmt.Fprintf(b, "    header_up %s %s\n", header.Name, header.Value)
	}
	for _, header := range proxy.ResponseHeaders {
		fmt.Fprintf(b, "    header_down %s %s\n", header.Name, header.Value)
	}
}
