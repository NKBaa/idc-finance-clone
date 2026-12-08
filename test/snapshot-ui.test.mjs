import assert from 'node:assert/strict';
import { appSource } from './app-source.mjs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = appSource;
const between = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const { snapshotSection, snapshotTable } = runInNewContext([
  between('const e =', 'function progressBar'),
  between('const btn =', 'const select ='),
  between('const zSettingRow =', 'const zPanel ='),
  // 拆分后快照表单移到文件前部，单独截取。
  between('function snapshotSection(', 'function listTrafficHtml'),
  between('const record =', 'const view ='),
  '({ snapshotSection, snapshotTable })',
].join('\n'), { icon: () => '<svg></svg>' });

test('snapshot forms share the same controls while honoring each API name rule', () => {
  for (const managed of [false, true]) {
    const form = snapshotSection({ managed });
    const namePattern = /name="name"[^>]+pattern="([^"]+)"/.exec(form)[1];
    const pattern = new RegExp(`^(?:${namePattern})$`, 'v');
    assert.ok(pattern.test('before-upgrade_0.1'));
    assert.equal(pattern.test('1-backup'), managed);
    assert.ok(!pattern.test('invalid name'));
    assert.match(form, /name="vmstate"/);
    assert.doesNotMatch(form, /name="disk"/);
    assert.equal(form.includes('snapshot-quota-text'), managed);
  }
});

test('snapshot list keeps the managed status and escapes user descriptions', () => {
  for (const managed of [false, true]) {
    const { columns, rows, emptyMarkup } = snapshotTable([{
      name: 'before', snapName: 'before', description: '<example>', vmstate: true, status: 'completed',
    }], { managed });
    assert.equal(columns.includes('状态'), managed);
    assert.equal(rows[0].cells.length, columns.length);
    assert.equal(rows[0].cells[1], '&lt;example&gt;');
    assert.equal(rows[0].cells[2], '是');
    assert.match(rows[0].cells.at(-1), managed ? /data-snapshot-delete="before"/ : /data-vm-snap-del="before"/);
    assert.match(emptyMarkup, /暂无快照/);
  }
});
