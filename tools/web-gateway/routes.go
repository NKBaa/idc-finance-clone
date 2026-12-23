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
	SiteID      uint64
	Policy      *sitePolicy
	HTTPOnly    bool
	Certificate *certificate
	Domain      string
	Address     string
	Port        uint16
	HTTPS       bool
	Proxy       *proxyConfig
}

type proxyHeader struct {
	Name  string
	Value string
}

type proxyConfig struct {
	ForceHTTPS       bool
	Compression      string
	Path             string
	Modifier         string
	UpstreamHost     string
	UpstreamSNI      string
	TLSVerify        *bool
	RequestHeaders   []proxyHeader
	ResponseHeaders  []proxyHeader
	AccessLog        bool
	Websocket        bool
	Cors             bool
	AllowOrigins     string
	AllowMethods     string
	AllowHeaders     string
	AllowCredentials bool
	Preflight        bool
	BrowserCache     string
	BrowserCacheTime int
	BrowserCacheUnit string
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
var proxyPathPattern = regexp.MustCompile("^/[a-zA-Z0-9._~/-]{1,159}$")
var proxyOriginPattern = regexp.MustCompile("^https?://[a-z0-9.-]+(?::[0-9]{1,5})?$")

func validProxyHost(value string) bool {
	if value == "" {
		return true
	}
	if len(value) > 253 || strings.ContainsAny(value, "{}\r\n") {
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
		if len(header.Name) == 0 || len(header.Name) > 64 || len(header.Value) == 0 || len(header.Value) > 512 ||
			!proxyHeaderNamePattern.MatchString(header.Name) || strings.ContainsAny(header.Value, "{}\r\n\x00`") ||
			strings.ContainsAny(header.Name[:1], "#-+") {
			return false
		}
	}
	return true
}

func validProxy(proxy *proxyConfig) bool {
	if proxy == nil {
		return true
	}
	if proxy.Path != "" && (!proxyPathPattern.MatchString(proxy.Path) || strings.Contains(proxy.Path, "//") || strings.Contains(proxy.Path+"/", "/../") || strings.Contains(proxy.Path+"/", "/./")) {
		return false
	}
	if proxy.Path != "" && proxy.Modifier != "" && proxy.Modifier != "prefix" && proxy.Modifier != "exact" {
		return false
	}
	if proxy.Compression != "" && proxy.Compression != "off" && proxy.Compression != "gzip" && proxy.Compression != "zstd" && proxy.Compression != "gzip zstd" || !validProxyHost(proxy.UpstreamHost) || !validProxyHost(proxy.UpstreamSNI) || !validProxyHeaders(proxy.RequestHeaders) || !validProxyHeaders(proxy.ResponseHeaders) {
		return false
	}
	if proxy.Cors {
		if proxy.AllowOrigins == "" || (proxy.AllowOrigins != "*" && !proxyOriginPattern.MatchString(proxy.AllowOrigins)) ||
			len(proxy.AllowOrigins) > 512 || len(proxy.AllowMethods) > 256 || len(proxy.AllowHeaders) > 512 ||
			strings.ContainsAny(proxy.AllowOrigins+proxy.AllowMethods+proxy.AllowHeaders, "{}\r\n\x00") || strings.Contains(proxy.AllowOrigins+proxy.AllowMethods+proxy.AllowHeaders, string(rune(96))) {
			return false
		}
		if proxy.AllowCredentials && proxy.AllowOrigins == "*" {
			return false
		}
	}
	if proxy.BrowserCache != "" && proxy.BrowserCache != "enable" && proxy.BrowserCache != "disable" && proxy.BrowserCache != "noModify" || proxy.BrowserCacheTime < 0 || proxy.BrowserCacheTime > 3650 {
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
		if err := r.render(&b); err != nil {
			return nil, err
		}
	}
	return b.Bytes(), nil
}

func headerToken(value string) string {
	if strings.ContainsAny(value, " #\t\"\\") {
		return "`" + value + "`"
	}
	return value
}

func writeProxyHeaders(b *bytes.Buffer, proxy *proxyConfig, indent string) {
	if proxy == nil {
		return
	}
	if proxy.UpstreamHost != "" {
		fmt.Fprintf(b, "%sheader_up Host %s\n", indent, proxy.UpstreamHost)
	}
	if !proxy.Websocket {
		fmt.Fprintf(b, "%sheader_up Connection \"\"\n%sheader_up Upgrade \"\"\n", indent, indent)
	}
	for _, header := range proxy.RequestHeaders {
		fmt.Fprintf(b, "%sheader_up %s %s\n", indent, header.Name, headerToken(header.Value))
	}
	for _, header := range proxy.ResponseHeaders {
		fmt.Fprintf(b, "%sheader_down %s %s\n", indent, header.Name, headerToken(header.Value))
	}
}
