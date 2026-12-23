package main

import (
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestSitePolicy(t *testing.T) {
	p := &sitePolicy{Folder: "/app", Index: "home.html", RewriteFrom: "/legacy", RewriteTo: "/login", MaxBodyMB: 5, MaxConcurrent: 10, Ports: []uint16{8081, 8082}, Balance: "least_conn", RealIP: true, HSTS: true, Cors: "https://app.example.org", Username: "member", PasswordHash: "$2b$10$" + strings.Repeat("a", 53)}
	r := route{Domain: "site.example.org", Address: "10.0.0.5", Port: 8080, SiteID: 55, Policy: p, Proxy: &proxyConfig{AccessLog: true, ForceHTTPS: true, ResponseHeaders: []proxyHeader{{"X-Example", "two words"}}}}
	alias := r
	alias.Domain = "other.example.org"
	alias.HTTPS = true
	cfg := snapshot{3, []route{r, alias,
		{Domain: "plain.example.org", Address: r.Address, Port: 80, HTTPOnly: true},
		{Domain: "local.example.test", Address: r.Address, Port: 8080, Proxy: &proxyConfig{Websocket: true}},
	}}
	data, err := cfg.render(nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"idc-site-55.log", "rewrite / /home.html", "rewrite * /app{uri}", "10.0.0.5:8082", "lb_policy least_conn", "unhealthy_request_count 10", "header_up -Authorization", "http://plain.example.org"} {
		if !strings.Contains(string(data), s) {
			t.Fatal(s)
		}
	}
	if caddy, err := exec.LookPath("caddy"); err == nil {
		path := filepath.Join(t.TempDir(), "Caddyfile")
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(caddy, "adapt", "--config", path, "--adapter", "caddyfile")

		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v", out, err)
		}
	}
	for _, bad := range []sitePolicy{{Folder: "/../admin"}, {Ports: []uint16{8080}, Balance: "random"}, {Cors: "*\n}"}, {Username: "member"}, {RewriteTo: "/x"}} {
		if bad.valid(r) {
			t.Errorf("invalid policy accepted: %+v", bad)
		}
	}
}

func TestSnapshot(t *testing.T) {
	input := `{"revision":42,"routes":[{"domain":"b.gateway.test","address":"10.0.0.2","port":80},{"domain":"a.example.org","address":"192.168.1.20","port":443,"https":true}]}`
	cfg, err := decodeSnapshot(strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	data, err := cfg.render(nil)
	if err != nil {
		t.Fatal(err)
	}
	rendered := string(data)
	for _, part := range []string{"# idc-web-gateway 42 2", "tls_server_name a.example.org", "tls internal", "reverse_proxy 10.0.0.2:80"} {
		if !strings.Contains(rendered, part) {
			t.Errorf("missing %q", part)
		}
	}
	if strings.Count(rendered, "tls internal") != 1 || strings.Index(rendered, "a.example.org") > strings.Index(rendered, "b.gateway.test") {
		t.Fatal(rendered)
	}
	cfg.Routes = append(cfg.Routes, cfg.Routes[0])
	if _, err := cfg.render(nil); err == nil {
		t.Fatal("duplicate domain accepted")
	}
}

func TestAdvancedProxyOptions(t *testing.T) {
	input := "{\"revision\":9,\"routes\":[{\"domain\":\"app.example.org\",\"address\":\"10.0.0.2\",\"port\":443,\"https\":true,\"proxy\":{\"forceHttps\":true,\"compression\":\"gzip zstd\",\"upstreamHost\":\"origin.example.org\",\"upstreamSni\":\"origin.example.org\",\"requestHeaders\":[{\"name\":\"X-Forwarded-Proto\",\"value\":\"https\"}],\"responseHeaders\":[{\"name\":\"X-Frame-Options\",\"value\":\"DENY\"}],\"accessLog\":true,\"websocket\":true}}]}"
	cfg, err := decodeSnapshot(strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	data, err := cfg.render(nil)
	if err != nil {
		t.Fatal(err)
	}
	rendered := string(data)
	for _, part := range []string{"redir @http https://{host}{uri} permanent", "encode gzip zstd", "log", "header_up Host origin.example.org", "header_up X-Forwarded-Proto https", "header_down X-Frame-Options DENY", "tls_server_name origin.example.org"} {
		if !strings.Contains(rendered, part) {
			t.Errorf("missing %q in %s", part, rendered)
		}
	}
}

func TestInvalidSnapshot(t *testing.T) {
	for _, input := range []string{`{}`, `{"revision":2}`, `{"revision":1,"routes":null}`, `{"revision":1,"routes":[]}{}`, `{"revision":1,"routes":[],"raw":true}`} {
		if _, err := decodeSnapshot(strings.NewReader(input)); err == nil {
			t.Error(input)
		}
	}
	own := map[netip.Addr]bool{netip.MustParseAddr("10.0.0.2"): true}
	for _, r := range []route{
		{Domain: "site.test", Address: "10.0.0.2", Port: 2019, HTTPS: false}, {Domain: "site.test", Address: "127.0.0.1", Port: 443, HTTPS: false},
		{Domain: "site.test", Address: "169.254.169.254", Port: 80, HTTPS: false}, {Domain: "site.test", Address: "192.168.1.4", Port: 0, HTTPS: false},
		{Domain: "*.test", Address: "10.0.0.1", Port: 80, HTTPS: false}, {Domain: "x.test\n}", Address: "10.0.0.1", Port: 80, HTTPS: false},
	} {
		if _, err := (snapshot{1, []route{r}}).render(own); err == nil {
			t.Errorf("accepted %+v", r)
		}
	}
}
