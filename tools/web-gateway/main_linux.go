package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

const configPath = "/etc/caddy/Caddyfile"
const version = "0.1.0"

func reload(path string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// The running Caddy instance validates and atomically activates a complete config.
	cmd := exec.CommandContext(ctx, "/usr/bin/caddy", "reload", "--config", path, "--adapter", "caddyfile", "--address", "127.0.0.1:2019")
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

func install(path string, previous, next []byte, activate func(string) error) error {
	if bytes.Equal(previous, next) {
		return activate(path)
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".gateway-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	if _, err = temp.Write(next); err != nil {
		return err
	}
	if err = temp.Chmod(0644); err != nil {
		return err
	}
	if err = temp.Sync(); err != nil {
		return err
	}
	if err = temp.Close(); err != nil {
		return err
	}
	if err = activate(temp.Name()); err != nil {
		// A timed-out reload might have reached Caddy.
		return errors.Join(err, activate(path))
	}
	if err = os.Rename(temp.Name(), path); err != nil {
		return errors.Join(err, activate(path))
	}
	return nil
}

func execute() error {
	if len(os.Args) != 2 || (os.Args[1] != "status" && os.Args[1] != "apply") {
		return errors.New("usage: idc-gateway status|apply")
	}
	lock, err := os.OpenFile("/run/idc-gateway.lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	previous, err := os.ReadFile(configPath)
	if err != nil {
		return err
	}
	var revision uint64
	var count int
	if _, err = fmt.Sscanf(string(previous), "# idc-web-gateway %d %d", &revision, &count); err != nil {
		return errors.New("unmanaged Caddyfile")
	}
	if os.Args[1] == "apply" {
		cfg, err := decodeSnapshot(os.Stdin)
		if err != nil {
			return err
		}
		ips, err := net.InterfaceAddrs()
		if err != nil {
			return err
		}
		local := make(map[netip.Addr]bool)
		for _, ip := range ips {
			if prefix, err := netip.ParsePrefix(ip.String()); err == nil {
				local[prefix.Addr().Unmap()] = true
			}
		}
		next, err := cfg.render(local)
		if err != nil {
			return err
		}
		if cfg.Revision < revision || (cfg.Revision == revision && !bytes.Equal(next, previous)) {
			return errors.New("stale or conflicting revision")
		}
		if err = install(configPath, previous, next, reload); err != nil {
			return err
		}
		revision = cfg.Revision
		count = len(cfg.Routes)
	}
	active := exec.Command("/usr/bin/systemctl", "is-active", "--quiet", "caddy").Run() == nil
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"version": version, "revision": revision, "routes": count, "active": active})
}

func main() {
	if err := execute(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
