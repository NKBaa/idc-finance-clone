import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const buildInputs = new URL('../tools/windows-server-2022/', import.meta.url);

test('Windows Server 2022 build inputs enable Remote Desktop before first logon', async () => {
  const [answerFile, firstLogonScript, buildScript, syncScript] = await Promise.all([
    readFile(new URL('Autounattend.xml', buildInputs), 'utf8'),
    readFile(new URL('win2022-setup.ps1', buildInputs), 'utf8'),
    readFile(new URL('build-media.sh', buildInputs), 'utf8'),
    readFile(new URL('apply-build-inputs.ps1', buildInputs), 'utf8'),
  ]);

  assert.match(answerFile, /<settings pass="specialize">[\s\S]*?<component name="Microsoft-Windows-TerminalServices-LocalSessionManager"[\s\S]*?<fDenyTSConnections>false<\/fDenyTSConnections>/);
  assert.match(answerFile, /<component name="Networking-MPSSVC-Svc"[\s\S]*?<FirewallGroup[^>]*wcm:keyValue="RemoteDesktop"[\s\S]*?<Active>true<\/Active>[\s\S]*?<Group>@FirewallAPI\.dll,-28752<\/Group>[\s\S]*?<Profile>all<\/Profile>/);
  assert.match(firstLogonScript, /Enable-NetFirewallRule\s+-Name\s+'RemoteDesktop-UserMode-In-TCP','RemoteDesktop-UserMode-In-UDP'\s+-ErrorAction Stop/);
  assert.match(firstLogonScript, /-Protocol TCP -LocalPort 3389/);
  assert.match(firstLogonScript, /-Protocol UDP -LocalPort 3389/);
  assert.match(firstLogonScript, /Restart-Service -Name 'TermService'/);
  assert.match(firstLogonScript, /Start-Service -Name 'TermService' -ErrorAction Stop/);
  assert.match(firstLogonScript, /catch \{\s*Log \('rdp error: ' \+ \$_.Exception.Message\)\s*throw\s*\}/);
  assert.match(firstLogonScript, /WIN2022-READY\.txt/);
  assert.match(buildScript, /Autounattend\.xml/);
  assert.match(buildScript, /WINDOWS_TEMPLATE_BUILD_PASSWORD/);
  assert.match(buildScript, /secrets\.token_urlsafe\(48\)/);
  assert.match(buildScript, /for image_index in \$\(seq 1 "\$IMAGE_COUNT"\)/);
  assert.match(buildScript, /wimlib-imagex update "\$ISO_TREE\/sources\/install\.wim" "\$image_index"/);
  assert.match(buildScript, /Autounattend\.xml\.template/);
  assert.match(buildScript, /rm -f "\$RENDERED_ANSWER"/);
  assert.equal(answerFile.split('__WINDOWS_TEMPLATE_BUILD_PASSWORD__').length - 1, 2);
  assert.match(syncScript, /PVE学校\\tools/);
  assert.match(syncScript, /PVE物理机\\tools/);
  for (const fileName of ['Autounattend.xml', 'win2022-setup.ps1', 'build-media.sh']) {
    assert.ok(syncScript.includes(`'${fileName}'`));
  }
});
