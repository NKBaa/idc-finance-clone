#!/bin/sh
# Run inside a dedicated Debian gateway with Caddy and qemu-guest-agent installed.
set -eu
cd "$(dirname "$0")"
config=/etc/caddy/Caddyfile
if ! grep -q '^# idc-web-gateway ' "$config"; then
    expected=$(awk '$2=="etc/caddy/Caddyfile" {print $1}' /var/lib/dpkg/info/caddy.md5sums)
    if [ -z "$expected" ]; then
        expected=$(dpkg-query -W -f='${Conffiles}' caddy | awk '$1=="/etc/caddy/Caddyfile" {print $2}')
    fi
    test -n "$expected" && test "$(md5sum "$config" | cut -d' ' -f1)" = "$expected" || {
        echo 'Existing Caddyfile is not the package default' >&2
        exit 1
    }
    cat >"$config.new" <<'EOF'
# idc-web-gateway 0 0
http://:80 {
  respond 404
}
EOF
    caddy validate --config "$config.new" --adapter caddyfile
    mv "$config.new" "$config"
fi
install -d -o caddy -g caddy -m 0750 /var/lib/caddy
install -d -o caddy -g caddy -m 0750 /var/lib/caddy/.local
install -d -o caddy -g caddy -m 0750 /var/lib/caddy/.local/share
install -d -o caddy -g caddy -m 0750 /var/lib/caddy/.local/share/caddy
install -m 0755 idc-gateway /usr/local/bin/idc-gateway.new
mv /usr/local/bin/idc-gateway.new /usr/local/bin/idc-gateway
systemctl enable --now caddy
systemctl reload caddy
/usr/local/bin/idc-gateway status
