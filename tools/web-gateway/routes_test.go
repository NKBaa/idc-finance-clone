package main

import (
	"net/netip"
	"strings"
	"testing"
)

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

func TestInvalidSnapshot(t *testing.T) {
	for _, input := range []string{`{}`, `{"revision":2}`, `{"revision":1,"routes":null}`, `{"revision":1,"routes":[]}{}`, `{"revision":1,"routes":[],"raw":true}`} {
		if _, err := decodeSnapshot(strings.NewReader(input)); err == nil {
			t.Error(input)
		}
	}
	own := map[netip.Addr]bool{netip.MustParseAddr("10.0.0.2"): true}
	for _, r := range []route{
		{"site.test", "10.0.0.2", 2019, false}, {"site.test", "127.0.0.1", 443, false},
		{"site.test", "169.254.169.254", 80, false}, {"site.test", "192.168.1.4", 0, false},
		{"*.test", "10.0.0.1", 80, false}, {"x.test\n}", "10.0.0.1", 80, false},
	} {
		if _, err := (snapshot{1, []route{r}}).render(own); err == nil {
			t.Errorf("accepted %+v", r)
		}
	}
}
