#!/bin/bash
# Build an unattended Windows Server 2022 installation ISO with VirtIO 2k22 drivers
# injected into the WinPE boot image at X:\drivers, plus Autounattend.xml at ISO root.
set -euo pipefail

TOOLS_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
WIN_ISO=/var/lib/vz/template/iso/zh-cn_windows_server_2022_updated_sep_2024_x64_dvd_cab4e960.iso
VIRTIO_ISO=/var/lib/vz/template/iso/virtio-win-0.1.302.iso
OUT=/var/lib/vz/template/iso/win2022-auto-unattend.iso
WORK=/root/winbuild
ISO_TREE=$WORK/iso
ANSWER_TEMPLATE=$WORK/Autounattend.xml.template
RENDERED_ANSWER=$WORK/Autounattend.rendered.xml

echo "=== [0/9] prep ==="
mkdir -p "$WORK" "$ISO_TREE" "$WORK/drivers" /mnt/winiso /mnt/virtio
cp -f "$TOOLS_DIR/Autounattend.xml" "$ANSWER_TEMPLATE"
cp -f "$TOOLS_DIR/win2022-setup.ps1" "$WORK/win2022-setup.ps1"
mountpoint -q /mnt/winiso || mount -o loop,ro "$WIN_ISO" /mnt/winiso
mountpoint -q /mnt/virtio || mount -o loop,ro "$VIRTIO_ISO" /mnt/virtio
df -h / | tail -1

echo "=== [1/9] copy Windows ISO tree (6.2G) ==="
if [ ! -f "$ISO_TREE/setup.exe" ]; then
  cp -a /mnt/winiso/. "$ISO_TREE/"
fi
sync
ls "$ISO_TREE" | head

echo "=== [2/9] stage VirtIO 2k22 driver files ==="
DRV_DIRS="amd64/2k22 viostor/2k22/amd64 vioscsi/2k22/amd64 NetKVM/2k22/amd64 Balloon/2k22/amd64 vioserial/2k22/amd64 viorng/2k22/amd64 vioinput/2k22/amd64 viofs/2k22/amd64 pvpanic/2k22/amd64 qemufwcfg/2k22/amd64 qemupciserial/2k22/amd64 viomem/2k22/amd64 smbus/2k22/amd64 viosock/2k22/amd64"
for d in $DRV_DIRS; do
  if [ -d "/mnt/virtio/$d" ]; then
    for ext in inf sys cat; do
      for f in /mnt/virtio/$d/*.$ext; do
        [ -e "$f" ] && cp -f "$f" "$WORK/drivers/"
      done
    done
  fi
done
echo "driver files staged: $(ls "$WORK/drivers" | wc -l)"
ls "$WORK/drivers"
DUP=$(ls "$WORK/drivers" | sort | uniq -d || true)
if [ -n "$DUP" ]; then echo "ERROR duplicate driver filenames: $DUP"; exit 1; fi
# sanity: mandatory storage driver present
for f in vioscsi.inf vioscsi.sys vioscsi.cat netkvm.inf; do
  [ -f "$WORK/drivers/$f" ] || { echo "ERROR missing $f"; exit 1; }
done

echo "=== [3/9] inject drivers into boot.wim image 2 (Microsoft Windows Setup) ==="
wimlib-imagex info "$ISO_TREE/sources/boot.wim" | sed -n '1,20p'
wimlib-imagex update "$ISO_TREE/sources/boot.wim" 2 --command="add $WORK/drivers /drivers"
echo "--- verify boot.wim /drivers ---"
wimlib-imagex dir "$ISO_TREE/sources/boot.wim" 2 --path=/drivers | head -20
wimlib-imagex dir "$ISO_TREE/sources/boot.wim" 2 --path=/drivers | grep -qi vioscsi.inf || { echo "ERROR vioscsi.inf not in boot.wim"; exit 1; }

echo "=== [4/9] inject first-logon script into all install.wim images ==="
IMAGE_COUNT=$(wimlib-imagex info "$ISO_TREE/sources/install.wim" | awk '/^Image Count:/ { print $3 }')
[[ "$IMAGE_COUNT" =~ ^[1-9][0-9]*$ ]] || { echo "ERROR install.wim image count is missing"; exit 1; }
for image_index in $(seq 1 "$IMAGE_COUNT"); do
  wimlib-imagex update "$ISO_TREE/sources/install.wim" "$image_index" --command="add $WORK/win2022-setup.ps1 /Windows/win2022-setup.ps1"
  wimlib-imagex dir "$ISO_TREE/sources/install.wim" "$image_index" --path=/Windows/win2022-setup.ps1 > /dev/null
done

echo "=== [5/9] place Autounattend.xml at ISO root ==="
python3 - "$ANSWER_TEMPLATE" "$RENDERED_ANSWER" <<'PY'
import os
import re
import secrets
import sys
from pathlib import Path

password = os.environ.get('WINDOWS_TEMPLATE_BUILD_PASSWORD') or secrets.token_urlsafe(48)
if not re.fullmatch(r'[A-Za-z0-9_-]{24,80}', password):
    raise SystemExit('Set WINDOWS_TEMPLATE_BUILD_PASSWORD to a unique 24-80 character URL-safe password.')
if sum(bool(re.search(pattern, password)) for pattern in (r'[A-Z]', r'[a-z]', r'[0-9]', r'[^A-Za-z0-9]')) < 3:
    raise SystemExit('WINDOWS_TEMPLATE_BUILD_PASSWORD must meet Windows password complexity requirements.')

source = Path(sys.argv[1]).read_text(encoding='utf-8')
placeholder = '__WINDOWS_TEMPLATE_BUILD_PASSWORD__'
if source.count(placeholder) != 2:
    raise SystemExit('Autounattend.xml must contain the build-password placeholder in both setup fields.')
Path(sys.argv[2]).write_text(source.replace(placeholder, password), encoding='utf-8')
PY
cp -f "$RENDERED_ANSWER" "$ISO_TREE/Autounattend.xml"
ls -l "$ISO_TREE/Autounattend.xml"

echo "=== [6/9] build ISO (xorriso, iso-level 3 for >4G install.wim) ==="
rm -f "$OUT"
xorriso -as mkisofs \
  -iso-level 3 \
  -J -joliet-long \
  -r \
  -V "WIN2022AUTO" \
  -b boot/etfsboot.com -no-emul-boot -boot-load-size 8 -boot-info-table \
  -eltorito-alt-boot -e efi/microsoft/boot/efisys_noprompt.bin -no-emul-boot \
  -o "$OUT" "$ISO_TREE"
sync
ls -lh "$OUT"
sha256sum "$OUT" | tee "$WORK/auto-iso.sha256"

echo "=== [7/9] verify built ISO mounts and contains answer file ==="
mkdir -p /mnt/newiso
umount /mnt/newiso 2>/dev/null || true
mount -o loop,ro "$OUT" /mnt/newiso
ls -l /mnt/newiso/Autounattend.xml
head -3 /mnt/newiso/Autounattend.xml
wimlib-imagex dir /mnt/newiso/sources/boot.wim 2 --path=/drivers | grep -i vioscsi.inf
wimlib-imagex info /mnt/newiso/sources/install.wim | grep -E 'Image Count|Index|Name' | head -10
ls -l /mnt/newiso/sources/install.wim /mnt/newiso/sources/boot.wim

echo "=== [8/9] checksums of key media ==="
sha256sum /mnt/newiso/sources/boot.wim
md5sum /mnt/newiso/sources/install.wim | cut -c1-16

echo "=== [9/9] cleanup mounts, keep build tree for now ==="
umount /mnt/newiso
umount /mnt/winiso
umount /mnt/virtio
rm -f "$RENDERED_ANSWER" "$ISO_TREE/Autounattend.xml"
df -h / | tail -1
echo "BUILD_OK"
