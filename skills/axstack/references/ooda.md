# Observe-Orient-Decide-Act (OODA)

Drivers use OODA; workers follow their brief.

- Grants no authority, role, dispatch, wake, record, attempt, or hold change.
- On conflict, phase contract or dispatch brief governs.
- Observe: Read current authorized phase sources (repo, forge, runtime, logs, existing advice, run record) as applicable. Memory, prior reads, and guesses are not facts. Mark unreadable facts unknown. Valid unchanged receipts are readable facts.
- Orient: Compare facts to scope, spec, invariants, prior failures, and receipts as applicable. Route scope mismatches to owner. Changed inputs invalidate affected receipts.
- Decide: Pick one bounded step or ready batch and check. Contracts set who decides (driver or user) and when advice informs them. Advisers never decide, approve, or clear holds. OODA never converts or clears user holds.
- Act: Take the smallest checkable step. In report-only work, report. Observe results when next permitted; never poll running delegates or sleep-loop.
- Owning phase sets attempt or round budget counts. OODA never resets or expands budgets. At exit, hold, or budget end, stop affected work; continue independent authorized work.
