import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
const root = `${import.meta.dir}/../../skills/axstack`;

test('opt-in service runs the bounded apply command every five minutes', () => {
  const service = readFileSync(`${root}/systemd/axstack-default-sync.service`, 'utf8');
  expect(service).toMatch(/^Type=oneshot$/m);
  expect(service).toMatch(/^UMask=0077$/m);
  expect(service).toMatch(/^TimeoutStartSec=180$/m);
  expect(service).toMatch(/^ExecStart=\/usr\/bin\/env bun %h\/\.agents\/skills\/axstack\/scripts\/sync-default\.js --apply$/m);
  const timer = readFileSync(`${root}/systemd/axstack-default-sync.timer`, 'utf8');
  for (const line of ['OnStartupSec=5min', 'OnUnitActiveSec=5min', 'Unit=axstack-default-sync.service', 'WantedBy=timers.target']) {
    expect(timer.split('\n')).toContain(line);
  }
});
