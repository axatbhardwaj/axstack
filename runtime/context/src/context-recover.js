import { contextFiles, requireSafe } from './context-files.js';
import {
  ContextRecoveryError, PENDING, claimWriter, readWriter, recoverable,
} from './context-lock.js';
import { LOCK } from './context-state.js';
import {
  clearJournal, inspectInternalStages, inspectTransaction, readJournal,
  requireImage, rollbackJournal,
} from './context-transaction.js';

function plan(home, writer) {
  inspectInternalStages(home, writer);
  if (writer.raw === null) return { journal: null, recovery: 'clear-lock' };
  const journal = readJournal(home, writer.raw);
  if (journal.txId !== writer.owner.txId) {
    throw ContextRecoveryError.at(PENDING);
  }
  const observed = inspectTransaction(home, journal);
  if (observed.state === 'foreign') requireImage(observed, 'before');
  return { journal, recovery: observed.state === 'after' ? 'commit' : 'rollback' };
}

// Preview by default. Result fields are safe for CLI JSON or text output.
export function recoverContext(home, apply = false) {
  let fallbackPath = 'HOME';
  try {
    const files = contextFiles(home);
    fallbackPath = LOCK;
    const writer = readWriter(files);
    if (!writer) return { action: 'unchanged', gaps: [] };
    if (!recoverable(writer)) {
      return { action: 'held', gaps: ['Writer is active or awaiting an owner'] };
    }
    const { journal, recovery } = plan(home, writer);
    if (!apply) return { action: 'preview', recovery, gaps: [] };

    const claim = claimWriter(files, writer);
    try {
      const verify = () => {
        const current = claim.verify();
        requireSafe(current.raw === writer.raw);
      };
      verify();
      requireSafe(plan(home, writer).recovery === recovery);
      if (recovery === 'rollback') rollbackJournal(home, journal, verify);
      clearJournal(files, claim.verify, journal, writer.raw,
        recovery === 'commit' ? 'after' : 'before');
      const action = recovery === 'commit' ? 'committed' :
        recovery === 'rollback' ? 'rolled-back' : 'cleared';
      return { action, recovery, gaps: [] };
    } finally {
      claim.release();
    }
  } catch (error) {
    const message = error instanceof ContextRecoveryError ? error.message :
      `Cannot safely recover ${fallbackPath}`;
    return { action: 'held', gaps: [message] };
  }
}
