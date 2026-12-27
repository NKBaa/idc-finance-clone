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
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const configPath = "/etc/caddy/Caddyfile"
const caddyDataDir = "/var/lib/caddy"

var version = "0.3.3"

func reload(path string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// The running Caddy instance validates and atomically activates a complete config.
	cmd := exec.CommandContext(ctx, "/usr/bin/caddy", "reload", "--config", path, "--adapter", "caddyfile", "--address", "127.0.0.1:2019")
	cmd.Env = append(os.Environ(), "HOME=/root", "XDG_CONFIG_HOME=/root/.config")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err == nil {
		return nil
	}
	output := stderr.String()
	if len(output) > 1600 {
		output = output[len(output)-1600:]
	}
	if output = strings.TrimSpace(output); output != "" {
		return fmt.Errorf("Caddy reload failed: %w: %s", err, output)
	}
	return fmt.Errorf("Caddy reload failed: %w", err)
}

func ensureCaddyStorage(root string, uid, gid int) error {
	paths := []string{root, filepath.Join(root, ".local"), filepath.Join(root, ".local", "share"), filepath.Join(root, ".local", "share", "caddy")}
	for _, path := range paths {
		if err := os.MkdirAll(path, 0750); err != nil {
			return err
		}
		if err := os.Chown(path, uid, gid); err != nil {
			return err
		}
		if err := os.Chmod(path, 0750); err != nil {
			return err
		}
	}
	return nil
}

func install(path string, previous, next []byte, gid int, activate func(string) error) error {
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
	if err = temp.Chown(0, gid); err != nil {
		return err
	}
	if err = temp.Chmod(0640); err != nil {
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

func apply(cfg snapshot, previous, next []byte) error {
	caddyUser, err := user.Lookup("caddy")
	if err != nil {
		return err
	}
	uid, err := strconv.Atoi(caddyUser.Uid)
	if err != nil {
		return err
	}
	group, err := user.LookupGroup("caddy")
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(group.Gid)
	if err != nil {
		return err
	}
	if err = ensureCaddyStorage(caddyDataDir, uid, gid); err != nil {
		return err
	}
	if err = os.MkdirAll(certDir, 0750); err != nil {
		return err
	}
	if err = os.Chown(certDir, 0, gid); err != nil {
		return err
	}
	if err = os.Chmod(certDir, 0750); err != nil {
		return err
	}
	// Content-addressed files keep the previous configuration usable during rollback.
	keep := make(map[string]bool)
	for _, r := range cfg.Routes {
		c := r.Certificate
		if c == nil {
			continue
		}
		for suffix, data := range map[string]string{".crt": c.PEM, ".key": c.Key} {
			path := c.path() + suffix
			if err = install(path, nil, []byte(data), gid, func(string) error { return nil }); err != nil {
				return err
			}
			keep[path] = true
		}
	}
	if err = install(configPath, previous, next, gid, reload); err != nil {
		return err
	}
	managed := regexp.MustCompile(`^[a-f0-9]{64}\.(key|crt)$`)
	files, err := os.ReadDir(certDir)
	if err != nil {
		return err
	}
	for _, file := range files {
		path := filepath.Join(certDir, file.Name())
		if managed.MatchString(file.Name()) && !keep[path] && file.Type().IsRegular() {
			if err = os.Remove(path); err != nil {
				return err
			}
		}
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
		if err = apply(cfg, previous, next); err != nil {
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
