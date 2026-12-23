package main

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

const certDir = "/etc/caddy/idc-certs"

type certificate struct{ PEM, Key string }

func (c *certificate) path() string {
	return fmt.Sprintf("%s/%x", certDir, sha256.Sum256([]byte(c.PEM)))
}

func (c *certificate) matches(domain string) bool {
	pair, err := tls.X509KeyPair([]byte(c.PEM), []byte(c.Key))
	if err != nil {
		return false
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	return err == nil && !leaf.IsCA && len(leaf.DNSNames) == 1 && leaf.DNSNames[0] == domain && len(leaf.IPAddresses) == 0
}

type sitePolicy struct {
	Folder, Index, RewriteFrom, RewriteTo string
	MaxBodyMB, MaxConcurrent              int
	Ports                                 []uint16
	Balance, Cors, Username, PasswordHash string
	RealIP, HSTS                          bool
}

var safePath = regexp.MustCompile("^/[a-zA-Z0-9._~/-]{1,159}$")
var indexFile = regexp.MustCompile("^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,95}$")
var loginName = regexp.MustCompile("^[a-zA-Z0-9_.-]{1,48}$")
var bcryptHash = regexp.MustCompile(`^\$2[aby]\$10\$[./A-Za-z0-9]{53}$`)
var corsOrigin = regexp.MustCompile("^https?://[a-z0-9.:-]+$")

func (p sitePolicy) valid(r route) bool {
	for _, path := range []string{p.Folder, p.RewriteFrom, p.RewriteTo} {
		if path != "" && (!safePath.MatchString(path) || strings.Contains(path, "//") || strings.Contains(path+"/", "/../") || strings.Contains(path+"/", "/./")) {
			return false
		}
	}
	if (p.RewriteFrom == "") != (p.RewriteTo == "") || (p.Index != "" && !indexFile.MatchString(p.Index)) {
		return false
	}
	if p.MaxBodyMB < 0 || p.MaxBodyMB > 10240 || p.MaxConcurrent < 0 || p.MaxConcurrent > 10000 || len(p.Ports) > 4 {
		return false
	}
	if len(p.Ports) > 0 {
		switch p.Balance {
		case "least_conn", "random", "ip_hash", "round_robin":
		default:
			return false
		}
		seen := map[uint16]bool{r.Port: true}
		for _, port := range p.Ports {
			if port == 0 || seen[port] {
				return false
			}
			seen[port] = true
		}
	}
	if p.Cors != "" && p.Cors != "*" {
		origin, err := url.Parse(p.Cors)
		if err != nil || origin.Hostname() == "" || !corsOrigin.MatchString(p.Cors) {
			return false
		}
	}
	if (p.Username != "" || p.HSTS) && (r.HTTPOnly || r.Proxy == nil || !r.Proxy.ForceHTTPS) {
		return false
	}
	return (p.Username == "" && p.PasswordHash == "") || (loginName.MatchString(p.Username) && bcryptHash.MatchString(p.PasswordHash))
}

func (r route) render(b *bytes.Buffer) error {
	var p sitePolicy
	if r.Policy != nil {
		p = *r.Policy
	}
	if !p.valid(r) || (r.Certificate != nil && (r.HTTPOnly || !r.Certificate.matches(r.Domain))) {
		return errors.New("invalid site policy or certificate")
	}
	if r.HTTPOnly {
		b.WriteString("http://")
	} else if r.Proxy != nil {
		fmt.Fprintf(b, "http://%s, https://", r.Domain)
	}
	fmt.Fprintf(b, "%s {\n", r.Domain)
	if !r.HTTPOnly {
		if r.Certificate != nil {
			path := r.Certificate.path()
			fmt.Fprintf(b, "  tls %s.crt %s.key\n", path, path)
		} else if strings.HasSuffix(r.Domain, ".test") {
			b.WriteString("  tls internal\n")
		}
		if r.Proxy != nil && r.Proxy.ForceHTTPS {
			b.WriteString("  @http protocol http\n  redir @http https://{host}{uri} permanent\n")
		}
	}
	if r.Proxy != nil {
		switch r.Proxy.Compression {
		case "gzip", "zstd", "gzip zstd":
			fmt.Fprintf(b, "  encode %s\n", r.Proxy.Compression)
		}
		if r.Proxy.AccessLog {
			if r.SiteID == 0 {
				b.WriteString("  log\n")
			} else {
				fmt.Fprintf(b, "  log {\n    output file /var/lib/caddy/idc-site-%d.log {\n      roll_size 5MiB\n      roll_keep 2\n    }\n    format json\n  }\n", r.SiteID)
			}
		}
	}
	if p.MaxBodyMB > 0 {
		fmt.Fprintf(b, "  request_body {\n    max_size %dMiB\n  }\n", p.MaxBodyMB)
	}
	if p.HSTS {
		b.WriteString("  @secure protocol https\n  header @secure Strict-Transport-Security max-age=15552000\n")
	}
	if r.Proxy != nil && r.Proxy.Path != "" {
		b.WriteString("  @idc_proxy_path path ")
		if r.Proxy.Modifier == "exact" {
			b.WriteString(r.Proxy.Path)
		} else {
			b.WriteString(r.Proxy.Path + "*")
		}
		b.WriteString("\n  route {\n    handle @idc_proxy_path {\n")
		renderRouteHandlers(b, r, p, "      ")
		b.WriteString("    }\n    handle {\n      respond 404\n    }\n  }\n}\n")
		return nil
	}
	b.WriteString("  route {\n")
	renderRouteHandlers(b, r, p, "    ")
	b.WriteString("  }\n}\n")
	return nil
}

func renderRouteHandlers(b *bytes.Buffer, r route, p sitePolicy, indent string) {
	if p.Cors != "" && (r.Proxy == nil || !r.Proxy.Cors) {
		fmt.Fprintf(b, "%sheader {\n%s  Access-Control-Allow-Origin %s\n%s  Access-Control-Allow-Methods \"GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS\"\n%s  Access-Control-Allow-Headers \"Authorization, Content-Type\"\n%s}\n", indent, indent, p.Cors, indent, indent, indent)
		fmt.Fprintf(b, "%s@preflight {\n%s  method OPTIONS\n%s  header Access-Control-Request-Method *\n%s}\n", indent, indent, indent, indent)
	}
	if r.Proxy != nil && r.Proxy.Cors {
		fmt.Fprintf(b, "%sheader {\n%s  Access-Control-Allow-Origin %s\n", indent, indent, headerToken(r.Proxy.AllowOrigins))
		if r.Proxy.AllowMethods != "" {
			fmt.Fprintf(b, "%s  Access-Control-Allow-Methods %s\n", indent, headerToken(r.Proxy.AllowMethods))
		}
		if r.Proxy.AllowHeaders != "" {
			fmt.Fprintf(b, "%s  Access-Control-Allow-Headers %s\n", indent, headerToken(r.Proxy.AllowHeaders))
		}
		if r.Proxy.AllowCredentials {
			fmt.Fprintf(b, "%s  Access-Control-Allow-Credentials true\n", indent)
		}
		fmt.Fprintf(b, "%s  Vary Origin\n%s}\n", indent, indent)
		if r.Proxy.Preflight {
			fmt.Fprintf(b, "%s@preflight {\n%s  method OPTIONS\n%s  header Access-Control-Request-Method *\n%s}\n", indent, indent, indent, indent)
		}
	}
	if p.Cors != "" || (r.Proxy != nil && r.Proxy.Cors && r.Proxy.Preflight) {
		fmt.Fprintf(b, "%srespond @preflight 204\n", indent)
	}
	if p.Username != "" {
		fmt.Fprintf(b, "%sbasicauth {\n%s  %s %s\n%s}\n", indent, indent, p.Username, p.PasswordHash, indent)
	}
	if p.RewriteFrom != "" {
		fmt.Fprintf(b, "%srewrite %s %s\n", indent, p.RewriteFrom, p.RewriteTo)
	}
	if p.Index != "" {
		fmt.Fprintf(b, "%srewrite / /%s\n", indent, p.Index)
	}
	if p.Folder != "" {
		fmt.Fprintf(b, "%srewrite * %s{uri}\n", indent, p.Folder)
	}
	if r.Proxy != nil {
		switch r.Proxy.BrowserCache {
		case "enable":
			fmt.Fprintf(b, "%sheader Cache-Control %s\n", indent, headerToken(fmt.Sprintf("public, max-age=%d", cacheSeconds(r.Proxy.BrowserCacheTime, r.Proxy.BrowserCacheUnit))))
		case "disable":
			fmt.Fprintf(b, "%sheader Cache-Control %s\n%sheader Pragma no-cache\n%sheader Expires 0\n", indent, headerToken("no-store, no-cache, must-revalidate"), indent, indent)
		}
	}
	fmt.Fprintf(b, "%sreverse_proxy", indent)
	for _, port := range append([]uint16{r.Port}, p.Ports...) {
		fmt.Fprintf(b, " %s:%d", r.Address, port)
	}
	b.WriteString(" {\n")
	inner := indent + "  "
	if len(p.Ports) > 0 {
		fmt.Fprintf(b, "%slb_policy %s\n", inner, p.Balance)
	}
	if p.MaxConcurrent > 0 {
		fmt.Fprintf(b, "%sunhealthy_request_count %d\n", inner, p.MaxConcurrent)
	}
	writeProxyHeaders(b, r.Proxy, inner)
	if p.Username != "" {
		fmt.Fprintf(b, "%sheader_up -Authorization\n", inner)
	}
	if p.RealIP {
		fmt.Fprintf(b, "%sheader_up X-Real-IP {remote_host}\n", inner)
	}
	if r.HTTPS {
		sni := r.Domain
		if r.Proxy != nil && r.Proxy.UpstreamSNI != "" {
			sni = r.Proxy.UpstreamSNI
		}
		fmt.Fprintf(b, "%stransport http {\n%stls\n%stls_server_name %s\n", inner, inner+"  ", inner+"  ", sni)
		if r.Proxy != nil && r.Proxy.TLSVerify != nil && !*r.Proxy.TLSVerify {
			fmt.Fprintf(b, "%stls_insecure_skip_verify\n", inner+"  ")
		}
		fmt.Fprintf(b, "%s}\n", inner)
	}
	fmt.Fprintf(b, "%s}\n", indent)
}

func cacheSeconds(value int, unit string) int {
	if value <= 0 {
		return 0
	}
	multiplier := map[string]int{"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}[unit]
	if multiplier == 0 {
		multiplier = 3600
	}
	return value * multiplier
}
