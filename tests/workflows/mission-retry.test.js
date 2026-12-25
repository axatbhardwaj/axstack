import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const cli = `${import.meta.dir}/../../skills/axstack/scripts/handoff-check.js`;
const timeline = await Bun.file(`${import.meta.dir}/fixtures/owner-routing/timeline.json`).json();

test('retrying a recorded launch hold preserves one decision and leaves the proposed launch held', () => {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/axstack-mission-retry-`);
  const store = `${dir}/decisions.json`;
  const snapshot = `${dir}/decisions.handoff.json`;
  const { ticket, launchAttempt, observations } = timeline;
  const firstObservation = observations[0];
  const owner = {
    host: 'io',
    environmentId: 'fixture-environment',
    threadId: 'fixture-intake',
    threadLink: 't3-thread://fixture-environment/fixture-intake',
  };
  const input = {
    hold: {
      record: {
        schemaVersion: 2,
        recordType: 'waiting-turn',
        runId: launchAttempt.clientRequestId,
        recordedAt: firstObservation.at,
        owner,
        conditionId: 'launch-readback',
        diagnosis: 'Launch acknowledgement timed out.',
        authority: { scope: 'read-only', evidence: ticket.source },
        nextAction: { action: 'Read history again', mode: 'agent', evidence: launchAttempt.source },
        wake: { mechanism: 'named-external-check', id: 'history-read', scope: 'Read the remote mission history' },
        lifetime: { scope: 'run', expiresAt: '2032-04-06T12:00:00Z' },
        cleanupOwner: owner,
        waitKind: 'external-dependency',
        pause: false,
        dependency: { kind: 'none', id: 'none', evidence: [launchAttempt.source], pr: null },
        lastMeaningfulProgress: { at: firstObservation.openAction.blockedSince, evidence: launchAttempt.source },
        nextEligibleCheck: null,
      },
      step: {
        class: 'delegate-task',
        target: { runId: launchAttempt.clientRequestId },
        undo: [],
        description: 'Try the launch again.',
        assumption: 'The timed-out launch created no child.',
      },
      grants: [],
    },
    decisions: [
      {
        id: 'launch-readback',
        state: 'open',
        summary: 'Reconcile the first launch before retrying.',
        source: launchAttempt.source,
        scope: ticket.revision,
        revision: '1',
      },
    ],
  };

  function check(written) {
    const result = Bun.spawnSync(
      [process.execPath, '--no-env-file', cli, 'check', '--input', '-', '--decisions', store, '--json'],
      {
        cwd: dir,
        env: { PATH: dir, TMPDIR: dir },
        stdin: Buffer.from(JSON.stringify(input)),
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 3000,
      },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(2);
    const output = JSON.parse(result.stdout.toString());
    const terms = Object.fromEntries(output.terms.map((term) => [term.term, term]));
    expect(output.grantsAuthority).toBe(false);
    expect(terms.hold).toMatchObject({ state: 'fail', evidence: { decision: 'hold', holdCode: 'irreversible' } });
    expect(terms.record).toMatchObject({ state: 'pass', evidence: { written } });
  }

  check(true);
  const saved = readFileSync(snapshot, 'utf8');
  expect(JSON.parse(saved).decisions).toEqual([{ id: 'launch-readback', revision: '1' }]);

  check(false);
  expect(readFileSync(snapshot, 'utf8')).toBe(saved);
  expect(JSON.parse(readFileSync(store, 'utf8')).decisions).toEqual([
    { ...input.decisions[0], grantsAuthority: false },
  ]);
});
