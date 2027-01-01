"""Exercise the release binary with temporary state and synthetic inputs."""

import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from copy import deepcopy
from fnmatch import fnmatchcase
from io import BytesIO
from pathlib import Path
from typing import NamedTuple
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
CARDS = ROOT / "tests/fixtures/cards.json"
NOW = "2026-01-01T05:00:00Z"
LABS = ("claude", "openai", "google")
SAFETY_FIELDS = dict(queuedRunCount=0, scheduled=False, pendingRequestCount=0,
                     activeRunId=None, latestRunId="run-1", title="Draft notes",
                     settledAt=None, snoozedUntil=None)
SAFE = dict(SAFETY_FIELDS, providerInstanceId="antigravity")
LINK = dict(host="forge.example", repository="org/project", number=7, watching=False)
CHAT = dict(threadId="chat", environmentId="env-1", status="idle",
            model="gemini-4-neon", providerInstanceId="antigravity", updatedAt="2026-01-01T04:00:00Z")


class Field(NamedTuple):
    clear: object
    rule: str
    block: object = ...  # Metadata has no blocking value.
    losses: tuple = ()


REQUIRED = "required"
OMITTED = "T3 omits when clear"
CALLER = "caller supplies only when set"
PACED = "pacePools always writes it"
OUTLOOK = "optional quota status evidence"
# Exact exceptions for damaged blockers. A missing optional name uses
# the same default as a clear row. Some also accept an explicit null.
ABSENT = ("delete", "typo")
CLEAR_NULL = ("null",)  # Explicit null confirms that the field is clear.
NULLABLE = ABSENT + CLEAR_NULL
# A different well-formed identity refers to another chat.
OTHER_ID = ("changed", "added", "reversed")
# A title is free text. An intact role tag still protects after text is added.
FREE_TEXT = ("changed", "reversed")
RECENT = {"env-1::chat": {"lastSwitchedAt": NOW}}
FIELDS = {
    "RawThreadRow": {
        "threadId": Field("chat", REQUIRED, "other", OTHER_ID),
        "environmentId": Field("env-1", REQUIRED, "env-2", OTHER_ID),
        "status": Field("idle", REQUIRED, "running"),
        "updatedAt": Field(CHAT["updatedAt"], REQUIRED, NOW),
        "model": Field(CHAT["model"], REQUIRED, "custom"),
        "providerInstanceId": Field("antigravity", REQUIRED, "codex"),
        "activeRunId": Field(None, REQUIRED, "running", CLEAR_NULL),
        "latestRunId": Field("run", REQUIRED, None),
        "queuedRunCount": Field(0, REQUIRED, 1),
        "pendingRequestCount": Field(0, REQUIRED, 1),
        "scheduled": Field(False, REQUIRED, True),
        "title": Field("Notes", REQUIRED, "[CMD] Notes", FREE_TEXT),
        "role": Field("", CALLER, "owner", NULLABLE),
        "seenLabs": Field([], "optional handoff hint"),
        "parentThreadId": Field(None, OMITTED, "parent", NULLABLE),
        "relationshipToParent": Field(None, OMITTED, "fork", NULLABLE),
        "delegatedFrom": Field(None, OMITTED, {"threadId": "parent"}, NULLABLE),
        "movedTo": Field(None, OMITTED, {"threadId": "next"}, NULLABLE),
        "settled": Field(False, "list omits flag, check settledAt", True, ABSENT),
        "archived": Field(False, "list omits flag, check archivedAt", True, ABSENT),
        "snoozed": Field(False, "list omits flag, check snoozedUntil", True, ABSENT),
        "settledAt": Field(None, REQUIRED, NOW, CLEAR_NULL),
        "archivedAt": Field("", OMITTED, NOW, ABSENT),
        "snoozedUntil": Field(None, REQUIRED, NOW, CLEAR_NULL),
        "pinned": Field(False, OMITTED, True, ABSENT),
        "pinnedModel": Field(False, CALLER, True, ABSENT),
        "readOnly": Field(False, OMITTED, True, ABSENT),
        "waitingForInput": Field(False, OMITTED, True, ABSENT),
        "blockedOnThreadWait": Field(False, OMITTED, True, ABSENT),
        "pendingBackgroundTasks": Field([], OMITTED, [{"taskId": "task"}], ABSENT),
        "pullRequestCount": Field(1, REQUIRED, 2),  # required with a list
        "pullRequests": Field([LINK], REQUIRED, [dict(LINK, watching=True)]),
        "openPullRequestCount": Field(0, OMITTED, 2, ABSENT),
    },
    "PullRequest": {
        "host": Field(LINK["host"], REQUIRED, None),
        "repository": Field(LINK["repository"], REQUIRED, None),
        "number": Field(LINK["number"], REQUIRED, 0),
        "watching": Field(False, REQUIRED, True),
    },
    "PoolState": {
        "lab": Field("google", REQUIRED, "unknown"),
        "state": Field("ok", REQUIRED, "unknown"),
        "driver": Field("antigravity", PACED), "knownAccounts": Field(1, PACED),
        "viableAccounts": Field(1, PACED, 0),
        "degraded": Field(False, PACED, True),
        "stale": Field(False, PACED, True),
        "hold": Field(None, PACED, NOW, CLEAR_NULL),
        "quotaPressure": Field(1, PACED, 0), "remaining": Field(60, PACED, 5),
        "weeklyResetAt": Field(None, OUTLOOK),
        "burnRatePerHour": Field(None, OUTLOOK),
        "projectedExhaustionAt": Field(None, OUTLOOK),
        "runsOutBeforeReset": Field(None, OUTLOOK),
        "pressureEstimated": Field(False, OUTLOOK, True, NULLABLE),
        "sessionRemaining": Field(10, PACED, 20, CLEAR_NULL),
        "fable": Field(None, PACED),
        "historicalBlock": Field(False, "pacePools writes only when true", True, ABSENT),
    },
    "ProtectedRef": {
        "environmentId": Field("env-1", CALLER + " (wildcard otherwise)", "env-2", OTHER_ID),
        "threadId": Field("other", REQUIRED, "chat", OTHER_ID),
    },
    "CandidateStateEnvelope": {"history": Field({}, REQUIRED, RECENT)},
    "HistoryKey": {"environment::thread": Field("env-1::chat", REQUIRED, "env-1::target", OTHER_ID)},
    "ThreadSwitchHistory": {
        "lastSwitchedAt": Field("2026-01-01T01:00:00Z", REQUIRED, NOW),
        "lastFromLab": Field("claude", "optional metadata"),
        "lastToLab": Field("google", "optional metadata"),
        "switchCount": Field(1, "optional counter"), "seenLabs": Field([], "optional handoff hint"),
    },
}


def clear(kind):
    return {name: deepcopy(fact.clear) for name, fact in FIELDS[kind].items()}


POOL_DEFAULTS = dict(degraded=False, stale=False, hold=None, sessionRemaining=None)


def quota(hot=None):
    return {"now": NOW, "pools": {
        lab: {**POOL_DEFAULTS, "lab": lab, "state": "ok", "viableAccounts": 1,
              "quotaPressure": 1, "remaining": 60,
              "sessionRemaining": 10 if hot == lab else 80}
        for lab in LABS
    }}


class CliTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.binary = Path(temp.name) / "axstack"
        subprocess.run(["blood", "build", "--release", "-o", cls.binary],
                       cwd=ROOT, check=True)
        cls.node = Path(shutil.which("node") or "").resolve()
        if not cls.node.is_file():
            raise FileNotFoundError("node must be on PATH")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.tmp = Path(temp.name)
        self.env = {"HOME": temp.name, "PATH": os.defpath}
        self.quota = self.write("quota.json", quota())
        self.threads = self.write("threads.json", [])
        self.state = self.tmp / "state.json"
        self.record = ["candidates", "record", "--state", self.state,
                       "--environment", "env-1", "--thread", "chat",
                       "--from", "google", "--to", "claude"]

    def write(self, name, data):
        path = self.tmp / name
        path.write_text(data if isinstance(data, str) else json.dumps(data))
        return path

    def cli(self, *args, code=0, error=None, shell=False, timeout=10, hide_path=None):
        command = [self.binary, *args]
        if shell:
            command = ["/bin/sh", "-c", 'exec "$@"', "gate", *command]
        result = subprocess.run(command, cwd=self.tmp, env=self.env,
                                capture_output=True, text=True, timeout=timeout)
        self.assertEqual(result.returncode, code, (args, result.stderr, result.stdout))
        if error:
            self.assertIn(error, result.stderr)
            self.assertNotIn("blood failure:", result.stderr)
            if hide_path:
                self.assertNotIn(str(hide_path), result.stderr)
        return result.stdout

    def test_mypriors_model_cards_contract_and_dispatch_ids(self) -> None:
        import build_model_cards

        cards_path = CARDS
        self.assertTrue(cards_path.exists())
        cards = json.loads(cards_path.read_text(encoding="utf-8"))
        self.assertEqual(set(cards["models"].keys()), set(build_model_cards.TARGET_MODELS.keys()))

        expected_dispatch = {
            "claude-opus-5.6": "claude-opus-5-6",
            "claude-fable-5.2": "claude-fable-5-2",
            "claude-sonnet-5.6": "claude-sonnet-5-6",
            "claude-haiku-5.5": "claude-haiku-5-5",
            "gemini-4-helium": "gemini-helium",
            "gemini-4-neon": "gemini-4-neon",
            "gpt-6.3-astra": "gpt-6.3-astra",
            "gpt-6.2-sol": "gpt-6.2-sol",
            "gpt-6.1-terra": "gpt-6.1-terra",
            "gpt-6-luna": "gpt-6-luna",
        }
        for cid, dispatch_id in expected_dispatch.items():
            entry = cards["models"][cid]
            self.assertEqual(entry["dispatch_model_id"], dispatch_id)
            eff_map = {v["effort"]: v for v in entry["variants"]}
            for eff in ("medium", "high"):
                self.assertIn(eff, eff_map, f"{cid} missing {eff} variant")
                self.assertIsNotNone(eff_map[eff]["aa_index_v5_1_1"], f"{cid}@{eff} missing AA index")
                self.assertIsNotNone(eff_map[eff]["aa_cost_per_task_usd"], f"{cid}@{eff} missing uniform task cost")

    def test_axstack_candidates_and_record_end_to_end(self) -> None:
        """Verify `axstack candidates` handles raw T3 rows, load spreading, opt-in, and post-apply recording."""
        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            axstack_bin = self.binary

            quota_f = tmp_p / "quota.json"
            quota_f.write_text(json.dumps({
                "action": "status",
                "now": "2026-12-31T05:00:00Z",
                "source": "fixture",
                "pools": {
                    "claude": {**POOL_DEFAULTS, "lab": "claude", "viableAccounts": 2, "quotaPressure": 1.3, "remaining": 45.0, "sessionRemaining": 80.0, "state": "ok"},
                    "openai": {**POOL_DEFAULTS, "lab": "openai", "viableAccounts": 2, "quotaPressure": 1.25, "remaining": 60.0, "sessionRemaining": 85.0, "state": "ok"},
                    "google": {**POOL_DEFAULTS, "lab": "google", "viableAccounts": 1, "quotaPressure": 1.15, "remaining": 50.0, "sessionRemaining": 18.0, "state": "ok"},
                },
            }), encoding="utf-8")

            # Raw T3 rows intentionally omit falsy/empty fields (settled, archived, pinned, pendingBackgroundTasks)
            threads_f = tmp_p / "threads.json"
            threads_f.write_text(json.dumps([
                {**SAFE, "threadId": "t-a", "environmentId": "env-1", "title": "Ordinary chat A", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-31T03:00:00Z"},
                {**SAFE, "threadId": "t-b", "environmentId": "env-1", "title": "Ordinary chat B", "status": "completed", "model": "gemini-4-neon", "updatedAt": "2026-12-31T02:00:00Z"},
                {**SAFE, "threadId": "t-q", "environmentId": "env-1", "title": "Queued chat", "status": "idle", "model": "gemini-4-neon", "queuedRunCount": 1, "updatedAt": "2026-12-31T02:00:00Z"},
                {**SAFE, "threadId": "t-prot", "environmentId": "env-1", "title": "Explicit protected", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-31T02:00:00Z"},
            ]), encoding="utf-8")

            prot_f = tmp_p / "protected.json"
            prot_f.write_text(json.dumps([{"environmentId": "env-1", "threadId": "t-prot"}]), encoding="utf-8")
            state_f = tmp_p / "state.json"
            state_f.write_text('{"history":{}}')

            # 1. --pressure-only gate returns should_wake=true
            gate = subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f)], capture_output=True, text=True, check=True)
            gd = json.loads(gate.stdout)
            self.assertTrue(gd["should_wake"])
            self.assertEqual([h["lab"] for h in gd["hot"]], ["google"])

            # 2. Without --include-ordinary-chats, ordinary chats are skipped fail-closed
            deny = subprocess.run([str(axstack_bin), "candidates", "--threads", str(threads_f), "--protected", str(prot_f), "--quota-json", str(quota_f)], capture_output=True, text=True, check=True)
            self.assertEqual(len(json.loads(deny.stdout)["moves"]), 0)

            # 3. With --include-ordinary-chats, spreads 2 moves across claude & openai, skips queued + protected
            plan = subprocess.run([str(axstack_bin), "candidates", "--threads", str(threads_f), "--protected", str(prot_f), "--state", str(state_f), "--quota-json", str(quota_f), "--include-ordinary-chats"], capture_output=True, text=True, check=True)
            pd = json.loads(plan.stdout)
            self.assertEqual(len(pd["moves"]), 2)
            self.assertEqual({m["to_lab"] for m in pd["moves"]}, {"claude", "openai"})
            self.assertEqual(state_f.read_text(), '{"history":{}}')

            # 4. `candidates record` writes state and puts t-a into cooldown on next run
            rec = subprocess.run([str(axstack_bin), "candidates", "record", "--state", str(state_f), "--environment", "env-1", "--thread", "t-a", "--from", "google", "--to", "claude", "--now", "2026-12-31T04:30:00Z"], capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(rec.stdout)["status"], "recorded")
            plan2 = subprocess.run([str(axstack_bin), "candidates", "--threads", str(threads_f), "--protected", str(prot_f), "--state", str(state_f), "--quota-json", str(quota_f), "--include-ordinary-chats"], capture_output=True, text=True, check=True)
            pd2 = json.loads(plan2.stdout)
            self.assertEqual([m["threadId"] for m in pd2["moves"]], ["t-b"])
            skip_map = {s["threadId"]: s["reason"] for s in pd2["skipped"]}
            self.assertEqual(skip_map["t-a"], "cooldown")
            self.assertEqual(skip_map["t-q"], "busy-queued-or-watched")
            self.assertEqual(skip_map["t-prot"], "protected")

    def test_candidates_safety_and_parallel_records(self) -> None:
        """Check candidate eligibility, timestamps and time zones, stale or unknown pools, CLI validation, and parallel record writes."""
        import concurrent.futures

        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            axstack_bin = self.binary

            quota_f = tmp_p / "quota.json"
            quota_f.write_text(json.dumps({
                "action": "status",
                "now": "2026-12-31T05:00:00Z",
                "source": "fixture",
                "pools": {
                    "claude": {**POOL_DEFAULTS, "lab": "claude", "viableAccounts": 2, "quotaPressure": 1.3, "remaining": 45.0, "sessionRemaining": 80.0, "state": "ok"},
                    "openai": {**POOL_DEFAULTS, "lab": "openai", "viableAccounts": 2, "quotaPressure": 1.25, "remaining": 60.0, "sessionRemaining": 85.0, "state": "ok"},
                    "google": {**POOL_DEFAULTS, "lab": "google", "viableAccounts": 1, "quotaPressure": 1.15, "remaining": 50.0, "sessionRemaining": 18.0, "state": "ok"},
                },
            }), encoding="utf-8")

            # 1. Synthetic T3 rows: settledAt, archivedAt, snoozedUntil, omitted environmentId + --default-environment, [VCT]/[CMD]/[DVR]/[SQ] titles, +05:30 offset
            rows_f = tmp_p / "rows.json"
            rows_f.write_text(json.dumps({
                "threads": [
                    {**SAFE, "threadId": "t-set", "title": "Settled", "status": "completed", "model": "gemini-4-neon", "settledAt": "2026-12-30T23:48:45.057Z", "updatedAt": "2026-12-30T23:48:45.057Z"},
                    {**SAFE, "threadId": "t-arc", "title": "Archived", "status": "idle", "model": "gemini-4-neon", "archivedAt": "2026-12-30T22:00:00Z", "updatedAt": "2026-12-30T22:00:00Z"},
                    {**SAFE, "threadId": "t-snz", "title": "Snoozed", "status": "idle", "model": "gemini-4-neon", "snoozedUntil": "2026-12-31T12:00:00Z", "updatedAt": "2026-12-30T22:00:00Z"},
                    {**SAFE, "threadId": "t-vct", "title": "[VCT] Rollout", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-30T22:00:00Z"},
                    {**SAFE, "threadId": "t-cmd", "title": "[CMD] Mission", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-30T22:00:00Z"},
                    {**SAFE, "threadId": "t-tz", "title": "Only 15m old in UTC", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-31T10:15:00+05:30"},
                ]
            }), encoding="utf-8")
            p_real = subprocess.run(
                [str(axstack_bin), "candidates", "--threads", str(rows_f), "--default-environment", "env-1", "--quota-json", str(quota_f), "--include-ordinary-chats"],
                capture_output=True, text=True, check=True,
            )
            rd = json.loads(p_real.stdout)
            self.assertEqual(len(rd["moves"]), 0, f"expected 0 moves on inactive/protected/warm-TZ rows, got {rd['moves']}")
            smap = {s["threadId"]: s["reason"] for s in rd["skipped"]}
            self.assertEqual(smap["t-set"], "inactive")
            self.assertEqual(smap["t-arc"], "inactive")
            self.assertEqual(smap["t-snz"], "inactive")
            self.assertEqual(smap["t-vct"], "protected")
            self.assertEqual(smap["t-cmd"], "protected")
            self.assertEqual(smap["t-tz"], "warm-cache-dwell")

            # 2. Raw t3_thread_read {"thread": {...}} envelope works; unrelated {} object fails exit 1
            read_f = tmp_p / "read_one.json"
            read_f.write_text(json.dumps({"thread": {**SAFE, "threadId": "t-one", "environmentId": "env-1", "title": "One idle chat", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-31T02:00:00Z"}}), encoding="utf-8")
            p_one = subprocess.run([str(axstack_bin), "candidates", "--threads", str(read_f), "--quota-json", str(quota_f), "--include-ordinary-chats"], capture_output=True, text=True, check=True)
            self.assertEqual([m["threadId"] for m in json.loads(p_one.stdout)["moves"]], ["t-one"])
            bad_obj_f = tmp_p / "bad_obj.json"
            bad_obj_f.write_text("{}", encoding="utf-8")
            p_bad_obj = subprocess.run([str(axstack_bin), "candidates", "--threads", str(bad_obj_f), "--quota-json", str(quota_f)], capture_output=True, text=True, check=False)
            self.assertEqual(p_bad_obj.returncode, 1)

            # 3. Unknown / historicalBlock pool is NEVER emergency
            q_unk = tmp_p / "q_unk.json"
            q_unk.write_text(json.dumps({
                "action": "status", "now": "2026-12-31T05:00:00Z", "source": "fixture",
                "pools": {
                    "claude": {**POOL_DEFAULTS, "lab": "claude", "viableAccounts": 2, "quotaPressure": 1.3, "remaining": 50.0, "sessionRemaining": 80.0, "state": "ok"},
                    "openai": {**POOL_DEFAULTS, "lab": "openai", "viableAccounts": 0, "quotaPressure": None, "remaining": 0.0, "historicalBlock": True, "state": "exhausted"},
                    "google": {**POOL_DEFAULTS, "lab": "google", "viableAccounts": 0, "quotaPressure": None, "remaining": None, "state": "unknown"},
                },
            }), encoding="utf-8")
            p_unk = subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(q_unk)], capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(p_unk.stdout)["hot"], [])

            # 4. Bad clock exits 1 on both candidates and candidates record
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f), "--now", "garbage"], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "record", "--state", str(tmp_p / "st_bad.json"), "--environment", "env-1", "--thread", "t-1", "--from", "google", "--to", "claude", "--now", "garbage"], capture_output=True, text=True, check=False).returncode, 1)

            # 5. 40 parallel `candidates record` calls preserve all 40 updates under kernel flock!
            flock_state = tmp_p / "flock_state.json"
            def _rec(idx: int) -> int:
                r = subprocess.run(
                    [str(axstack_bin), "candidates", "record", "--state", str(flock_state), "--environment", "env-1", "--thread", f"t-{idx}", "--from", "google", "--to", "claude", "--now", "2026-12-31T04:50:00Z"],
                    capture_output=True, text=True, check=False,
                )
                return r.returncode
            with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
                codes = list(pool.map(_rec, range(40)))
            self.assertTrue(all(c == 0 for c in codes), f"some parallel record calls failed: {codes}")
            saved = json.loads(flock_state.read_text(encoding="utf-8"))
            self.assertEqual(len(saved["history"]), 40, f"lost updates under parallel flock: {len(saved['history'])}/40")

            # 6. CLI flag validations: --threshold works, oversized int exits 1 (not 101), --cooldown-mins 0 exits 1, bogus lab exits 1, half-pair & bogus --strength exit 1
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f), "--threshold", "0.50"], capture_output=True, text=True, check=False).returncode, 0)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f), "--max-moves", "99999999999999999999"], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f), "--cooldown-mins", "0"], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "record", "--state", str(flock_state), "--environment", "env-1", "--thread", "t-x", "--from", "nonsense", "--to", "claude", "--now", "2026-12-31T04:50:00Z"], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "route", "--cards", str(CARDS), "--quota-json", str(quota_f), "--prompt", "only prompt"], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "route", "--cards", str(CARDS), "--quota-json", str(quota_f), "--strength", "bogus_domain"], capture_output=True, text=True, check=False).returncode, 1)

            # 7. [JOB]/[WRK]/[RES]/[SUB] protected, unrelated --state refused, monotonic record timestamp, non-ASCII/Feb-31 dates rejected, empty flags rejected
            job_rows_f = tmp_p / "job_rows.json"
            job_rows_f.write_text(json.dumps([
                {**SAFE, "threadId": "t-job", "environmentId": "env-1", "title": "[JOB] Example job · 30 minutes", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-31T04:50:00Z"},
                {**SAFE, "threadId": "t-utf8", "environmentId": "env-1", "title": "Bad UTF8 date", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-12-31T04:15:0éZ"},
                {**SAFE, "threadId": "t-feb31", "environmentId": "env-1", "title": "Feb 31 date", "status": "idle", "model": "gemini-4-neon", "updatedAt": "2026-02-31T02:00:00Z"},
            ]), encoding="utf-8")
            p_job = subprocess.run([str(axstack_bin), "candidates", "--threads", str(job_rows_f), "--quota-json", str(quota_f), "--include-ordinary-chats"], capture_output=True, text=True, check=True)
            jmap = {s["threadId"]: s["reason"] for s in json.loads(p_job.stdout)["skipped"]}
            self.assertEqual(jmap["t-job"], "protected")
            self.assertEqual(jmap["t-utf8"], "unknown-idle-age")
            self.assertEqual(jmap["t-feb31"], "unknown-idle-age")

            other_json = tmp_p / "important.json"
            other_json.write_text('{"important": "do not overwrite"}', encoding="utf-8")
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "record", "--state", str(other_json), "--environment", "env-1", "--thread", "t-1", "--from", "google", "--to", "claude", "--now", "2026-12-31T04:50:00Z"], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(json.loads(other_json.read_text(encoding="utf-8")), {"important": "do not overwrite"})

            # Monotonic timestamp + consistent labs + identical labs rejected
            mono_state = tmp_p / "mono.json"
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "record", "--state", str(mono_state), "--environment", "env-1", "--thread", "t-m", "--from", "google", "--to", "claude", "--now", "2026-12-31T04:50:00Z"], capture_output=True, text=True, check=False).returncode, 0)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "record", "--state", str(mono_state), "--environment", "env-1", "--thread", "t-m", "--from", "openai", "--to", "google", "--now", "2026-12-31T01:00:00Z"], capture_output=True, text=True, check=False).returncode, 0)
            mono_entry = json.loads(mono_state.read_text(encoding="utf-8"))["history"]["env-1::t-m"]
            self.assertEqual(mono_entry["lastSwitchedAt"], "2026-12-31T04:50:00Z")
            self.assertEqual(mono_entry["lastFromLab"], "google")
            self.assertEqual(mono_entry["lastToLab"], "claude")
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "record", "--state", str(mono_state), "--environment", "env-1", "--thread", "t-m", "--from", "google", "--to", "google", "--now", "2026-12-31T04:50:00Z"], capture_output=True, text=True, check=False).returncode, 1)

            # Empty and whitespace-only flag values rejected with exit 1 across all safety-critical flags
            for bad_val in ("", "   "):
                self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--threads", str(read_f), "--protected", bad_val, "--quota-json", str(quota_f)], capture_output=True, text=True, check=False).returncode, 1)
                self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--threads", str(read_f), "--state", bad_val, "--quota-json", str(quota_f)], capture_output=True, text=True, check=False).returncode, 1)
                self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", bad_val], capture_output=True, text=True, check=False).returncode, 1)
                self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--threads", str(read_f), "--default-environment", bad_val, "--quota-json", str(quota_f)], capture_output=True, text=True, check=False).returncode, 1)
                self.assertEqual(subprocess.run([str(axstack_bin), "route", "--cards", str(CARDS), "--quota-json", bad_val], capture_output=True, text=True, check=False).returncode, 1)
                self.assertEqual(subprocess.run([str(axstack_bin), "status", "--quota-json", bad_val], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "route", "--cards", str(CARDS), "--quota-json", str(quota_f), "--prompt", ""], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "route", "--cards", str(CARDS), "--quota-json", str(quota_f), "--router-json", ""], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f), "--now", ""], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f), "--now", "2026-12-31T04:15:0éZ"], capture_output=True, text=True, check=False).returncode, 1)
            self.assertEqual(subprocess.run([str(axstack_bin), "candidates", "--pressure-only", "--quota-json", str(quota_f), "--now", "2026-02-31T04:15:00Z"], capture_output=True, text=True, check=False).returncode, 1)

    def test_picker_parity(self):
        fixture = json.loads(subprocess.check_output(
            [self.node, ROOT / "tests/picker.mjs"], env=self.env))
        holds = self.load_fixture("", offerable=["host-worker-gpu"])
        cases = fixture["cases"]
        self.assertTrue(fixture["partial"]["google"]["degraded"])
        for pools in (cases[0]["quota"]["pools"], fixture["partial"]):
            for pool in pools.values():
                for field, fact in FIELDS["PoolState"].items():
                    if fact.rule == PACED:
                        self.assertIn(field, pool)
        for pair in fixture["pairs"]:
            with self.subTest(pair=pair):
                row = dict(CHAT | SAFE, model=pair["model"])
                if pair["driver"] is None:
                    del row["providerInstanceId"]
                else:
                    row["providerInstanceId"] = pair["driver"]
                plan = self.plan([row], data=quota(pair["lab"]))
                if pair["expected"]:
                    self.assertEqual(plan["moves"][0]["from_lab"], pair["expected"])
                else:
                    self.assertEqual(plan["moves"], [])
                    self.assertEqual(plan["skipped"][0]["reason"], "unknown-current-lab")
        # Neutral cards isolate role order from task-specific score differences.
        cards = json.loads(CARDS.read_text())
        for card in cards["models"].values():
            card["domain_strengths_0_100"]["frontend_ui_design"] = 50
            for v in card["variants"]:
                v.update(aa_index_v5_1_1=50, aa_cost_per_task_usd=1)
        neutral = self.write("neutral", cards)
        for case in cases:
            with self.subTest(case=case["name"]):
                tier = case["tier"]
                pred = self.write("prediction.json", {
                    "owner": {"label": "site", "prob": 1},
                    "workload_flags": {},
                    "task_strength": {"primary": "frontend_ui_design",
                                      "probs": {"frontend_ui_design": 1}},
                    "difficulty_tier": {"label": tier, "effective": tier},
                    "host_placement": {"status": "advisory_ready",
                                       "eligible_hosts": ["host-worker-gpu"]},
                })
                allowed = case["allowed"]
                q = self.write("paced.json", case["quota"])
                args = ["route", "--router-json", pred, "--cards", neutral, "--quota-json", q,
                        "--node", self.node, "--load-script", holds, *case["args"]]
                if case["invalid"] or case.get("panelOnly"):
                    self.cli(*args, code=1, error="--")
                    continue
                chosen = json.loads(self.cli(*args, code=0 if allowed else 2))
                self.assertEqual(chosen["status"], "ok" if allowed else "hold")
                expected = [(m["model"], m["provider"], m["options"]) for m in allowed]
                ranked = [(m["model_id"], m["driver"], {m["effort_option"]: m["effort"]})
                          for m in chosen["ranked_candidates"]]
                self.assertEqual(ranked, expected)
                labs = {"codex": "openai", "claudeAgent": "claude", "antigravity": "google"}
                self.assertEqual([m["lab"] for m in chosen["ranked_candidates"]],
                                 [labs[m["provider"]] for m in allowed])
                self.assertEqual(chosen["selected_lab"], labs[expected[0][1]] if allowed else None)
                if allowed:
                    options = {chosen["selected_effort_option"]: chosen["selected_effort"]}
                    self.assertEqual((chosen["selected_model"], chosen["selected_driver"], options), expected[0])
                else:
                    self.assertIsNone(chosen["selected_model"])
                if case["name"] == "verifier-unknown":
                    self.check_unknown_verifier(case["quota"], chosen)

        for dest, source in zip(LABS, LABS[1:] + LABS[:1]):
            with self.subTest(destination=dest):
                def owner(lab):
                    name = f"owner-{lab}-false--standard"
                    return next(c for c in cases if c["name"] == name)["allowed"][0]
                data = quota(source)
                data["pools"] = {k: data["pools"][k] for k in (source, dest)}
                threads = self.write("idle.json", [{
                    **SAFE, "threadId": "chat", "environmentId": "env-1", "status": "idle",
                    "providerInstanceId": owner(source)["instanceId"],
                    "model": owner(source)["model"], "updatedAt": "2026-01-01T01:00:00Z",
                }])
                result = json.loads(self.cli("candidates", "--include-ordinary-chats",
                                             "--threads", threads, "--quota-json", self.write("q", data)))
                move, = result["moves"]
                self.assertEqual(move["to_lab"], dest)
                self.assertEqual(move["modelSelection"], owner(dest))

    def check_unknown_verifier(self, report, chosen):
        self.assertEqual(chosen["ranked_candidates"], [])
        pool = report["pools"]["claude"]
        self.assertEqual(pool["state"], "unknown")
        for field in ("state", "knownAccounts", "viableAccounts", "degraded", "stale", "hold",
                      "quotaPressure", "remaining", "sessionRemaining"):
            with self.subTest(missing=field):
                damaged = deepcopy(report)
                del damaged["pools"]["claude"][field]
                self.cli("route", "--role", "verifier", "--cards", CARDS,
                         "--quota-json", self.write("bad", damaged), code=2)
        for change in (dict(stale=True), dict(historicalBlock=True), dict(hold=NOW), dict(remaining=0),
                       dict(sessionRemaining=0), dict(quotaPressure=0), dict(knownAccounts=1),
                       dict(viableAccounts=1), dict(state="reserve"), dict(state="bad")):
            with self.subTest(change=change):
                damaged = deepcopy(report)
                damaged["pools"]["claude"].update(change)
                self.cli("route", "--role", "verifier", "--cards", CARDS,
                         "--quota-json", self.write("bad", damaged), code=2)

    def test_task_fit_inside_pacing_band(self):
        cards = json.loads(CARDS.read_text())
        data = quota()
        del data["pools"]["openai"]
        data["pools"]["claude"].update(quotaPressure=2.2848, remaining=68)
        data["pools"]["google"].update(quotaPressure=2.352, remaining=70)
        for card in cards["models"].values():
            card["domain_strengths_0_100"]["coding_bugfix"] = 30
            for variant in card["variants"]:
                variant.update(aa_index_v5_1_1=50, aa_cost_per_task_usd=1)
        for strength, expected in [(30, ["claude", "google"]), (31, ["google", "claude"])]:
            with self.subTest(strength=strength):
                cards["models"]["gemini-4-neon"]["domain_strengths_0_100"]["coding_bugfix"] = strength
                result = json.loads(self.cli("route", "--cards", self.write("cards", cards),
                                             "--quota-json", self.write("quota", data),
                                             "--strength", "coding_bugfix", "--tier", "standard"))
                ranked = result["ranked_candidates"]
                self.assertEqual([row["lab"] for row in ranked], expected)
                self.assertEqual(result["selected_lab"], expected[0])
                self.assertEqual(result["selected_score"], ranked[0]["score"])
                # Reported scores retain their pressure bonus regardless of order.
                self.assertAlmostEqual(ranked[0]["score"], 62.0784 if strength == 30 else 63.616)

    def test_cost_decides_ranking(self):
        for first in ("gpt-6.3-astra", "claude-opus-5.6"):
            models = [first, "gemini-4-neon"]
            cards = json.loads(CARDS.read_text())
            cards["models"] = {name: cards["models"][name] for name in models}
            ids = [card["dispatch_model_id"] for card in cards["models"].values()]
            for costs in [(1, 2), (2, 1)]:
                with self.subTest(first=first, costs=costs):
                    for card, cost in zip(cards["models"].values(), costs):
                        card["domain_strengths_0_100"]["coding_bugfix"] = 50
                        for variant in card["variants"]:
                            variant.update(aa_index_v5_1_1=50, aa_cost_per_task_usd=cost)
                    result = json.loads(self.cli("route", "--cards", self.write("cards", cards),
                                                 "--quota-json", self.quota, "--role", "driver",
                                                 "--strength", "coding_bugfix", "--tier", "standard"))
                    expected = ids if first == "gpt-6.3-astra" or costs[0] == 1 else ids[::-1]
                    self.assertEqual(result["selected_model"], expected[0])
                    self.assertEqual([c["model_id"] for c in result["ranked_candidates"]], expected)

    def test_role_card_identity(self):
        for damage, flags in [
            (dict(lab="google", driver="antigravity", effort_option="thought_level"),
             ["--role", "reviewer", "--author-lab", "openai"]),
            (dict(lab="google"), ["--lab", "google"]),
            (dict(driver="antigravity"), ["--role", "verifier", "--mode", "video"]),
            (dict(effort_option="effort"), ["--role", "author", "--purpose", "complex"]),
        ]:
            with self.subTest(damage=damage):
                cards = json.loads(CARDS.read_text())
                astra = "gpt-6.3-astra"
                cards["models"] = {astra: cards["models"][astra] | damage}
                result = json.loads(self.cli("route", "--cards", self.write("cards", cards),
                                             "--quota-json", self.quota, *flags, code=2))
                self.assertEqual(result["ranked_candidates"], [])
                self.assertIsNone(result["selected_model"])

    def test_role_preference_before_score(self):
        cards = json.loads(CARDS.read_text())
        for card in cards["models"].values():
            card["domain_strengths_0_100"]["coding_bugfix"] = 100 if card["lab"] == "claude" else 0
        args = ["route", "--cards", self.write("cards", cards), "--quota-json", self.quota]
        for flags, lab in [([], "openai"), (["--purpose", "performance"], "google"),
                           (["--purpose", "investigation"], "google"), (["--role", "sweeper"], "google"),
                           (["--role", "reviewer", "--exclude-lab", "openai"], "google")]:
            with self.subTest(flags=flags):
                result = json.loads(self.cli(*args, *flags))
                self.assertEqual(result["selected_lab"], lab)
                self.assertGreater(result["ranked_candidates"][1]["score"], result["selected_score"])

    def test_route_cards_and_direct_input(self):
        args = ["route", "--node", self.node, *self.route_quota()]
        self.cli(*args, code=1, error="build_model_cards.py --fetch")
        result = json.loads(self.cli(*args, "--cards", CARDS, "--strength", "coding_bugfix",
                                     "--tier", "standard", "--role", "driver"))
        self.assertEqual(result["status"], "ok")
        for key in ("source", "snapshot_date"):
            cards = json.loads(CARDS.read_text())
            self.assertEqual(result[key], cards[key])
            for bad in (None, "", "   "):
                with self.subTest(field=key, bad=bad):
                    if bad is None:
                        del cards[key]
                    else:
                        cards[key] = bad
                    self.cli(*args, "--cards", self.write("bad.json", cards), code=1, error=key)
        self.cli(*args, "--cards", CARDS, "--role", "scout", "--mode", "video", code=1, error="--mode")

    def test_route_requires_every_strength_like_launch_helper(self):
        helper = ROOT.parent / "runtime/allocation/task-strength.mjs"
        script = self.write("read-scores.mjs", f"""
import {{readScores}} from {json.dumps(helper.as_uri())};
try {{
  const {{scores}} = readScores(process.argv[2], "coding_bugfix",
                                Date.parse({json.dumps(NOW)}));
  console.log(scores.get("gpt-6-luna"));
}} catch (error) {{
  console.error(error.message);
  process.exitCode = 1;
}}
""")
        cards = json.loads(CARDS.read_text())
        luna = cards["models"]["gpt-6-luna"]["domain_strengths_0_100"]
        luna["coding_bugfix"] = 0
        path = self.tmp / "private-cards.json"

        def launch_helper():
            return subprocess.run(
                [self.node, script, path], env=self.env,
                capture_output=True, text=True, timeout=10)

        def route(**kwargs):
            return self.cli(
                "route", "--cards", path, "--node", self.node, *self.route_quota(),
                "--strength", "coding_bugfix", **kwargs)

        for strength in tuple(luna):
            with self.subTest(strength=strength):
                value = luna.pop(strength)
                self.write(path.name, cards)
                result = launch_helper()
                self.assertEqual(result.returncode, 1)
                self.assertIn(
                    "missing or invalid strength", result.stderr)
                self.assertEqual(result.stdout, "")
                luna[strength] = value
                self.assertEqual(
                    route(code=1, error="--cards", hide_path=path), "")
        self.write(path.name, cards)
        result = launch_helper()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), 0)
        self.assertEqual(json.loads(route())["status"], "ok")

    def prediction(self, hosts):
        return self.write("prediction", {
            "owner": {"label": "unknown", "prob": 1},
            "workload_flags": {},
            "task_strength": {"primary": "coding_bugfix",
                              "probs": {"coding_bugfix": 1}},
            "difficulty_tier": {"label": "standard",
                                "effective": "standard"},
            "host_placement": {"status": "advisory_ready",
                               "eligible_hosts": hosts},
        })

    def sync_holds(self, hosts, holds=None):
        helper = (ROOT.parent / "tests/fleet-holds.test.mjs").as_uri()
        script = f"""
import {{hold, syncHolds}} from {json.dumps(helper)};
const entries = JSON.parse(process.argv[1]);
syncHolds(process.env.HOME, entries.map(([host, kind]) => hold(host, kind)));
"""
        subprocess.run(
            [self.node, "--input-type=module", "-e", script,
             json.dumps(list((holds or {}).items()))],
            env=self.env, cwd=self.tmp, check=True, timeout=30)
        self.write(".config/axstack/fleet.json", {
            "hosts": [{"hostname": host, "role": "worker"} for host in hosts],
            "hostPriority": hosts,
        }).chmod(0o600)

    def record_ssh(self):
        path = self.tmp / "bin"
        path.mkdir()
        self.env["PATH"] = f"{path}{os.pathsep}{os.defpath}"
        self.write("bin/ssh", r"""#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
printf '%s\n' "$2" >> "$HOME/ssh.log"
printf '%s\n' '0.5 0.5 0.5 1/100 1' 'MemTotal: 16777216 kB' \
    'MemAvailable: 12582912 kB' 4
""").chmod(0o700)

    def holds_payload(self, offerable, hosts=()):
        return dict(schemaVersion=1, state="valid", record="a" * 64,
                    syncedAt=NOW, hosts=list(hosts), offerable=offerable)

    def load_fixture(self, body, offerable=()):
        reply = json.dumps(self.holds_payload(list(offerable)))
        return self.write("load.mjs", f"""
if (process.argv.includes('--holds')) {{
  console.log(JSON.stringify({reply}));
  process.exitCode = 0;
}} else {{
{body}
}}
""")

    def route_quota(self):
        folder = self.tmp / "allocation"
        folder.mkdir(exist_ok=True)
        script = self.write(folder / "quota.mjs", f"console.log({json.dumps(self.quota.read_text())})")
        return ["--quota-script", script]

    def route(self, hosts, script, *flags, code=0):
        args = ["route", "--cards", CARDS, *self.route_quota(),
                "--node", self.node, "--load-script", script]
        if hosts is not None:
            args.extend(["--router-json", self.prediction(hosts)])
        return json.loads(self.cli(*args, *flags, code=code))

    def healthy_load(self, *hosts):
        return dict(hosts=[
            dict(host=host, priority=priority, eligible=True, reachable=True,
                 headroom=True, pressure=0.1)
            for priority, host in enumerate(hosts)
        ])

    def test_device_offers_use_current_holds_in_all_load_modes(self):
        self.record_ssh()
        self.sync_holds(["worker-held", "worker-light", "worker-open"],
                        {"worker-held": "full", "worker-light": "light"})
        self.write(".config/axstack/fleet-routing.json", {
            "pool": ["worker-held", "worker-light", "worker-open"],
        })
        script = ROOT.parent / "runtime/fleet/load.mjs"
        saved = self.write("stale.json", self.healthy_load(
            "worker-held", "worker-light", "worker-open"))
        aliases = self.write("aliases.json", {"aliases": {
            "worker-held": "main", "worker-light": "light",
            "unknown-nick": "unknown", "worker-open": "spare",
        }})
        hosts = ["main", "light", "unknown", "missing", "spare"]
        for flags in [(), ("--load-json", saved), ("--live-load",)]:
            with self.subTest(flags=flags):
                result = self.route(hosts, script, "--aliases", aliases, *flags)
                device = result["device"]
                self.assertEqual(device["selected_host"], "worker-open")
                self.assertEqual(device["selected_host_alias"], "spare")
                self.assertEqual(device["eligible_hosts"], ["worker-open"])
                self.assertEqual(device["held_hosts"], [
                    dict(host="worker-held", kind="full", reason="Battery fault",
                         source="device owner (device)"),
                    dict(host="worker-light", kind="light", reason="Battery fault",
                         source="device owner (device)"),
                ])
        self.assertCountEqual(
            (self.tmp / "ssh.log").read_text().splitlines(),
            ["worker-light", "worker-open"])

    def test_all_capable_hosts_held_preserves_model_and_mode_parity(self):
        self.record_ssh()
        self.sync_holds(["worker-held"], {"worker-held": "full"})
        self.write(".config/axstack/fleet-routing.json", {
            "pool": ["worker-held"],
        })
        script = ROOT.parent / "runtime/fleet/load.mjs"
        saved = self.write("stale.json", self.healthy_load("worker-held"))
        model = self.route(None, script)["selected_model"]
        for flags in [(), ("--load-json", saved), ("--live-load",)]:
            with self.subTest(flags=flags):
                result = self.route(["worker-held"], script, *flags, code=2)
                self.assertEqual(result["status"], "hold_device")
                self.assertEqual(result["selected_model"], model)
                self.assertEqual(result["device"]["status"], "hold_no_offerable_host")
                self.assertEqual(result["device"]["eligible_hosts"], [])
        self.assertFalse((self.tmp / "ssh.log").exists())

    def test_device_holds_are_read_again_after_live_load(self):
        self.record_ssh()
        open_hosts = self.holds_payload(["worker-a", "worker-b"])
        held_hosts = self.holds_payload(["worker-b"], [
            dict(host="worker-a", kind="full", reason="Battery fault",
                 source="device owner (device)"),
        ])
        report = self.healthy_load("worker-a", "worker-b")
        for name, refreshed, status, code in [
            ("new-hold", held_hosts, "ok", 0),
            ("lost-state", dict(held_hosts, state="unknown",
                               offerable=[], record=None), "hold_device", 2),
        ]:
            with self.subTest(name=name):
                trace = self.tmp / f"{name}.log"
                script = self.write("recording.mjs", f"""
import {{appendFileSync, existsSync}} from 'node:fs';
import {{spawnSync}} from 'node:child_process';
const trace = {json.dumps(str(trace))};
const sampled = existsSync(trace);
const args = process.argv.slice(2);
appendFileSync(trace, args.join(' ') + '\\n');
if (args.includes('--holds')) {{
  console.log(JSON.stringify(sampled ? {json.dumps(refreshed)} :
                                      {json.dumps(open_hosts)}));
  process.exitCode = sampled ? {code} : 0;
}} else {{
  spawnSync('ssh', ['--', 'worker-a']);
  console.log(JSON.stringify({json.dumps(report)}));
}}
""")
                result = self.route(["worker-a", "worker-b"], script,
                                    "--live-load", code=code)
                self.assertEqual(result["status"], status)
                self.assertEqual(result["device"]["selected_host"],
                                 "worker-b" if code == 0 else None)
                self.assertEqual(trace.read_text().splitlines(),
                                 ["--holds --json", "--json", "--holds --json"])
        self.assertEqual((self.tmp / "ssh.log").read_text().splitlines(),
                         ["worker-a", "worker-a"])

    def test_older_loader_rejects_holds_before_any_probe(self):
        self.record_ssh()
        script = self.write("legacy.mjs", """
import {appendFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const args = process.argv.slice(2);
appendFileSync('legacy.log', args.join(' ') + '\\n');
if (args.includes('--holds')) {
  console.error('axnet-load: unknown option --holds');
  process.exit(1);
}
spawnSync('ssh', ['--', 'worker-held']);
console.log('{"hosts":[]}');
""")
        result = self.route(["worker-held"], script, "--live-load", code=2)
        self.assertEqual(result["status"], "hold_device")
        self.assertIsNotNone(result["selected_model"])
        self.assertIn("does not support --holds", result["device"]["reason"])
        self.assertEqual(self.route(None, script, "--live-load")["status"], "ok")
        self.assertEqual((self.tmp / "legacy.log").read_text().splitlines(),
                         ["--holds --json", "--holds --json"])
        self.assertFalse((self.tmp / "ssh.log").exists())

    def test_unknown_real_holds_and_missing_paths_preserve_model(self):
        self.record_ssh()
        self.sync_holds(["worker-held"])
        (self.tmp / ".local/state/axstack/context/last-sync.json").unlink()
        script = ROOT.parent / "runtime/fleet/load.mjs"
        missing = self.tmp / "missing.mjs"
        args = ["route", "--cards", CARDS, "--node", self.node, *self.route_quota()]
        for flags in [(), ("--live-load",)]:
            with self.subTest(flags=flags):
                result = self.route(["worker-held"], script, *flags, code=2)
                self.assertEqual(result["status"], "hold_device")
                self.assertEqual(result["device"]["reason"],
                                 "Fleet hold state unknown: context sync time is invalid.")
                self.assertIsNotNone(result["selected_model"])
        result = self.route(["worker-held"], missing, code=2)
        self.assertEqual(result["status"], "hold_device")
        self.assertIsNotNone(result["selected_model"])
        result = json.loads(self.cli(
            *args, "--router-json", self.prediction(["worker-held"]), code=2))
        self.assertEqual(result["status"], "hold_device")
        self.assertIsNotNone(result["selected_model"])
        self.cli(*args, "--live-load", "--load-script", missing, code=1, error="--load-script")
        self.assertFalse((self.tmp / "ssh.log").exists())

    def test_only_exact_holds_diagnostics_get_failure_kinds(self):
        unknown = dict(self.holds_payload([]), state="unknown",
                       record=None, syncedAt=None)
        known = "Warning: hold state unknown: hold record is missing\n"
        private = "/private/fixture\n"
        generic = "Fleet hold state unknown."
        for warning, reason in [
            (known, "Fleet hold state unknown: hold record is missing."),
            (known + private, generic), (known.rstrip(), generic),
            (private + known, generic),
        ]:
            with self.subTest(warning=warning):
                script = self.stand_in(json.dumps(unknown),
                    f"process.stderr.write({json.dumps(warning)}); process.exitCode = 2")
                result = self.route(["worker-a"], script, code=2)
                self.assertEqual(result["device"]["reason"], reason)

    def test_invalid_holds_answers_cannot_start_probes_or_offer_a_host(self):
        self.record_ssh()
        valid = self.holds_payload(["worker-a"])
        missing_offerable = dict(valid)
        del missing_offerable["offerable"]
        for payload, code in [
            ({"hosts": []}, 0), (dict(valid, schemaVersion=2), 0),
            (dict(valid, state="unknown"), 0), (valid, 2),
            (dict(valid, record=None), 0), (missing_offerable, 0),
            (dict(valid, hosts=[dict(host="worker-a", kind="full",
                                    reason="Battery fault", source="owner")]), 0),
        ]:
            with self.subTest(payload=payload, code=code):
                script = self.write("invalid-holds.mjs", f"""
import {{spawnSync}} from 'node:child_process';
if (process.argv.includes('--holds')) {{
  console.log(JSON.stringify({json.dumps(payload)}));
  process.exitCode = {code};
}} else {{
  spawnSync('ssh', ['--', 'worker-a']);
  console.log(JSON.stringify({json.dumps(self.healthy_load("worker-a"))}));
}}
""")
                result = self.route(["worker-a"], script, "--live-load", code=2)
                self.assertEqual(result["status"], "hold_device")
                self.assertIn("hold state unknown", result["device"]["reason"])
                self.assertEqual(result["device"]["eligible_hosts"], [])
        self.assertFalse((self.tmp / "ssh.log").exists())

    def ranked_load(self, pool):
        module = ROOT.parent / "runtime/fleet/ranking.mjs"
        self.sync_holds(["preferred", "spare", "offline", "outside", "busy", "disk"])
        script = self.write("rank.mjs", """
import {rankHosts} from %s;
import {readHolds} from %s;
const sample = {
  ok: true, cpus: 4, load: [1, 1, 1],
  memTotalBytes: 8 * 2**30, memAvailableBytes: 4 * 2**30,
};
const hosts = ['preferred', 'spare', 'offline', 'outside', 'busy', 'disk'];
console.log(JSON.stringify(rankHosts({
  manifest: hosts.map(hostname => ({hostname})),
  pool: %s,
  holds: readHolds(),
  hostPriority: ['preferred'], loadCaps: {spare: 1},
  maxLoad: 1, minMemGib: 1, maxIops: 1000,
  samples: {
    preferred: sample, outside: sample, spare: sample,
    disk: {...sample, load: [0, 0, 0], diskIops: 900},
    busy: {...sample, load: [8, 8, 8]},
  },
})));
""" % (json.dumps(module.as_uri()), json.dumps(module.with_name("holds.mjs").as_uri()), json.dumps(pool)))
        return json.loads(subprocess.check_output(
            [self.node, script], cwd=self.tmp, env=self.env))

    def stand_in(self, output, ending, offerable=None):
        body = f"process.stdout.write({json.dumps(output)});\n{ending}\n"
        if offerable is not None:
            return self.load_fixture(body, offerable)
        return self.write("helper.mjs",
                          "import {writeFileSync} from 'node:fs';\n" + body)

    def test_saved_quota_with_host_advice(self):
        prediction = self.prediction(["first", "second"])
        args = ["route", "--quota-json", self.quota, "--router-json", prediction]
        held = json.loads(self.cli(*args, "--cards", CARDS, code=2))
        self.assertEqual(held["status"], "hold_device")
        self.assertIsNotNone(held["selected_model"])
        config = self.write("paths.json", {"cards": str(CARDS)})
        self.assertEqual(json.loads(self.cli(*args, "--config", config, code=2)), held)

        report = self.healthy_load("worker-b", "worker-a")
        aliases = self.write("aliases.json", {"aliases": {"worker-a": "first", "worker-b": "second"}})
        script = self.stand_in(json.dumps(report), "process.exitCode = 0",
                               offerable=["worker-a", "worker-b"])
        script.write_text("""
import {appendFileSync} from 'node:fs';
appendFileSync('calls', process.argv.slice(2).join(' ') + '\\n');
""" + script.read_text())
        trace = self.tmp / "calls"
        for flags in [("--live-load",), ("--load-json", self.write("load.json", report))]:
            with self.subTest(mode=flags[0]):
                trace.write_text("")
                result = json.loads(self.cli(*args, "--cards", CARDS, "--node", self.node,
                                             "--load-script", script, "--aliases", aliases, *flags))
                self.assertEqual(result["device"]["selected_host"], "worker-b")
                self.assertEqual(result["device"]["selected_host_alias"], "second")
                self.assertEqual(result["selected_model"], held["selected_model"])
                probes = ["--json"] if flags[0] == "--live-load" else []
                self.assertEqual(trace.read_text().splitlines(),
                                 ["--holds --json", *probes, "--holds --json"])

        self.cli(*args, "--cards", CARDS, "--load-json", self.write("bad", "{"),
                 code=1, error="--load-json")
        self.cli(*args, "--cards", CARDS, "--node", self.node, "--live-load",
                 code=1, error="--load-script")

    def test_ranked_load(self):
        report = self.ranked_load(["preferred", "spare", "offline", "disk"])
        self.assertEqual([h["host"] for h in report["hosts"][:3]],
                         ["preferred", "spare", "disk"])
        self.assertGreater(report["hosts"][1]["pressure"],
                           report["hosts"][2]["pressure"])
        args = ["route", "--cards", CARDS, *self.route_quota()]
        script = self.stand_in(json.dumps(report), "process.exitCode = 0",
                               offerable=[row["host"] for row in report["hosts"]])
        for hosts, expected in [
            (["outside", "offline", "disk", "spare", "preferred"], "preferred"),
            (["outside", "offline", "disk", "spare"], "spare"),
        ]:
            pred = self.prediction(hosts)
            for flags in (["--load-json", self.write("load.json", report)],
                          ["--live-load"]):
                with self.subTest(hosts=hosts, flag=flags[0]):
                    raw = self.cli(*args, "--router-json", pred, *flags,
                                   "--node", self.node, "--load-script", script)
                    device = json.loads(raw)["device"]
                    self.assertEqual(device["selected_host"], expected)
        # Even a saved report out of order must honor explicit priority.
        report["hosts"].reverse()
        pred = self.prediction(["spare", "preferred"])
        raw = self.cli(*args, "--router-json", pred,
                       "--node", self.node, "--load-script", script,
                       "--load-json", self.write("reversed", report))
        self.assertEqual(json.loads(raw)["device"]["selected_host"], "preferred")

    def check_no_host(self, script, host, report=None):
        args = ["route", "--cards", CARDS, *self.route_quota(),
                "--node", self.node, "--load-script", script]
        for flags, code, status in [
            (["--strength", "coding_bugfix"], 0, "ok"),
            (["--router-json", self.prediction([host])], 2, "hold_device"),
        ]:
            with self.subTest(mode=flags[0]):
                live = self.cli(*args, *flags, "--live-load", code=code)
                self.assertEqual(json.loads(live)["status"], status)
                if report is not None:
                    saved = self.cli(*args, *flags, "--load-json",
                                     self.write("load.json", report), code=code)
                    self.assertEqual(json.loads(live), json.loads(saved))

    def test_real_load(self):
        self.record_ssh()
        self.sync_holds([])
        (self.tmp / ".config/axstack/fleet.json").unlink()
        script = ROOT.parent / "runtime/fleet/load.mjs"
        self.cli("route", "--cards", CARDS, *self.route_quota(),
                 "--live-load", "--node", self.node, "--load-script",
                 script, code=1, error="--load-script")
        # Match the local probe exactly, without invoking SSH.
        host = Path("/proc/sys/kernel/hostname").read_text().strip().split(".")[0]
        self.sync_holds([host])
        self.write(".config/axstack/fleet-routing.json", {"pool": []})
        self.check_no_host(script, host)
        self.assertFalse((self.tmp / "ssh.log").exists())

    def test_busy_load(self):
        report = self.ranked_load(["busy", "offline"])
        self.assertIsNone(report["recommendation"])
        self.assertFalse(report["hosts"][0]["headroom"])
        script = self.stand_in(json.dumps(report), "process.exitCode = 2",
                               offerable=["busy", "offline"])
        self.check_no_host(script, "busy", report)
        # Headroom alone never makes an unreachable host available.
        offline = next(h for h in report["hosts"] if h["host"] == "offline")
        offline["headroom"] = True
        script = self.stand_in(json.dumps(report), "process.exitCode = 2",
                               offerable=["busy", "offline"])
        self.check_no_host(script, "offline", report)

    def test_bad_load_ending(self):
        report = self.ranked_load(["busy"])
        text = json.dumps(report)
        missing = dict(report)
        del missing["recommendation"]
        conflict = deepcopy(report)
        conflict["hosts"].append(dict(report["hosts"][0], host="free", headroom=True))
        incomplete = deepcopy(report)
        del incomplete["hosts"][0]["headroom"]
        for name, output in [
            ("empty", ""), ("partial", text[:-1]), ("invalid", "not json"),
            ("no hosts", '{"recommendation":null,"noHeadroom":"busy"}'),
            ("bad hosts", json.dumps(dict(report, hosts=[{}]))),
            ("missing", json.dumps(missing)),
            ("incomplete", json.dumps(incomplete)),
            ("no reason", json.dumps(dict(report, noHeadroom=None))),
            ("recommended", json.dumps(dict(report, recommendation={"host": "busy"}))),
            ("available", json.dumps(conflict)),
        ]:
            with self.subTest(name=name):
                self.reject_load(output, "process.exitCode = 2")
        for ending in ["process.exitCode = 1", "process.exitCode = 3",
                       "process.exitCode = 9", "await new Promise(() => {})",
                       "process.kill(process.pid, 'SIGTERM')"]:
            with self.subTest(ending=ending):
                self.reject_load(text, ending)

    def reject_load(self, output, ending):
        script = self.stand_in(output, ending, offerable=[])
        self.cli("route", "--cards", CARDS, *self.route_quota(),
                 "--live-load", "--node", self.node, "--load-script",
                 script, code=1, error="--load-script", hide_path=script)

    def test_real_quota(self):
        script = ROOT.parent / "runtime/allocation/quota.mjs"
        flags = ["--node", self.node, "--quota-script", script]
        for name, path in [("empty", None), ("settings", ".t3/userdata/settings.json")]:
            home = self.tmp / name
            home.mkdir()
            self.env["HOME"] = str(home)
            if path:
                (home / path).parent.mkdir(parents=True)
                self.write(home / path, "{")
            for args in [["status"], ["candidates", "--pressure-only", "--gate"],
                         ["candidates", "--threads", self.threads]]:
                with self.subTest(home=name, args=args):
                    result = json.loads(self.cli(*args, *flags, code=2))
                    self.assertEqual(result["status"], "hold_unknown_quota")
                    self.assertFalse(result["should_wake"])
        home = self.tmp / "cache"
        self.env["HOME"] = str(home)
        cache = home / ".cache/axstack/quota.json"
        cache.parent.mkdir(parents=True)
        for damage in ["{", {"version": 1, "accounts": {}, "holds": {"openai": "bad"}}]:
            self.write(cache, damage)
            for args in [["status"], ["candidates", "--pressure-only", "--gate"],
                         ["candidates", "--threads", self.threads], ["route", "--cards", CARDS]]:
                with self.subTest(damage=damage, args=args):
                    self.assertEqual(self.cli(*args, *flags, code=1, error="--quota-script"), "")
        # The real script rejects a cache that aliases its settings.
        settings = home / ".t3/userdata/settings.json"
        settings.parent.mkdir(parents=True)
        os.link(home / ".cache/axstack/quota.json", settings)
        self.cli("status", *flags, code=1, error="--quota-script")

    def work_quota(self, seats, *, google=None, reset="2026-01-01T06:00:00Z"):
        accounts = []
        for index, (lab, weekly, session) in enumerate(seats):
            driver = {"openai": "codex", "claude": "claudeAgent"}[lab]
            windows = [dict(id=kind, kind=kind, usedPercent=100 - remaining,
                            windowDurationMins=duration, resetsAt=reset)
                       for kind, remaining, duration in
                       [("weekly", weekly, 10080), ("session", session, 300)]]
            accounts.append(dict(id=f"seat-{index}", driver=driver,
                                 usageLimits=dict(checkedAt=NOW, windows=windows)))
        observations = [{"accounts": accounts}]
        if google is not None:
            observations.append(dict(kind="antigravity", checkedAt=NOW, buckets=[
                dict(id="neon", window="weekly", remaining_fraction=google / 100, reset_time=reset)]))
        usage = self.write("work-usage", observations)
        script = ROOT.parent / "runtime/allocation/quota.mjs"
        return json.loads(subprocess.check_output(
            [self.node, script, "status", "--json", "--no-cache", "--now", NOW,
             "--usage-file", usage], env=self.env, cwd=self.tmp, timeout=10))

    def work_route(self, report, *flags, selected=None):
        result = json.loads(self.cli("route", "--cards", CARDS, "--quota-json",
                                     self.write("work-quota", report), *flags,
                                     code=0 if selected else 2))
        self.assertEqual(result["selected_lab"], selected)
        if selected is None:
            self.assertIsNone(result["selected_model"])
            self.assertEqual(result["ranked_candidates"], [])
        return result

    def test_new_work_quota_tiers(self):
        review = ("--role", "reviewer", "--author-lab", "google")
        for remaining in (0, 1, 4.99, 5, 7.59, 10, 10.01):
            for weekly, session in ((remaining, 70), (70, remaining)):
                with self.subTest(weekly=weekly, session=session):
                    report = self.work_quota([("openai", weekly, session)])
                    self.work_route(report, *review, selected="openai" if remaining >= 5 else None)
                    held = self.work_route(report, "--lab", "openai",
                                           selected="openai" if remaining > 10 else None)
                    if 0 < remaining < 5:
                        self.assertTrue(any("emergency" in row["reason"]
                                            for row in held["rejected"] if row["lab"] == "openai"))
                    if remaining == 0:
                        self.assertFalse(any("emergency" in row["reason"] for row in held["rejected"]))

    def test_review_reserve_and_pins(self):
        review = ("--role", "reviewer", "--author-lab", "openai")
        report = self.work_quota([], google=7.59)
        self.assertNotIn("workPools", report)
        self.work_route(report, *review, "--lab", "google", selected="google")
        self.work_route(report, *review, "--exclude", "claude", "--lab", "google")
        self.work_route(report, *review, "--exclude", "claude", "--lab", "google",
                        "--purpose", "peer", selected="google")
        report = self.work_quota([("claude", 70, 7.59)], google=20)
        chosen = self.work_route(report, *review, selected="google")
        self.assertEqual({row["lab"] for row in chosen["ranked_candidates"]}, {"google"})
        self.work_route(report, *review, "--lab", "claude")

    def test_release_review_reserve(self):
        seats = [("openai", 70, 70), ("claude", 30, 70)]
        report = self.work_quota(seats, google=7.59)
        reviewer = ("--role", "reviewer", "--security")
        own = (*reviewer, "--author-lab", "gpt-6.2-sol")
        release = (*own, "--purpose", "release")
        second = ("--exclude", "claude")

        self.work_route(report, *release, selected="claude")
        self.work_route(report, *release, "--lab", "google")
        required = self.work_route(report, *release, *second, selected="google")
        self.assertEqual(required["selected_effort"], "high")
        self.work_route(report, *own, *second)
        self.work_route(report, *own, *second, "--purpose", "peer", selected="google")
        human_peer = self.work_quota([("claude", 30, 70)], google=7.59)
        self.work_route(human_peer, *reviewer, *second, "--purpose", "peer", selected="google")
        missing = self.work_route(report, *reviewer, *second, "--purpose", "release")
        self.assertEqual(missing["reason"], "reviewer_requires_exclude_lab")

        args = ("route", "--cards", CARDS, "--quota-json", self.write("release-quota", report))
        for lab in ("openai", "claude"):
            with self.subTest(pin=lab):
                self.cli(*args, *release, *second, "--lab", lab, code=1, error="--lab")
        self.work_route(report, *release, *second, "--author-lab", "google")
        self.cli(*args, "--role", "author", "--purpose", "release", code=1, error="--purpose")
        self.assertIn("peer|release", self.cli("route", "--help"))

        stale = deepcopy(report)
        stale["pools"]["google"]["stale"] = True
        for reason, blocked in (("pool_stale", stale),
                                ("pool_state_unknown", self.work_quota(seats)),
                                ("pool_emergency_only", self.work_quota(seats, google=4.99))):
            with self.subTest(reason=reason):
                held = self.work_route(blocked, *release, *second, "--lab", "google")
                self.assertIn(reason, {row["reason"] for row in held["rejected"] if row["lab"] == "google"})

    def test_owner_floor_falls_back_to_eligible_family(self):
        report = self.work_quota([("openai", 15, 70)], reset="2026-01-03T07:00:00Z")
        self.assertNotIn("workPools", report)
        self.assertLess(report["pools"]["openai"]["quotaPressure"], 0.6)
        self.work_route(report, "--role", "owner", selected="openai")
        report["pools"]["openai"].update(stale=True)
        self.work_route(report, "--role", "owner")

    def test_route_preserves_real_work_holds(self):
        review = ("--role", "reviewer", "--author-lab", "google")
        report = self.work_quota([("openai", 70, 7.59), ("claude", 20, 70)])
        chosen = self.work_route(report, *review, selected="claude")
        self.assertNotIn("openai", {row["lab"] for row in chosen["ranked_candidates"]})
        for hold in (dict(hold="2026-01-01T06:00:00Z"), dict(stale=True), dict(historicalBlock=True)):
            with self.subTest(hold=hold):
                held = deepcopy(report)
                held["pools"]["openai"].update(hold)
                self.cli("route", "--cards", CARDS, "--quota-json", self.write("conflict", held),
                         *review, code=1, error="workPools")
                held["workPools"]["openai"].update(hold)
                self.work_route(held, *review, "--lab", "openai")

    def test_work_pool_changes_do_not_change_idle_planning(self):
        for first in (0, 1):
            for seats in [(first, 14), (14, first)]:
                with self.subTest(seats=seats):
                    report = self.work_quota([("openai", weekly, 70) for weekly in seats])
                    work = report.get("workPools", report["pools"])["openai"]
                    self.assertAlmostEqual(work["remaining"], 7.5 if first else 14)
                    self.work_route(report, "--lab", "openai", selected=None if first else "openai")
                    self.work_route(report, "--role", "reviewer", "--author-lab", "google",
                                    selected="openai")
                    legacy = dict(report)
                    legacy.pop("workPools", None)
                    for args in [("status",), ("candidates", "--pressure-only"),
                                 ("candidates", "--threads", self.threads)]:
                        self.assertEqual(
                            self.cli(*args, "--quota-json", self.write("legacy", legacy)),
                            self.cli(*args, "--quota-json", self.write("dual", report)))

    def test_route_rejects_malformed_work_pools(self):
        report = self.work_quota([("openai", 70, 7.59)])
        pools = report["workPools"]
        partial = {lab: row for lab, row in pools.items() if lab != "openai"}
        for damaged in (None, [], partial, dict(pools, openai=None),
                        dict(pools, openai=dict(pools["openai"], lab="google")),
                        dict(pools, openai=dict(pools["openai"], quotaPressure=-1)),
                        dict(pools, openai=dict(pools["openai"], sessionRemaining=0)),
                        dict(pools, openai={key: value for key, value in pools["openai"].items()
                                            if key != "hold"})):
            with self.subTest(damaged=damaged):
                self.cli("route", "--cards", CARDS, "--quota-json",
                         self.write("damaged", dict(report, workPools=damaged)),
                         code=1, error="workPools")

    def quota_series(self, resets, flat, with_source=False):
        settings = self.write("settings", {"providerInstances": {
            "codex": {"driver": "codex", "enabled": True}}})
        cache = self.tmp / "cache"
        cache.unlink(missing_ok=True)

        def iso(hour):
            return f"2025-01-01T{hour:02d}:00:00.000Z"

        for hour in range(3):
            accounts = []
            for index, reset in enumerate(resets):
                weekly = dict(id="primary", kind="weekly", windowDurationMins=10080,
                              usedPercent=60 if flat else 40 + 10 * hour)
                if reset is not None:
                    weekly["resetsAt"] = iso(reset)
                limits = dict(checkedAt=iso(hour), windows=[weekly],
                              notApplicable={"session": "verified Codex weekly-only response"})
                accounts.append(dict(driver="codex", id=f"sample-{index}", usageLimits=limits))
            usage = [dict(kind="cliproxy", checkedAt=iso(hour), accounts=accounts)]
            if with_source:
                bucket = dict(id="gemini-weekly", window="weekly", remaining_fraction=0.15,
                              reset_time=iso(7))
                usage.append(dict(kind="antigravity", checkedAt=iso(hour), buckets=[bucket]))
            flags = ["--json", "--settings", settings, "--cache-file", cache,
                     "--usage-file", self.write("usage", usage), "--now", iso(hour)]
            report = subprocess.check_output(
                [self.node, ROOT.parent / "runtime/allocation/quota.mjs", "status", *flags],
                env=self.env, cwd=self.tmp, timeout=10)
        dispatch = subprocess.check_output(
            [self.node, ROOT.parent / "runtime/allocation/dispatch.mjs",
             "--role", "axstack-driver", "--lab", "openai", *flags],
            env=self.env, cwd=self.tmp, timeout=10)
        return json.loads(report), json.loads(dispatch)

    def test_missing_reset_suppresses_real_lead(self):
        for reset, wake in [(8, True), (None, False)]:
            with self.subTest(reset=reset):
                report, _ = self.quota_series((7, reset), False, with_source=True)
                self.assertIs(report["pools"]["openai"]["pressureEstimated"], not wake)
                row = dict(CHAT | SAFE, updatedAt="2025-01-01T00:00:00Z")
                plan = self.plan([row], data=report, now=report["now"])
                gate = json.loads(self.cli("candidates", "--pressure-only", "--gate",
                                           "--quota-json", self.write("q", report), code=0 if wake else 3))
                self.assertIs(plan["should_wake"], wake)
                self.assertIs(gate["should_wake"], wake)
                self.assertEqual(gate["hot"], plan["hot"])
                hot, = plan["hot"]
                self.assertEqual(hot["reason"], "pressure-lead-gap")
                self.assertEqual(hot["no_destination_reason"], None if wake else "pressure-estimated")
                self.assertEqual([m["to_lab"] for m in plan["moves"]], ["openai"] if wake else [])

    def test_quota_outlook_matches_dispatch(self):
        # 40 points left at 02:00, burning 10 per hour, runs out at 06:00.
        for resets, flat, risk in [
            ((7, 8), False, True), ((6, 7), False, False), ((5, 6), False, False),
            ((7, 20), False, True), ((6, 20), False, None), ((5, 20), False, None),
            ((7, None), False, None), ((7, 20), True, False), ((7, None), True, None),
        ]:
            with self.subTest(resets=resets, flat=flat):
                report, decision = self.quota_series(resets, flat)
                pool = decision["pools"]["openai"]
                warnings = {w["lab"]: w["reason"] for w in decision.get("quotaWarnings", [])}
                self.assertIs(pool["runsOutBeforeReset"], risk)
                self.assertEqual(warnings.get("openai"), "runs-out-before-reset" if risk else None)
                self.assertEqual(pool["burnRatePerHour"], 0 if flat else 10)
                self.assertEqual(pool["projectedExhaustionAt"], None if flat else "2025-01-01T06:00:00.000Z")
                self.assertIs(pool["pressureEstimated"], None in resets)
                path = self.write("report", report)
                for args, code in [(("candidates", "--threads", self.threads), 0),
                                   (("candidates", "--pressure-only", "--gate"), 3), (("status",), 0)]:
                    with self.subTest(command=args):
                        result = json.loads(self.cli(*args, "--quota-json", path, code=code))
                        self.assertFalse(result["should_wake"])
                        self.assertEqual(result["hot"], [])
                        self.assertEqual(result["moves"], [])
                        outlook = result["quota_outlook"]
                        self.assertCountEqual([row["lab"] for row in outlook], report["pools"])
                        row, = [row for row in outlook if row["lab"] == "openai"]
                        self.assertIs(row["runs_out_before_reset"], risk)
                        self.assertEqual(row, dict(
                            lab="openai", runs_out_before_reset=risk, reason=warnings.get("openai"),
                            weekly_reset_at=pool["weeklyResetAt"], burn_rate_per_hour=pool["burnRatePerHour"],
                            projected_exhaustion_at=pool["projectedExhaustionAt"],
                            pressure_estimated=pool["pressureEstimated"]))

    def test_unreliable_quota_outlook(self):
        warning = dict(weeklyResetAt="2026-01-02T00:00:00Z", burnRatePerHour=10,
                       projectedExhaustionAt="2026-01-01T11:00:00Z",
                       runsOutBeforeReset=True, pressureEstimated=False)
        for damage in (dict(stale=True), dict(historicalBlock=True), dict(state="unknown")):
            with self.subTest(damage=damage):
                data = quota()
                data["pools"] = {"google": data["pools"]["google"] | warning | damage}
                path = self.write("q", data)
                for args in (["status"], ["candidates", "--pressure-only", "--gate"],
                             ["candidates", "--threads", self.threads]):
                    result = json.loads(self.cli(*args, "--quota-json", path, code=2))
                    row, = result["quota_outlook"]
                    self.assertEqual(row.pop("lab"), "google")
                    self.assertEqual(list(row.values()), [None] * 6)
                    self.assertFalse(result["should_wake"])
        for damage in (dict(projectedExhaustionAt=None), dict(projectedExhaustionAt="bad"),
                       dict(burnRatePerHour=None), dict(burnRatePerHour=0), dict(burnRatePerHour=-1),
                       dict(burnRatePerHour=None, runsOutBeforeReset=False),
                       dict(burnRatePerHour=-1, runsOutBeforeReset=False)):
            with self.subTest(damage=damage):
                data = quota()
                data["pools"]["google"].update(warning | damage)
                result = self.plan([CHAT | SAFE], data=data)
                row, = [r for r in result["quota_outlook"] if r["lab"] == "google"]
                self.assertIsNone(row["runs_out_before_reset"])
                self.assertIsNone(row["reason"])
                self.assertEqual(row["weekly_reset_at"], warning["weeklyResetAt"])
        for damage in (dict(degraded=True), dict(hold="2026-01-03T00:00:00Z")):
            with self.subTest(damage=damage):
                data = quota()
                data["pools"]["google"].update(damage, pressureEstimated=True)
                expected = self.plan([CHAT | SAFE], data=data)
                data["pools"]["google"].update(warning | dict(pressureEstimated=True))
                result = self.plan([CHAT | SAFE], data=data)
                expected.pop("quota_outlook")
                row, = [r for r in result.pop("quota_outlook") if r["lab"] == "google"]
                self.assertEqual(result, expected)
                self.assertTrue(row["pressure_estimated"])
                self.assertEqual(row["weekly_reset_at"], None if "degraded" in damage else warning["weeklyResetAt"])
                for key in ("burn_rate_per_hour", "projected_exhaustion_at", "runs_out_before_reset", "reason"):
                    self.assertIsNone(row[key])
        for key in warning:
            with self.subTest(key=key):
                data = quota()
                data["pools"]["google"][key] = []
                self.cli("status", "--quota-json", self.write("q", data), code=1)

    def test_legacy_quota_outlook(self):
        data = quota()
        data["pools"]["google"]["quotaPressure"] = 0.6
        old = self.plan([CHAT | SAFE], data=data)
        self.assertTrue(old["should_wake"])
        self.assertEqual(len(old["moves"]), 1)
        for pool in data["pools"].values():
            pool.update({k: None for k, f in FIELDS["PoolState"].items() if f.rule == OUTLOOK})
        self.assertEqual(self.plan([CHAT | SAFE], data=data), old)
        for row in old["quota_outlook"]:
            self.assertTrue(all(v is None for k, v in row.items() if k != "lab"))
        data["pools"]["google"].update(runsOutBeforeReset=True, burnRatePerHour=5,
                                       projectedExhaustionAt="2026-01-01T17:00:00Z")
        warned = self.plan([CHAT | SAFE], data=data)
        self.assertNotEqual(warned.pop("quota_outlook"), old.pop("quota_outlook"))
        self.assertEqual(warned, old)

    def test_bad_quota_ending(self):
        for code in (1, 2):
            with self.subTest(code=code):
                script = self.stand_in(json.dumps(quota()), f"process.exitCode = {code}")
                self.cli("status", "--node", self.node, "--quota-script",
                         script, code=1, error="--quota-script")

    def test_gate_in_minimal_shell(self):
        for name, data, code in [
            ("hot", quota("google"), 0), ("cold", quota(), 3),
            ("unknown", {"now": NOW, "pools": {}}, 2),
            ("malformed", "{", 1), ("missing", None, 1),
        ]:
            with self.subTest(case=name):
                path = self.write(name, data) if data else self.tmp / name
                args = ["candidates", "--pressure-only", "--quota-json", path]
                gated = self.cli(*args, "--gate", shell=True, code=code,
                                 error="--quota-json" if code == 1 else None)
                if code == 1:
                    self.cli(*args, shell=True, code=1, error="--quota-json")
                else:
                    self.assertEqual(gated, self.cli(*args, code=2 if code == 2 else 0))
                    self.assertEqual(json.loads(gated)["should_wake"], code == 0)
        self.cli("candidates", "--gate", "--threads", self.threads, "--quota-json", self.quota,
                 shell=True, code=1, error="--gate")

    def test_config_and_overrides(self):
        script = self.write("quota.mjs", f"console.log(JSON.stringify({json.dumps(quota())}))")
        load = self.load_fixture('console.log(JSON.stringify({hosts: []}))')
        config = dict(node=str(self.node), quota_script=str(script), load_script=str(load), cards=str(CARDS))
        cfg = self.write("config.json", config)
        self.cli("route", "--config", cfg, "--live-load")
        self.cli("status", "--config", cfg)
        self.cli("candidates", "--threads", self.threads, "--config", cfg)
        self.cli("candidates", "--pressure-only", "--config", cfg)
        self.cli(*self.record, "--config", cfg)
        self.assertEqual(json.loads(self.state.read_text())["history"]["env-1::chat"]["lastSwitchedAt"], NOW)
        self.write("config.json", {key: "/absent" for key in config})
        self.cli("route", "--cards", CARDS, "--node", self.node, "--quota-script", script,
                 "--load-script", load, "--live-load", "--config", cfg)
        self.cli("status", "--config", cfg, "--quota-json", self.quota)
        self.cli(*self.record, "--now", NOW)
        self.cli("status", "--quota-json", self.quota)

    def test_missing_paths_without_config(self):
        home = self.tmp / "home"
        home.mkdir()
        self.env["HOME"] = str(home)
        trace = self.tmp / "ran"
        script = self.stand_in(json.dumps(quota()), "writeFileSync('ran', 'yes')")
        load = self.write("load.mjs", """
import {writeFileSync} from 'node:fs';
writeFileSync('ran', 'yes');
console.log(JSON.stringify({hosts: []}));
""")
        cfg = self.write("home/paths.json", dict(node=str(self.node), quota_script=str(script),
                                                 load_script=str(load), cards=str(CARDS)))
        for path in [home / ".config/paths.json", home / ".config/axstack/paths.json",
                     self.tmp / "paths.json"]:
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(cfg, path)
        for flag, args in [
            ("--node", ["status"]),
            ("--quota-script", ["status", "--node", self.node]),
            ("--load-script", ["route", "--cards", CARDS, *self.route_quota(),
                               "--live-load", "--node", self.node]),
            ("--cards", ["route", "--node", self.node, *self.route_quota()]),
        ]:
            with self.subTest(flag=flag):
                result = subprocess.run([self.binary, *args], cwd=self.tmp, env=self.env,
                                        capture_output=True, text=True)
                self.assertFalse(trace.exists())
                self.assertNotIn(str(home), result.stderr)
                self.assertEqual(result.returncode, 1)
                self.assertIn(flag, result.stderr)
                self.assertIn("no settings file", result.stderr.lower())
                self.assertRegex(result.stderr, r"(?i)example.*--config \S+")
        self.cli("route", "--config", cfg, "--live-load")
        self.assertTrue(trace.exists())

    def test_location_errors(self):
        route = ["route", "--cards", CARDS, *self.route_quota(), "--live-load"]
        for command, error in [
            (["status"], "--node"), (["status", "--node", self.node], "--quota-script"),
            ([*route, "--node", self.node], "--load-script"),
            (["status", "--node", "node"], "--node"),
            (["status", "--node", self.node, "--quota-script", "quota.mjs"], "--quota-script"),
            ([*route, "--node", self.node, "--load-script", "load.mjs"], "--load-script"),
            (["status", "--node", "/absent", "--quota-script", self.quota], "--node"),
            (["status", "--node", self.node, "--quota-script", "/absent"], "--quota-script"),
            ([*route, "--node", self.node, "--load-script", "/absent"], "--load-script"),
            ([*self.record], "--node"),
        ]:
            with self.subTest(command=command):
                self.cli(*command, code=1, error=error)
        for key in ("node", "quota_script", "load_script", "cards"):
            with self.subTest(key=key):
                cfg = self.write("config", {key: "relative"})
                self.cli("status", "--config", cfg, "--quota-json", self.quota, code=1, error=key)

    def test_file_errors(self):
        for path in (self.tmp / "missing", self.write("bad", "{"), self.tmp):
            for flag, command in [
                ("--config", ["status", "--quota-json", self.quota]),
                ("--cards", ["route", "--node", self.node, *self.route_quota()]),
                ("--quota-json", ["status"]),
                ("--load-json", ["route", "--cards", CARDS, "--node", self.node,
                                 *self.route_quota()]),
                ("--threads", ["candidates", "--quota-json", self.quota]),
                ("--protected", ["candidates", "--threads", self.threads, "--quota-json", self.quota]),
                ("--state", ["candidates", "--threads", self.threads, "--quota-json", self.quota]),
            ]:
                with self.subTest(path=path, flag=flag):
                    self.cli(*command, flag, path, code=1, error=flag)
        self.state.write_text("{")
        self.cli(*self.record, "--now", NOW, code=1, error="--state")
        self.assertEqual(self.state.read_text(), "{")

    def script_args(self, flag, script):
        args = (["status"] if flag == "--quota-script" else
                ["route", "--cards", CARDS, *self.route_quota(), "--live-load"])
        return [*args, "--node", self.node, flag, script]

    def assert_failure(self, args, message):
        result = subprocess.run([self.binary, *args], cwd=self.tmp, env=self.env,
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr, (message + "\n").encode())

    def test_quota_cache_conflict(self):
        cache = self.tmp / ".cache/axstack/quota.json"
        settings = self.tmp / ".t3/userdata/settings.json"
        cache.parent.mkdir(parents=True)
        settings.parent.mkdir(parents=True)
        os.link(self.write(settings, {}), cache)
        script = ROOT.parent / "runtime/allocation/quota.mjs"
        self.assert_failure(self.script_args("--quota-script", script),
                            "--quota-script: keep the quota cache separate from other inputs")

    def test_damaged_quota_cache(self):
        script = ROOT.parent / "runtime/allocation/quota.mjs"
        args = self.script_args("--quota-script", script)
        cache = self.tmp / ".cache/axstack/quota.json"
        cache.parent.mkdir(parents=True)
        healthy = {"version": 1, "accounts": {}, "holds": {}}
        target = self.write("healthy.json", healthy)
        for name, data in [
            ("cut off", json.dumps(healthy)[:-1]),
            ("empty", ""),
            ("invalid hold time", dict(healthy, holds={"openai": "bad"})),
            ("symlink", None),
        ]:
            with self.subTest(damage=name):
                cache.unlink(missing_ok=True)
                if data is None:
                    cache.symlink_to(target)
                else:
                    self.write(cache, data)
                self.assert_failure(
                    args, "--quota-script: manual holds are unknown. "
                    "Use the quota script's repair command to fix the quota cache.")

    def test_private_quota_cache_errors(self):
        known = "axstack-quota: holds unknown, repair needed.\n"
        private = "/private/example token=fictional\x1b[31m\0\n" + "x" * 8192
        quota_flag = "--quota-script"
        for name, flag, message, known_kind, extra in [
            ("private detail", quota_flag, known + private, True, ""),
            ("invalid bytes after line", quota_flag, known + private, True,
             "process.stderr.write(Buffer.from([255]));"),
            ("second line", quota_flag, private + "\n" + known, False, ""),
            ("added text", quota_flag, known.rstrip() + " extra\n", False, ""),
            ("missing newline", quota_flag, known.rstrip(), False, ""),
            ("wrong script", "--load-script", known + private, False, ""),
        ]:
            with self.subTest(case=name):
                script = self.write("failure.mjs", f"""
process.stderr.write({json.dumps(message)});
{extra}
process.exitCode = 1;
""")
                expected = ("--quota-script: manual holds are unknown. "
                            "Use the quota script's repair command to fix the quota cache."
                            if known_kind else f"{flag} did not exit successfully")
                self.assert_failure(self.script_args(flag, script), expected)

    def test_oversized_load_config(self):
        self.record_ssh()
        self.sync_holds([])
        args = self.script_args("--load-script", ROOT.parent / "runtime/fleet/load.mjs")
        config = self.tmp / ".config/axstack"
        for filename, label, content in [
            ("fleet.json", "fleet manifest", {"hosts": []}),
            ("fleet-routing.json", "routing pool", {"pool": []}),
        ]:
            with self.subTest(file=label):
                serialized = json.dumps(content)
                self.write(config / filename, serialized.ljust(64 * 1024 + 1))
                self.assert_failure(
                    args, f"--load-script: {label} is over 64 KiB or changed while reading")
                self.write(config / filename, content)

    def test_load_config_errors(self):
        self.record_ssh()
        self.sync_holds([])
        args = self.script_args("--load-script", ROOT.parent / "runtime/fleet/load.mjs")
        config = self.tmp / ".config/axstack"
        fleet = config / "fleet.json"
        fleet.unlink()
        routing = config / "fleet-routing.json"
        for path, label in [(fleet, "fleet manifest"), (routing, "routing pool")]:
            with self.subTest(file=label):
                self.assert_failure(args, f"--load-script: missing {label}")
                path.mkdir()
                self.assert_failure(args, f"--load-script: cannot safely read {label}")
                path.rmdir()
                self.write(path, "{")
                self.assert_failure(args, f"--load-script: invalid {label}")
                self.write(path, {"hosts": []} if path == fleet else {"pool": []})
        self.write(fleet, {"hosts": [], "hostPriority": ["unknown"]})
        self.assert_failure(args, "--load-script: invalid fleet manifest")
        self.write(fleet, {"hosts": []})
        self.write(routing, {})
        self.assert_failure(args, "--load-script: invalid routing pool")

    def test_private_script_errors(self):
        for flag, known in [
            ("--quota-script", "axstack-quota: --cache-file must differ from --settings, "
             "--usage-file, --threads and T3 Antigravity cache\n"),
            ("--load-script", f"axnet-load: cannot read fleet manifest {self.tmp}"
             "/.config/haoshoku/fleet.json: ENOENT\n"),
        ]:
            private = "/private/example token=fictional"
            for message in ["unknown", "x" * 8192, "one\ntwo", "bad\x1b[31m", private,
                            known.replace(" ", private, 1), known + private,
                            private + known, known.rstrip() + private + "\n",
                            known + "\n", known.rstrip(), known + "\0"]:
                with self.subTest(flag=flag, message=message[:20]):
                    body = f"""
process.stdout.write({json.dumps(message)});
process.stderr.write({json.dumps(message)});
process.exitCode = 1;
"""
                    script = (self.load_fixture(body) if flag == "--load-script"
                              else self.write("failure.mjs", body))
                    self.assert_failure(self.script_args(flag, script),
                                        f"{flag} did not exit successfully")
            body = f"process.stdout.write({json.dumps(known)}); process.exitCode = 1"
            script = (self.load_fixture(body) if flag == "--load-script"
                      else self.write("stdout.mjs", body))
            self.assert_failure(self.script_args(flag, script), f"{flag} did not exit successfully")

    def test_script_invalid_bytes(self):
        for flag in ["--quota-script", "--load-script"]:
            for stream, ending, message in [
                ("stderr", 1, f"{flag} did not exit successfully"),
                ("stdout", 0, f"Invalid UTF-8 in {flag} output"),
            ]:
                with self.subTest(flag=flag, stream=stream):
                    body = (f"process.{stream}.write(Buffer.from([255])); "
                            f"process.exitCode = {ending}")
                    script = (self.load_fixture(body) if flag == "--load-script"
                              else self.write("bytes.mjs", body))
                    self.assert_failure(self.script_args(flag, script), message)

    def test_script_output_limit(self):
        limit = 1 << 20
        for flag, data in [("--quota-script", quota("google")), ("--load-script", {"hosts": []})]:
            for out, err in [(limit + 1, 0), (limit - 1, 0), (limit, 0),
                             (0, limit - 1), (0, limit), (0, limit + 1), (limit, limit)]:
                with self.subTest(flag=flag, out=out, err=err):
                    # The first MiB remains valid JSON even when truncated.
                    body = f"""
process.stdout.write(JSON.stringify({json.dumps(data)}).padEnd({out}));
process.stderr.write("x".repeat({err}));
"""
                    script = (self.load_fixture(body) if flag == "--load-script"
                              else self.write("large.mjs", body))
                    args = self.script_args(flag, script)
                    if max(out, err) > limit:
                        message = f"{flag} output exceeded the 1 MiB limit"
                        self.assert_failure(args, message)
                        if flag == "--quota-script":
                            for mode in [["--pressure-only", "--gate"],
                                         ["--threads", self.write("rows", [CHAT | SAFE]),
                                          "--include-ordinary-chats"]]:
                                self.assert_failure(["candidates", *mode, *args[1:]], message)
                    else:
                        self.assertEqual(json.loads(self.cli(*args))["status"], "ok")

    def test_quota_clock_errors(self):
        for value in ["/private/example", "token=fictional", "one\ntwo", "bad\x1b[31m", ""]:
            data = dict(quota(), now=value)
            script = self.stand_in(json.dumps(data), "process.exitCode = 0")
            for flags in [["--quota-script", script, "--node", self.node],
                          ["--quota-json", self.write("quota.json", data)]]:
                commands = [["candidates", "--threads", self.threads],
                            ["candidates", "--pressure-only", "--gate"]]
                if flags[0] == "--quota-script":
                    commands.append(self.record)
                for command in commands:
                    with self.subTest(value=value, flag=flags[0], command=command):
                        self.assert_failure([*command, *flags],
                                            f"Missing or invalid ISO-8601 clock with timezone in {flags[0]}")
                        self.assertFalse(self.state.exists())

    def test_status_quota_clock_errors(self):
        cases = {
            "invalid": {"now": "/private/invented-clock"},
            "empty": {"now": ""},
            "missing": {},
            "null": {"now": None},
            "object": {"now": {"report": "invented-report-text"}},
            "valid": {"now": NOW},
        }
        for name, clock in cases.items():
            data = quota()
            del data["now"]
            data.update(clock)
            saved = self.write("private-quota.json", data)
            script = self.stand_in(
                json.dumps(data),
                'console.error("invented-script-text");')
            for flag, path, extra in [
                ("--quota-json", saved, []),
                ("--quota-script", script, ["--node", self.node]),
            ]:
                for mode in [[], ["--json"]]:
                    args = ["status", flag, path, *extra, *mode]
                    with self.subTest(case=name, input=flag, mode=mode):
                        if name == "valid":
                            result = json.loads(self.cli(*args))
                            self.assertEqual(result["now"], NOW)
                            continue
                        result = subprocess.run(
                            [self.binary, *args], cwd=self.tmp,
                            env=self.env, capture_output=True,
                            text=True, timeout=10)
                        self.assertEqual(result.returncode, 1, result)
                        self.assertEqual(result.stdout, "")
                        self.assertIn(flag, result.stderr)
                        if name in ("invalid", "empty", "missing"):
                            self.assertIn("clock", result.stderr)
                        for private in (
                            str(path), path.name,
                            "/private/invented-clock",
                            "invented-report-text",
                            "invented-script-text",
                        ):
                            self.assertNotIn(private, result.stderr)

    def test_load_read_permission(self):
        self.record_ssh()
        self.sync_holds([])
        config = self.tmp / ".config/axstack"
        for name, label, data in [("fleet.json", "fleet manifest", {"hosts": []}),
                                  ("fleet-routing.json", "routing pool", {"pool": []})]:
            with self.subTest(file=name):
                path = self.write(config / name, data)
                path.chmod(0)
                try:
                    script = ROOT.parent / "runtime/fleet/load.mjs"
                    if os.access(path, os.R_OK):
                        # Privileged users can read mode 000. Simulate only that case.
                        message = f"axnet-load: cannot read {label} {path}: EACCES\n"
                        script = self.load_fixture(
                            f"process.stderr.write({json.dumps(message)}); "
                            "process.exitCode = 1")
                    self.assert_failure(self.script_args("--load-script", script),
                                        f"--load-script: permission denied reading {label}")
                finally:
                    path.chmod(0o600)

    def test_pool_lab_matches_key(self):
        for command in [["status"], ["candidates", "--threads", self.threads],
                        ["candidates", "--pressure-only", "--gate"], ["route", "--cards", CARDS]]:
            args = [*command, "--quota-json", self.quota]
            data = quota("google")
            self.write("quota.json", data)
            self.cli(*args)
            data["pools"]["extra"] = {"lab": "other"}
            self.write("quota.json", data)
            self.cli(*args)
            for key, name in [("google", "unknown"), ("openai", "claude"),
                              ("claude", ""), ("claude", "google")]:
                with self.subTest(command=command, key=key, name=name):
                    data = quota("google")
                    if name == "google":
                        data["pools"]["google"], data["pools"]["claude"] = (
                            data["pools"]["claude"], data["pools"]["google"])
                    else:
                        data["pools"][key]["lab"] = name
                    self.write("quota.json", data)
                    self.assert_failure(args, f"Wrong lab for {key} pool in --quota-json")
                    script = self.stand_in(json.dumps(data), "process.exitCode = 0")
                    self.assert_failure([*command, "--node", self.node, "--quota-script", script],
                                        f"Wrong lab for {key} pool in --quota-script")

    def test_ended_hold(self):
        for held in [False, True]:
            with self.subTest(held=held):
                data = quota()
                del data["pools"]["openai"]
                if held:
                    data["pools"]["google"]["hold"] = "2026-01-01T04:00:00Z"
                source = self.plan([CHAT | SAFE], data=data)
                self.assertEqual([m["from_lab"] for m in source["moves"]], ["google"] if held else [])
                self.assertEqual([h["emergency"] for h in source["hot"]], [True] if held else [])
                data["pools"]["claude"]["sessionRemaining"] = 10
                row = dict(CHAT | SAFE, providerInstanceId="claudeAgent", model="claude-opus-5.6")
                dest = self.plan([row], data=data)
                self.assertEqual([m["to_lab"] for m in dest["moves"]], [] if held else ["google"])

    def test_script_errors(self):
        for body, reason in [('console.log("{")', "JSON"), ("process.exit(7)", "exit")]:
            for args, flag in [(["status"], "--quota-script"),
                               (["route", "--cards", CARDS, "--live-load",
                                 *self.route_quota()], "--load-script")]:
                with self.subTest(flag=flag, reason=reason):
                    script = (self.load_fixture(body) if flag == "--load-script"
                              else self.write("broken.mjs", body))
                    proc = subprocess.run([self.binary, *args, "--node", self.node, flag, script],
                                          capture_output=True, text=True, env=self.env)
                    self.assertEqual(proc.returncode, 1)
                    self.assertIn(flag, proc.stderr)
                    self.assertIn(reason, proc.stderr)
                    self.assertNotIn(str(script), proc.stderr)

    def test_script_timeout(self):
        script = self.write("hang.mjs", """
import {writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 70000)'], {stdio:'inherit'});
writeFileSync('pids', JSON.stringify([process.pid, child.pid]));
setTimeout(()=>{}, 70000);
""")
        start = time.monotonic()
        self.cli("candidates", "--pressure-only", "--gate", "--node", self.node,
                 "--quota-script", script, code=1, error="timed out", timeout=55, hide_path=script)
        self.assertTrue(44 <= time.monotonic() - start < 55)
        direct, descendant = json.loads((self.tmp / "pids").read_text())
        for pid in (direct, descendant):
            # A dead child can stay visible until its parent reaps it.
            for _ in range(100):
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    break
                try:
                    stat = Path(f"/proc/{pid}/stat").read_bytes()
                except OSError:
                    pass
                else:
                    if stat.rpartition(b")")[2].startswith(b" Z "):
                        break
                time.sleep(0.01)
            else:
                self.fail(f"fixture process {pid} survived the timeout")

    def card_snapshot(self):
        import build_model_cards as builder

        snapshot = {
            "date": "2026-01-01", "generatedAt": NOW, "benchmarks": [],
            "models": [], "variants": [], "observations": [],
        }
        for mid in builder.TARGET_MODELS:
            snapshot["models"].append({"id": mid, "name": mid})
            vid = mid + "@high"
            snapshot["variants"].append(
                {"id": vid, "modelId": mid, "effort": "high"})
            for bench, score in [
                ("aa-intelligence-index-v5.1.1", 50),
                ("aa-cost-per-task-index", 1),
            ]:
                snapshot["observations"].append({
                    "variantId": vid, "benchmarkId": bench,
                    "value": score,
                })
        return snapshot

    def test_builder(self):
        import build_model_cards as builder

        snapshot = self.card_snapshot()
        program = self.tmp / "build_model_cards.py"
        shutil.copyfile(ROOT / program.name, program)
        out = self.tmp / "model_cards.json"
        local = self.write("private-snapshot.json", snapshot)
        subprocess.run(
            [sys.executable, program, "--snapshot", local],
            cwd=self.tmp.parent, check=True, capture_output=True)
        cards = json.loads(out.read_text())
        self.assertEqual(cards["generated_at"], NOW)
        sol = cards["models"]["gpt-6.2-sol"]["variants"][0]
        self.assertEqual(sol["aa_index_v5_1_1"], 50)
        args = ["route", "--node", self.node, *self.route_quota()]
        by_flag = self.cli(*args, "--cards", out)
        config = self.write("locations", {"cards": str(out)})
        self.assertEqual(by_flag, self.cli(*args, "--config", config))

        live = dict(snapshot, date="2026-01-02")
        response = BytesIO(json.dumps({"snapshot": live}).encode())
        fetched = self.tmp / "fetch-cards.json"
        argv = [program.name, "--fetch", "--out", str(fetched)]
        with patch.object(sys, "argv", argv), patch.object(
            builder.urllib.request, "urlopen", return_value=response
        ) as fetch:
            builder.main()
        fetch.assert_called_once_with(builder.SNAPSHOT_URL, timeout=30)
        for path, output, source, date in [
            (out, by_flag, "local snapshot", snapshot["date"]),
            (fetched, self.cli(*args, "--cards", fetched),
             builder.SNAPSHOT_URL, live["date"]),
        ]:
            for surface, raw in [("cards", path.read_text()),
                                 ("route", output)]:
                with self.subTest(source=source, surface=surface):
                    self.assertNotIn(local.name, raw)
                    data = json.loads(raw)
                    self.assertEqual(data["source"], source)
                    self.assertEqual(data["snapshot_date"], date)

    def test_builder_requires_date_before_writing(self):
        snapshot = self.card_snapshot()
        program = ROOT / "build_model_cards.py"
        for date in (..., None, "", " \t\n "):
            if date is ...:
                del snapshot["date"]
            else:
                snapshot["date"] = date
            for existing in (False, True):
                with self.subTest(date=date, existing=existing):
                    out = self.tmp / "cards.json"
                    expected = "previous cards\n" if existing else None
                    out.unlink(missing_ok=True)
                    if expected is not None:
                        out.write_text(expected)
                    local = self.write("snapshot.json", snapshot)
                    result = subprocess.run(
                        [sys.executable, program, "--snapshot", local,
                         "--out", out], capture_output=True, text=True)
                    with self.subTest(check="error"):
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn("nonempty date", result.stderr)
                        self.assertNotIn("Traceback", result.stderr)
                    with self.subTest(check="output"):
                        actual = (
                            out.read_text() if out.exists() else None
                        )
                        self.assertTrue(
                            actual == expected,
                            "Cards were created or replaced",
                        )

    def test_builder_redacts_malformed_snapshot_diagnostics(self):
        private_metric = "/private/invented-metric"
        snapshot = self.card_snapshot()
        observation = snapshot["observations"][0]
        observation["value"] = private_metric
        bad_metric = json.dumps(snapshot)
        observation["value"] = {"metric": private_metric}
        cases = [
            ("text metric", bad_metric),
            ("object metric", json.dumps(snapshot)),
            ("unexpected shape", json.dumps({"snapshot": [snapshot]})),
            ("malformed JSON", '{"snapshot":'),
        ]
        program = ROOT / "build_model_cards.py"
        out = self.write("cards.json", "previous cards\n")
        for case, raw in cases:
            with self.subTest(case=case):
                local = self.write("private-snapshot.json", raw)
                result = subprocess.run(
                    [sys.executable, program, "--snapshot", local,
                     "--out", out], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertEqual(out.read_text(), "previous cards\n")
                with self.subTest(check="privacy"):
                    for private in (
                        private_metric, str(local), str(program),
                        "Traceback",
                    ):
                        self.assertNotIn(private, result.stderr)
                with self.subTest(check="diagnostic"):
                    self.assertIn(
                        "Invalid snapshot data", result.stderr)

    def test_builder_normalizes_both_score_directions(self):
        import build_model_cards as builder

        snapshot = self.card_snapshot()
        entries = list(builder.TARGET_MODELS)[:3]
        measurements = [(20, 40), (35, 60), (80, 100)]
        for mid, values in zip(entries, measurements):
            snapshot["variants"].append({
                "id": mid + "@medium", "modelId": mid,
                "effort": "medium",
            })
            for effort, value in zip(("medium", "high"), values):
                snapshot["observations"].append({
                    "variantId": f"{mid}@{effort}",
                    "benchmarkId": "bughunt", "value": value,
                })
        # Higher wins with 40, 60, 100. Lower wins with 20, 35, 80.
        for higher, expected in [(True, [0, 33.3, 100]),
                                 (False, [100, 75, 0])]:
            with self.subTest(higher=higher):
                snapshot["benchmarks"] = [
                    {"id": "bughunt", "higherIsBetter": higher}]
                cards = builder.build_cards_from_snapshot(snapshot)
                scores = [cards["models"][mid]["domain_strengths_0_100"]
                          ["coding_bugfix"] for mid in entries]
                self.assertEqual(scores, expected)

    def test_builder_marks_data_without_changing_numeric_scores(self):
        import build_model_cards as builder

        snapshot = self.card_snapshot()
        winner, weakest = list(builder.TARGET_MODELS)[:2]
        for mid, bench, value in [
            (winner, "bughunt", 100), (weakest, "bughunt", 10),
            (weakest, "aa-mlcr-aa", 0), (winner, "aa-mlcr-aa", None),
        ]:
            snapshot["observations"].append({
                "variantId": mid + "@high", "benchmarkId": bench,
                "value": value,
            })
        cards = builder.build_cards_from_snapshot(snapshot)
        before = self.write("new-cards.json", cards)
        for mid, model in cards["models"].items():
            with self.subTest(model=mid):
                available = model.pop("domain_data_available", {})
                self.assertEqual(set(available), set(builder.DOMAINS))
                for strength in builder.DOMAINS:
                    measured = (
                        strength == "coding_bugfix"
                        and mid in (winner, weakest)
                    ) or (
                        strength == "long_context" and mid == weakest
                    )
                    self.assertIs(available[strength], measured)
                expected = dict.fromkeys(builder.DOMAINS, 0)
                if mid == winner:
                    expected["coding_bugfix"] = 100
                scores = model["domain_strengths_0_100"]
                self.assertEqual(scores, expected)
                self.assertTrue(all(type(v) in (int, float)
                                    for v in scores.values()))
        after = self.write("old-cards.json", cards)
        args = ["route", "--node", self.node, *self.route_quota()]
        self.assertEqual(self.cli(*args, "--cards", before),
                         self.cli(*args, "--cards", after))

    def test_quota_script_is_read_only(self):
        script = self.write("probe.mjs", """
import {writeFileSync} from 'node:fs';
writeFileSync("args", JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({now:"2026-01-01T05:00:00Z", pools:{}}));
""")
        self.cli("status", "--node", self.node, "--quota-script", script, code=2)
        self.assertEqual(json.loads((self.tmp / "args").read_text()), ["status", "--json", "--no-cache"])

    def test_each_required_setting(self):
        script = self.write("quota.mjs", f"console.log(JSON.stringify({json.dumps(quota())}))")
        load = self.write("load.mjs", 'console.log(JSON.stringify({hosts: []}))')
        full = dict(node=str(self.node), quota_script=str(script), load_script=str(load), cards=str(CARDS))
        for missing in full:
            settings = {k: v for k, v in full.items() if k != missing}
            flags = [arg for k, v in settings.items() for arg in ("--" + k.replace("_", "-"), v)]
            for args in [flags, ["--config", self.write("settings", settings)]]:
                with self.subTest(missing=missing, args=args):
                    self.cli("route", "--live-load", *args, code=1, error="--" + missing.replace("_", "-"))

    def test_direct_and_router_inputs(self):
        pred = self.write("prediction", {
            "owner": {"label": "unknown", "prob": 1}, "workload_flags": {},
            "task_strength": {"primary": "coding_bugfix", "probs": {"coding_bugfix": 1}},
            "difficulty_tier": {"label": "standard", "effective": "standard"},
            "host_placement": {"status": "withheld_uncertain"},
        })
        args = ["route", "--cards", CARDS, "--node", self.node, *self.route_quota()]
        direct = json.loads(self.cli(*args, "--strength", "coding_bugfix", "--tier", "standard"))
        routed = json.loads(self.cli(*args, "--router-json", pred))
        for key in ("selected_model", "selected_effort", "selected_lab"):
            self.assertEqual(direct[key], routed[key])
        self.cli(*args, "--router-json", pred, "--tier", "standard", code=1, error="--router-json")
        for flag in ("--bundle", "--prompt", "--eval-script", "--eval-python"):
            self.cli(*args, flag, "unused", code=1, error=flag)

    def test_no_cards_or_home(self):
        self.env = {"PATH": os.defpath}
        q = self.write("hot", quota("google"))
        args = ["--quota-json", q]
        self.cli("route", *args, code=1, error="build_model_cards.py --fetch")
        self.cli("status", *args)
        plan = json.loads(self.cli("candidates", "--threads", self.threads, *args))
        self.assertEqual(plan["moves"], [])
        self.cli("candidates", "--pressure-only", *args)
        self.cli("candidates", "--pressure-only", "--gate", *args)
        self.cli(*self.record, "--now", NOW)

    def test_gate_cannot_succeed_on_help_or_as_an_option_value(self):
        for args in (["--gate", "--help"], ["--help", "--gate"],
                     ["--pressure-only", "--gate", "-h"],
                     ["--pressure-only", "--default-environment", "--gate"]):
            with self.subTest(args=args):
                self.cli("candidates", *args, "--quota-json", self.quota,
                         code=1, shell=True, error="--gate")

    def test_planner_boundaries_and_preconditions(self):
        args = ["candidates", "--include-ordinary-chats", "--threads", self.threads,
                "--quota-json", self.quota, "--state", self.state, "--max-moves", "1"]
        row = dict(SAFE, threadId="chat", environmentId="env-1", status="idle", latestRunId="run-1",
                   model="gemini-4-neon", providerInstanceId="antigravity", updatedAt="2026-01-01T04:00:00Z")
        for emergency, before, boundary in [
            (False, "02:00:01", "02:00:00"),
            (True, "04:30:01", "04:30:00"),
            (False, "02:00:00.001", "02:00:00.000"),
            (True, "04:30:00.001", "04:30:00.000"),
        ]:
            data = quota("google")
            if emergency:
                data["pools"]["google"]["state"] = "exhausted"
            self.write("quota.json", data)
            for clock in (before, boundary):
                with self.subTest(emergency=emergency, last=clock):
                    history = {"env-1::chat": {"lastSwitchedAt": f"2026-01-01T{clock}Z"}}
                    self.write("state.json", {"history": history})
                    self.write("threads.json", [row, dict(row, threadId="second")])
                    result = json.loads(self.cli(*args))
                    move, = result["moves"]
                    skip, = result["skipped"]
                    self.assertEqual(move["emergency"], emergency)
                    self.assertEqual(move["expect"], {"latestRunId": "run-1",
                                                      "model": row["model"], "lab": "google"})
                    if clock == before:
                        self.assertEqual((skip["threadId"], skip["reason"]), ("chat", "cooldown"))
                    else:
                        self.assertEqual(move["threadId"], "chat")
                        self.assertEqual(skip["reason"], "max-moves-reached")
        self.write("quota.json", quota("google"))
        self.write("threads.json", [dict(row, updatedAt="2026-01-01T04:00:01Z")])
        self.assertEqual(json.loads(self.cli(*args))["skipped"][0]["reason"], "warm-cache-dwell")

    def plan(self, rows, *flags, data=None, opt_in=True, now=NOW):
        args = ["candidates", "--threads", self.write("rows", rows),
                "--quota-json", self.write("pools", data or quota("google")),
                "--now", now, *flags]
        if opt_in:
            args.append("--include-ordinary-chats")
        return json.loads(self.cli(*args))

    def test_negative_offset_at_idle_limit(self):
        for second, moves in [("00", 1), ("01", 0)]:
            with self.subTest(second=second):
                utc = self.plan([dict(CHAT | SAFE, updatedAt=f"2026-01-01T04:00:{second}Z")])
                local = self.plan([dict(CHAT | SAFE, updatedAt=f"2025-12-31T23:30:{second}-04:30")])
                self.assertEqual(local, utc)
                self.assertEqual(len(utc["moves"]), moves)
                self.assertEqual([s["reason"] for s in utc["skipped"]],
                                 [] if moves else ["warm-cache-dwell"])

    def test_fractional_idle_time(self):
        for updated, now, reason in [
            ("04:00:00.900Z", "05:00:00Z", "warm-cache-dwell"),
            ("05:00:00.001Z", "05:00:00Z", "future-timestamp"),
            ("04:00:00.9Z", "05:00:00.900Z", None),
            ("05:00:00.1209+01:00", "05:00:00.12Z", None),
        ]:
            with self.subTest(updated=updated):
                row = dict(CHAT | SAFE, updatedAt="2026-01-01T" + updated)
                result = self.plan([row], now="2026-01-01T" + now)
                self.assertEqual(len(result["moves"]), int(reason is None))
                self.assertEqual([s["reason"] for s in result["skipped"]],
                                 [reason] if reason else [])

    def test_record_fractional_order(self):
        later = "2026-01-01T05:00:00.120Z"
        self.cli(*self.record, "--now", later)
        self.cli(*self.record[:-4], "--from", "claude", "--to", "google",
                 "--now", "2026-01-01T05:00:00.119Z")
        entry = json.loads(self.state.read_text())["history"]["env-1::chat"]
        self.assertEqual(entry["lastSwitchedAt"], later)
        self.assertEqual(entry["lastFromLab"], "google")
        self.assertEqual(entry["lastToLab"], "claude")

    def test_record_refuses_symlink(self):
        target = self.tmp / "target"
        for exists in (False, True):
            with self.subTest(exists=exists):
                self.state.unlink(missing_ok=True)
                self.state.symlink_to(target)
                if exists:
                    target.write_bytes(b'{"history":{}}')
                self.cli(*self.record, "--now", NOW, code=1, error="symlink")
                self.assertEqual(self.state.readlink(), target)
                self.assertFalse((self.tmp / "state.json.lock").exists())
                self.assertEqual(target.exists(), exists)
                if exists:
                    self.assertEqual(target.read_bytes(), b'{"history":{}}')

        self.state.unlink()
        self.write("state.json", {"history": {}})
        lock = self.tmp / "state.json.lock"
        with lock.open("w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            with subprocess.Popen([self.binary, *self.record, "--now", NOW], env=self.env,
                                  stderr=subprocess.PIPE, text=True) as child:
                try:
                    # Opening this lock happens after the first path check.
                    deadline = time.monotonic() + 5
                    fds = Path(f"/proc/{child.pid}/fd")
                    while not any(fd.resolve() == lock for fd in fds.iterdir()):
                        self.assertIsNone(child.poll())
                        self.assertLess(time.monotonic(), deadline)
                        time.sleep(0.01)
                    self.state.unlink()
                    self.state.symlink_to(target)
                finally:
                    fcntl.flock(held, fcntl.LOCK_UN)
                _, error = child.communicate(timeout=5)
                self.assertEqual(child.returncode, 1, error)
                self.assertIn("symlink", error)
        self.assertEqual(self.state.readlink(), target)
        self.assertEqual(target.read_bytes(), b'{"history":{}}')

    def test_protected_ids(self):
        row = dict(CHAT | SAFE, threadId=" chat ",
                   environmentId=" env-1")
        pools = self.write("q", quota("google"))
        for wrapped in (False, True):
            def file(entries):
                data = {"protected": entries} if wrapped else entries
                return self.write("protected", data)

            for entry in [{}, {"threadId": None}, {"threadId": ""},
                          {"threadId": " \t"}]:
                with self.subTest(wrapped=wrapped, invalid=entry):
                    path = file([{"threadId": "other"}, entry])
                    self.cli("candidates", "--protected", path,
                             "--threads", self.write("rows", [row]),
                             "--quota-json", pools,
                             "--include-ordinary-chats", code=1,
                             error="--protected")
            for env, matched in [(None, True), ("env-1 ", True),
                                 ("env-2", False)]:
                with self.subTest(wrapped=wrapped, environment=env):
                    ref = {"threadId": "chat\t"}
                    if env:
                        ref["environmentId"] = env
                    plan = self.plan([row], "--protected", file([ref]))
                    self.assertEqual(bool(plan["moves"]), not matched)
                    reasons = [s["reason"] for s in plan["skipped"]]
                    expected = ["protected"] if matched else []
                    self.assertEqual(reasons, expected)

    def test_trimmed_history_key(self):
        self.cli(*self.record, "--now", NOW)
        row = dict(CHAT | SAFE, threadId=" chat ")
        plan = self.plan([row], "--state", self.state)
        self.assertEqual(plan["moves"], [])
        skip, = plan["skipped"]
        self.assertEqual(skip["reason"], "cooldown")
        self.assertEqual(skip["threadId"], "chat")

    def test_field_inventory(self):
        source = (ROOT / "candidates.blood").read_text() + (ROOT / "quota_state.blood").read_text()
        for kind, fields in FIELDS.items():
            if kind not in ("PullRequest", "HistoryKey"):
                body = source.split(f"struct {kind} {{", 1)[1].split("\n}", 1)[0]
                self.assertEqual(set(re.findall(r"^\s*(\w+):", body, re.M)), set(fields), kind)

    def probe_candidates(self, *args):
        result = subprocess.run([self.binary, "candidates", "--quota-json", self.quota, *args],
                                env=self.env, text=True, capture_output=True, timeout=10)
        self.assertIn(result.returncode, (0, 1, 2, 3), result.stderr)
        return result.returncode, json.loads(result.stdout) if result.stdout else {}

    def test_lost_facts(self):
        for gate in (0, 3, 2):
            for kind, fields in FIELDS.items():
                for field, fact in fields.items():
                    value, rule = fact.clear, fact.rule
                    garbled = -1 if type(value) is int else " "
                    for change in ("clear", "delete", "null", "type", "garble", "typo"):
                        if change == "clear" and (kind, field) != ("RawThreadRow", "threadId"):
                            continue
                        with self.subTest(gate=gate, kind=kind, field=field, change=change):
                            row = clear("RawThreadRow")
                            ref = clear("ProtectedRef")
                            entry = clear("ThreadSwitchHistory")
                            key = clear("HistoryKey")
                            source = clear("PoolState")
                            data = quota()
                            data["pools"]["google"] = source
                            if gate != 0:
                                source["sessionRemaining"] = 80
                            if gate == 2:
                                for pool in data["pools"].values():
                                    pool["state"] = "unknown"
                            state = {"history": {key["environment::thread"]: entry}}
                            target = {"RawThreadRow": row, "PullRequest": row["pullRequests"][0],
                                      "PoolState": source, "ProtectedRef": ref,
                                      "ThreadSwitchHistory": entry, "HistoryKey": key,
                                      "CandidateStateEnvelope": state}[kind]
                            if change == "delete":
                                del target[field]
                            elif change == "typo":
                                target[field + "x"] = target.pop(field)
                            elif change != "clear":
                                wrong_type = {} if isinstance(value, list) else [False]
                                target[field] = {"null": None, "type": wrong_type, "garble": garbled}[change]
                            if kind == "HistoryKey":
                                # JSON object names are always strings.
                                name = "env-1:chat" if change == "typo" else str(key.get(field, ""))
                                state = {"history": {name: entry}}
                            self.write("quota.json", data)
                            code, plan = self.probe_candidates(
                                "--include-ordinary-chats", "--threads", self.write("rows", [row]),
                                "--protected", self.write("refs", [ref]), "--state", self.write("state", state))
                            exit_code, pressure = self.probe_candidates("--pressure-only", "--gate")
                            if change == "clear":
                                self.assertEqual(exit_code, gate)
                                self.assertEqual(code, 2 if gate == 2 else 0)
                                self.assertEqual(len(plan["moves"]), int(gate == 0))
                            if gate:
                                self.assertNotEqual(exit_code, 0)
                            for result in (plan, pressure):
                                if gate:
                                    self.assertFalse(result.get("should_wake"))
                                for item in result.get("hot", []) + result.get("moves", []):
                                    self.assertFalse(item["emergency"])
                            required = rule == REQUIRED and change != "clear"
                            if change == "null" and "null" in fact.losses:
                                required = False  # explicit null is the clear value
                            self.assertLessEqual(len(plan.get("moves", [])), int(not gate and not required))

    def test_damaged_protections(self):
        for kind, fields in FIELDS.items():
            for field, fact in fields.items():
                if fact.block is ...:
                    continue
                with self.subTest(kind=kind, field=field):
                    self.check_blocker(kind, field, fact)

    def check_blocker(self, kind, field, fact):
        row = clear("RawThreadRow")
        ref = clear("ProtectedRef")
        state = {"history": {}}
        key = clear("HistoryKey")
        entry = clear("ThreadSwitchHistory")
        pools = quota("google")["pools"]
        del pools["openai"]  # Only one destination can allow a wake.
        destination = pools["claude"]
        if kind == "PoolState" and field == "pressureEstimated":
            # Only a lead depends on measured pressure. A session limit does not.
            pools["google"].update(sessionRemaining=80, quotaPressure=0.6)
        # For matching guards, hold the other side of the match fixed.
        if kind == "RawThreadRow" and field == "environmentId":
            ref.update(threadId="chat", environmentId="env-2")
        if kind == "ProtectedRef" and field == "environmentId":
            ref["threadId"] = "chat"
            row["environmentId"] = "env-2"
        if kind == "HistoryKey":
            row["threadId"] = "target"
            entry["lastSwitchedAt"] = NOW
        if kind == "ThreadSwitchHistory":
            state["history"]["env-1::chat"] = entry
        target = {"RawThreadRow": row, "PullRequest": row["pullRequests"][0],
                  "PoolState": destination, "ProtectedRef": ref,
                  "ThreadSwitchHistory": entry, "HistoryKey": key,
                  "CandidateStateEnvelope": state}[kind]

        clear_value = target.get(field, fact.clear)
        changes = {"clear": clear_value, "block": fact.block, "delete": ..., "typo": ...,
                   "null": None, "type": {} if isinstance(fact.block, list) else [False],
                   "blank": "  ", "negative": -1}
        if isinstance(fact.block, str):
            text = fact.block
            changes.update(changed="x" + text[1:], added="x" + text, reversed=text[::-1])
        losses = set()
        for change, value in changes.items():
            target.pop(field + "x", None)
            if value is ...:
                target.pop(field, None)
                if change == "typo":
                    target[field + "x"] = fact.block
            else:
                target[field] = value
            if kind == "HistoryKey":
                # JSON keys must be strings. A malformed separator is invalid.
                name = "env-1:target" if change == "typo" else str(key.get(field, ""))
                state["history"] = {name: entry}
            self.write("quota.json", {"now": NOW, "pools": pools})
            code, plan = self.probe_candidates(
                "--include-ordinary-chats", "--threads", self.write("rows", [row]),
                "--protected", self.write("refs", [ref]), "--state", self.write("state", state))
            moves = plan.get("moves", [])
            if change == "clear":
                self.assertEqual(len(moves), 1)
            elif change == "block":
                self.assertEqual(code, 1 if field == "lab" else 0)
                self.assertEqual(moves, [])
            elif moves:
                losses.add(change)
            # Chat eligibility cannot suppress a pool wake. For a pool
            # blocker, check both the plan and the independent gate.
            results = [plan]
            if kind == "PoolState":
                gate, pressure = self.probe_candidates("--pressure-only", "--gate")
                results.append(pressure)
                expected = change == "clear" or change in fact.losses
                self.assertEqual(gate == 0, expected, change)
                for result in results:
                    self.assertEqual(bool(result.get("should_wake")), expected, change)
            for result in results:
                for item in result.get("hot", []) + result.get("moves", []):
                    # An intact hold already marks the destination as blocked.
                    if field == "hold" and change == "block" and item.get("lab") == "claude":
                        continue
                    self.assertFalse(item["emergency"], change)
        self.assertEqual(losses, set(fact.losses))

    def test_paths_cover_runtime_imports(self):
        workflow = (ROOT.parent / ".github/workflows/ci.yml").read_text()
        patterns = re.search(r"([^\s]+)\)\s+cli=true", workflow).group(1).split("|")
        pending = [ROOT.parent / path for file in (ROOT / "tests").glob("*.*")
                   if file.suffix in (".mjs", ".py")
                   for path in re.findall(r"runtime/[\w./-]+\.mjs", file.read_text())]
        seen = set()
        while pending:
            file = pending.pop().resolve()
            if file in seen:
                continue
            seen.add(file)
            pending.extend(file.parent / name for name in
                           re.findall(r"""['"](\.{1,2}/[^'"]+\.mjs)['"]""", file.read_text()))
        self.assertTrue(seen)
        for file in seen:
            path = file.relative_to(ROOT.parent).as_posix()
            self.assertTrue(any(fnmatchcase(path, p) for p in patterns), path)
        for file in (ROOT.parent / "native").rglob("*"):
            self.assertFalse(any(fnmatchcase(file.relative_to(ROOT.parent).as_posix(), p)
                                 for p in patterns), file)

    def test_node_environment(self):
        keys = ["NODE_OPTIONS", "NODE_COMPILE_CACHE", "NODE_V8_COVERAGE", "NODE_REDIRECT_WARNINGS"]
        self.env.update(dict.fromkeys(keys, str(self.tmp / "output")))
        self.env.update(NODE_OPTIONS="--no-warnings", NODE_OPTIONS_EXTRA="keep=me")
        probe = self.write("probe.mjs", """
import {writeFileSync} from 'node:fs';
writeFileSync("env", JSON.stringify(process.env));
console.log(JSON.stringify({now:"2026-01-01T05:00:00Z", pools:{}}));
""")
        self.cli("status", "--node", self.node, "--quota-script", probe, code=2)
        env = json.loads((self.tmp / "env").read_text())
        self.assertEqual(set(keys).intersection(env), set())
        for key in ("HOME", "PATH", "NODE_OPTIONS_EXTRA"):
            self.assertEqual(env[key], self.env[key])

    def test_missing_state(self):
        args = ["candidates", "--threads", self.threads, "--quota-json", self.quota]
        expected = self.cli(*args)
        message = f'Missing --state file {self.state}. For a new history create it with {{"history":{{}}}}'
        self.cli(*args, "--state", self.state, code=1, error=message)
        for flags in ([], ["--gate"]):
            with self.subTest(flags=flags):
                self.cli("candidates", "--pressure-only", *flags, "--quota-json",
                         self.quota, "--state", self.state, code=1, error=message)
        self.assertFalse(self.state.exists())
        self.write("state.json", {"history": {}})
        self.assertEqual(self.cli(*args, "--state", self.state), expected)

    def test_history_keys(self):
        for key in ("", "chat", "::chat", "env::", " env::chat", "env::chat ", "env ::chat", "env:: chat"):
            for action in (self.record + ["--now", NOW],
                           ["candidates", "--threads", self.threads, "--state", self.state,
                            "--quota-json", self.quota]):
                with self.subTest(key=key, action=action[1]):
                    self.write("state.json", {"history": {key: {}}})
                    before = self.state.read_bytes()
                    self.cli(*action, code=1, error="--state")
                    self.assertEqual(self.state.read_bytes(), before)
        self.write("state.json", {"history": {}})
        before = self.state.read_bytes()
        self.cli(*self.record[:5], "env ::alias", *self.record[6:], "--now", NOW, code=1, error="--state")
        self.assertEqual(self.state.read_bytes(), before)
        self.write("state.json", {"history": {"env-1::chat::more": {"lastSwitchedAt": NOW}}})
        skip, = self.plan([dict(CHAT | SAFE, threadId="chat::more")], "--state", self.state)["skipped"]
        self.assertEqual(skip["reason"], "cooldown")
        self.cli(*self.record, "--now", NOW)

    def test_record_lock(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as folder:
            state = Path(folder) / "history"
            lock = state.with_suffix(".lock")
            args = [*self.record[:3], state, *self.record[4:], "--now", NOW]
            with lock.open("w") as held:
                fcntl.flock(held, fcntl.LOCK_SH)
                with subprocess.Popen([self.binary, *args], env=self.env, stdout=subprocess.PIPE) as child:
                    try:
                        with self.assertRaises(subprocess.TimeoutExpired):
                            child.wait(timeout=0.25)
                        self.assertFalse(state.exists())
                    finally:
                        fcntl.flock(held, fcntl.LOCK_UN)
                    self.assertEqual(child.wait(timeout=5), 0)
            before = state.read_bytes()
            lock.unlink()
            lock.symlink_to(state)
            self.cli(*args, code=1, error="lock")
            self.assertEqual(state.read_bytes(), before)

    def test_default_cap_and_stale_gate(self):
        rows = [dict(CHAT | SAFE, threadId=str(i)) for i in range(3)]
        plan = self.plan(rows)
        self.assertEqual(len(plan["moves"]), 2)
        self.assertEqual(plan["skipped"][0]["reason"], "max-moves-reached")
        data = quota("google")
        for pool in data["pools"].values():
            pool["stale"] = True
        self.cli("candidates", "--pressure-only", "--gate", "--quota-json", self.write("q", data), code=2)

    def test_unidentified_provider(self):
        for provider in (None, {}, "", "renamed", "codex"):
            with self.subTest(provider=provider):
                row = dict(CHAT | SAFE, providerInstanceId=provider)
                skip, = self.plan([row])["skipped"]
                self.assertEqual(skip["reason"], "unknown-current-lab")

    def test_incomplete_links(self):
        clear = LINK
        for change in [
            {"pullRequestCount": 1}, {"pullRequests": []}, {"pullRequests": [clear]},
            {"pullRequestCount": 1, "pullRequests": [clear, dict(clear, number=8)]},
            {"pullRequestCount": 2, "pullRequests": [clear]},
            {"pullRequestCount": 1, "pullRequests": [{}]},
            {"pullRequestCount": 0, "openPullRequestCount": 1},
            {"pullRequestCount": 1, "openPullRequestCount": 2, "pullRequests": [clear]},
            {"openPullRequestCount": 1},
            *[{field: bad} for field in ("pullRequestCount", "openPullRequestCount")
              for bad in (None, False, -1, 0.5, "0", {})],
        ]:
            with self.subTest(change=change):
                skip, = self.plan([CHAT | SAFE | change])["skipped"]
                self.assertEqual((skip["reason"], skip["missing_fields"]),
                                 ("missing-safety-fields", ["pullRequests"]))
        for change in [{}, {"pullRequestCount": 0}, {"pullRequestCount": 0, "pullRequests": []}]:
            self.assertEqual(len(self.plan([CHAT | SAFE | change])["moves"]), 1)

    def test_thread_inputs(self):
        listing = {k: v for k, v in CHAT.items() if k != "environmentId"}
        read = dict(listing, activeRunId=None, pendingRequestCount=0)
        closed = [dict(LINK, number=n, state="closed") for n in range(1, 4)]
        opened = [dict(LINK, number=n, state="open") for n in range(1, 15)]
        for raw, reason, complete, movable in [
            ({"threads": [listing]}, "missing-safety-fields", {}, True),
            ({"thread": read}, "missing-safety-fields", {}, True),
            ({"thread": dict(read, **SAFE, pullRequestCount=3)}, "missing-safety-fields",
             {"pullRequests": closed, "pullRequestCount": 3}, True),
            ({"thread": dict(read, **SAFE, pullRequestCount=14, openPullRequestCount=14,
                             pullRequests=opened[:5])}, "missing-safety-fields",
             {"pullRequests": opened, "pullRequestCount": 14}, True),
            ({"thread": dict(read, **SAFE, pullRequestCount=2,
                             pullRequests=[closed[0], dict(closed[1], watching=True)])},
             "busy-queued-or-watched", {}, False),
            ({"thread": dict(read, **SAFE, delegatedFrom={"environmentId": "elsewhere", "threadId": "parent"})},
             "subagent-or-child", {}, False),
            ({"thread": dict(read, **SAFE, movedTo={"environmentId": "elsewhere", "threadId": "next"})},
             "inactive", {}, False),
        ]:
            with self.subTest(raw=raw):
                flags = ("--default-environment", "env-1")
                plan = self.plan(raw, *flags)
                self.assertEqual(plan["moves"], [])
                self.assertEqual(plan["skipped"][0]["reason"], reason)
                row = raw.get("thread", listing) | SAFE | complete
                self.assertEqual(bool(self.plan([row], *flags)["moves"]), movable)

    def test_incomplete_pools_are_unknown(self):
        for field in POOL_DEFAULTS:
            with self.subTest(field=field):
                data = quota("google")
                del data["pools"]["google"][field]
                self.assertEqual(self.plan([CHAT | SAFE], data=data)["hot"], [])
                for pool in data["pools"].values():
                    pool.pop(field, None)
                path = self.write("q", data)
                for args in [("candidates", "--pressure-only", "--gate"),
                             ("candidates", "--threads", self.threads),
                             ("status",), ("route", "--cards", CARDS)]:
                    with self.subTest(command=args):
                        self.cli(*args, "--quota-json", path, code=2)

    def test_pool_inputs(self):
        for change in [
            *[{"state": word} for word in ("blocked", "hold", "unavailable", "OK", " ok ", "other")],
            {"hold": ""}, {"hold": "2026-01-01T04:00:00"}, {"quotaPressure": -1},
            *[{field: n} for field in ("remaining", "sessionRemaining") for n in (-1, 101)],
        ]:
            with self.subTest(change=change):
                data = quota("google")
                data["pools"]["google"].update(change)
                self.assertEqual(self.plan([CHAT | SAFE], data=data)["hot"], [])
                data["pools"] = {"google": data["pools"]["google"]}
                path = self.write("q", data)
                self.cli("candidates", "--pressure-only", "--gate", "--quota-json", path, code=2)
                self.cli("route", "--cards", CARDS, "--quota-json", path, code=2)
        for state in ("exhausted", "reserve", "throttled", "unknown", "behind", "ok"):
            with self.subTest(state=state):
                pool = dict(quota()["pools"]["google"], state=state)
                path = self.write("q", {"now": NOW, "pools": {"google": pool}})
                self.cli("route", "--cards", CARDS, "--quota-json", path,
                         code=0 if state in ("behind", "ok") else 2)
        for count in (0, None):
            data = quota()
            pool = data["pools"]["google"]
            if count is None:
                del pool["viableAccounts"]
            else:
                pool["viableAccounts"] = count
            self.assertEqual(self.plan([CHAT | SAFE], data=data)["hot"], [])
            pool["sessionRemaining"] = 10
            move, = self.plan([CHAT | SAFE], data=data)["moves"]
            self.assertFalse(move["emergency"])
            pool["sessionRemaining"] = 80
            data["pools"]["claude"]["sessionRemaining"] = 10
            del data["pools"]["openai"]
            self.assertFalse(self.plan([], data=data)["should_wake"])
            data["pools"] = {"google": pool}
            self.cli("route", "--cards", CARDS, "--quota-json", self.write("q", data), code=2)

    def test_degraded_source(self):
        for change, reason in [
            ({"state": "exhausted"}, "pool-blocked-exhausted"),
            ({"sessionRemaining": 10}, "session-5h-below-threshold"),
            ({"state": "behind", "quotaPressure": 0.5}, "pressure-lead-gap"),
        ]:
            with self.subTest(reason=reason):
                data = quota()
                data["pools"]["google"].update(change, degraded=True)
                plan = self.plan([CHAT | SAFE], data=data)
                self.assertEqual(plan["moves"], [])
                path = self.write("q", data)
                gate = json.loads(self.cli("candidates", "--pressure-only", "--gate", "--quota-json", path, code=3))
                status = json.loads(self.cli("status", "--quota-json", path))
                for result in (gate, status, plan):
                    self.assertFalse(result["should_wake"])
                    hot, = result["hot"]
                    self.assertEqual(hot["reason"], reason)
                    self.assertFalse(hot["emergency"])
                    self.assertEqual(hot["allowed_destinations"], [])
                    self.assertEqual(hot["no_destination_reason"], "source-partly-unread")

    def test_planner_single_destination_under_load(self):
        # The load penalty eventually pushes the score below -1000.
        data = quota("google")
        del data["pools"]["openai"]
        rows = [dict(CHAT | SAFE, threadId=str(i)) for i in range(7000)]
        plan = self.plan(rows, "--max-moves", str(len(rows)), data=data)
        self.assertEqual(len(plan["moves"]), len(rows))

    def test_planner_history_and_handoff(self):
        for origin in ("row", "history"):
            with self.subTest(origin=origin):
                row = CHAT | SAFE
                entry = {"lastSwitchedAt": "2026-01-01T01:00:00Z"}
                if origin == "row":
                    row["seenLabs"] = ["openai"]
                else:
                    entry["seenLabs"] = ["openai"]
                self.write("state.json", {"history": {"env-1::chat": entry}})
                plan = self.plan([row], "--state", self.state)
                move, = plan["moves"]
                self.assertEqual((move["to_lab"], move["handoff"]),
                                 ("openai", "delta"))

        self.write("state.json", {"history": {"env-1::chat": {"lastSwitchedAt": "bad"}}})
        plan = self.plan([CHAT | SAFE], "--state", self.state)
        skip, = plan["skipped"]
        self.assertEqual(skip["reason"], "corrupt-cooldown-timestamp")

    def test_planner_thread_ids(self):
        for prefix, kind, child in [
            ("thread", "delegated-task", True),
            ("thread", "example", False),
            ("sample", "delegated-task", False),
        ]:
            with self.subTest(prefix=prefix, kind=kind):
                row = dict(CHAT | SAFE, threadId=f"{prefix}:{kind}:example")
                plan = self.plan([row])
                self.assertEqual(len(plan["moves"]), 0 if child else 1)
                self.assertEqual([s["reason"] for s in plan["skipped"]],
                                 ["subagent-or-child"] if child else [])

    def test_planner_empty_id_does_not_count_as_duplicate(self):
        # Both rows would otherwise have the key env-1::alias::.
        invalid = dict(CHAT | SAFE, environmentId="env-1::alias", threadId="")
        valid = dict(CHAT | SAFE, threadId="alias::")
        plan = self.plan([invalid, valid])
        self.assertEqual([m["threadId"] for m in plan["moves"]], ["alias::"])
        self.assertEqual([s["reason"] for s in plan["skipped"]], ["invalid-row"])

    def test_planner_guards(self):
        row = CHAT | SAFE
        child = "subagent-or-child"
        cases = [
            ([dict(row, threadId="")], "invalid-row"),
            ([dict(row, status="")], "invalid-row"),
            ([dict(row, environmentId="")], "missing-environment-id"),
            ([dict(row, model="gpt-6.3-astra", providerInstanceId="codex")], "current-pool-healthy"),
            ([dict(row, parentThreadId="parent")], child),
            ([dict(row, relationshipToParent="fork")], child),
            ([row, row], "duplicate-thread"),
            ([dict(row, environmentId="env-1::alias"),
              dict(row, threadId="alias::chat")], "duplicate-thread"),
            ([row, dict(row, threadId=" chat ")], "duplicate-thread"),
            ([row, dict(row, environmentId="env-2")],
             "duplicate-thread"),
            *[([row | {flag: True}], "inactive")
              for flag in ("settled", "archived", "snoozed")],
            ([row], "no-healthy-destination"),
        ]
        for rows, reason in cases:
            with self.subTest(rows=rows, reason=reason):
                data = quota("google")
                if reason == "no-healthy-destination":
                    data["pools"]["claude"]["remaining"] = 5
                    data["pools"]["openai"]["remaining"] = 4
                plan = self.plan(rows, data=data)
                self.assertEqual(plan["moves"], [])
                reasons = [s["reason"] for s in plan["skipped"]]
                self.assertEqual(reasons, [reason] * len(rows))

    def test_required_facts(self):
        for names in [list(SAFETY_FIELDS), *([field] for field in SAFETY_FIELDS)]:
            with self.subTest(missing=names):
                row = CHAT | {k: v for k, v in SAFETY_FIELDS.items() if k not in names}
                result = self.plan([row, dict(row | SAFE, threadId="complete")])
                self.assertEqual([m["threadId"] for m in result["moves"]], ["complete"])
                skip, = result["skipped"]
                self.assertEqual(skip["reason"], "missing-safety-fields")
                self.assertEqual(skip["missing_fields"], names)

    def test_invalid_facts_are_local_to_one_row(self):
        complete = dict(CHAT | SAFE, parentThreadId=None, relationshipToParent=None,
                        settledAt=None, snoozedUntil=None)
        for field in [*SAFETY_FIELDS, "pinned", "pendingBackgroundTasks", "blockedOnThreadWait",
                      "pinnedModel", "readOnly", "waitingForInput", "archivedAt"]:
            invalid = [None, {}, []] if field == "archivedAt" else [None, "false", {}]
            if field in ("latestRunId", "title"):
                invalid = [None, "", "  ", False, -1, {}, []]
            if field in ("settledAt", "snoozedUntil"):
                continue  # Both accept null and use the typed timestamp decoder.
            if field == "activeRunId":
                invalid = [False, {}, -1]
            if field in ("queuedRunCount", "pendingRequestCount"):
                invalid.extend([-1, False])
            for value in invalid:
                with self.subTest(field=field, value=value):
                    result = self.plan([dict(complete, **{field: value}),
                                        dict(complete, threadId="good")])
                    self.assertEqual([m["threadId"] for m in result["moves"]], ["good"])
                    skip, = result["skipped"]
                    self.assertEqual(skip["reason"], "missing-safety-fields")
                    self.assertEqual(skip["missing_fields"], [field])

    def test_missing_fields_have_last_priority(self):
        busy = "busy-queued-or-watched"
        for field, value, reason in [
            ("readOnly", True, "inactive"), ("waitingForInput", True, busy),
            ("delegatedFrom", False, "subagent-or-child"), ("movedTo", {}, "inactive"),
            ("queuedRunCount", 1, busy), ("pendingRequestCount", 1, busy),
            ("activeRunId", "running", busy), ("blockedOnThreadWait", True, busy),
            ("pendingBackgroundTasks", [{"taskId": "job"}], busy),
            ("pinned", True, "pinned"), ("pinnedModel", True, "pinned"),
            ("scheduled", True, "protected"), ("title", "[CMD] Notes", "protected"),
            ("status", "running", busy),
            ("model", "custom", "explicit-model-pinned"),
        ]:
            with self.subTest(field=field):
                skip, = self.plan([CHAT | {field: value}])["skipped"]
                self.assertEqual(skip["reason"], reason)
                self.assertFalse(skip.get("missing_fields"))
        data = quota("google")
        for lab in ("claude", "openai"):
            data["pools"][lab]["degraded"] = True
        skip, = self.plan([CHAT], data=data)["skipped"]
        self.assertEqual(skip["reason"], "no-healthy-destination")

    def test_missing_fields_do_not_use_slots_or_change_spread(self):
        rows = [dict(CHAT, threadId=f"unknown-{i}") for i in range(3)]
        good = [dict(CHAT | SAFE, threadId=f"ready-{i}") for i in range(2)]
        result = self.plan(rows + good)
        self.assertEqual(result["moves"], self.plan(good)["moves"])
        self.assertEqual([m["to_lab"] for m in result["moves"]], ["claude", "openai"])
        self.assertEqual([s["missing_fields"] for s in result["skipped"]], [list(SAFETY_FIELDS)] * 3)

    def test_emergency_idle_floor(self):
        data = quota()
        data["pools"]["google"]["state"] = "exhausted"
        for stamp, reason in [("", "unknown-idle-age"), ("invalid", "unknown-idle-age"),
                              ("2026-01-01T05:01:00Z", "future-timestamp"),
                              ("2026-01-01T04:01:00Z", "warm-cache-dwell")]:
            with self.subTest(stamp=stamp):
                row = CHAT | SAFE
                if stamp:
                    row["updatedAt"] = stamp
                else:
                    del row["updatedAt"]
                result = self.plan([row, dict(CHAT | SAFE, threadId="boundary")], data=data)
                self.assertEqual([m["threadId"] for m in result["moves"]], ["boundary"])
                self.assertEqual(result["skipped"][0]["reason"], reason)
        for value in ("0", "59"):
            self.cli("candidates", "--threads", self.threads, "--quota-json", self.quota,
                     "--min-idle-mins", value, code=1, error="--min-idle-mins")
        skip, = self.plan([CHAT | SAFE], "--min-idle-mins", "61", data=data)["skipped"]
        self.assertEqual(skip["reason"], "warm-cache-dwell")

    def test_managed_roles(self):
        for opt_in in (False, True):
            for role in (" AxStack-Owner ", " AxStack-DRIVER ", "owner", "driver",
                         "commander", "owenr", "  ", 7, {}, False, []):
                with self.subTest(role=role, opt_in=opt_in):
                    rows = [dict(CHAT | SAFE, role=role, threadId="managed"), CHAT | SAFE]
                    result = self.plan(rows, opt_in=opt_in)
                    self.assertEqual([m["threadId"] for m in result["moves"]],
                                     ["chat"] if opt_in else [])
                    self.assertEqual([s["reason"] for s in result["skipped"]],
                                     ["protected"] + ([] if opt_in else ["ordinary-chat-opt-in-required"]))
        for role in (None, ""):
            with self.subTest(role=role):
                self.assertEqual(len(self.plan([dict(CHAT | SAFE, role=role)])["moves"]), 1)

    def test_protected_title_tags(self):
        tags = ("CPT YK LKT VOA INS SCT ELD CRW CMD VCT DVR SQ "
                "REV RVW CNL JOB WRK RES SUB AUD").split()
        for tag in tags:
            for lead in ("", "Sketch "):
                with self.subTest(tag=tag, lead=lead):
                    row = dict(CHAT | SAFE, title=f"{lead}[{tag}] Notes")
                    plan = self.plan([row])
                    self.assertEqual(plan["moves"], [])
                    self.assertEqual([s["reason"] for s in plan["skipped"]], ["protected"])

    def test_title_tag_boundaries(self):
        for title in ("[cpt] Notes", "  [dVr] Notes", "Notes [CPT]", "\t[CMD]",
                      "🪁[cMd]Sketch", "\u00a0[CMD]", "\u3000[CMD]", "\u200b[CMD]",
                      '"[CMD]"', "[[CMD]]", "Sketch[CMD]book", "What does [CMD] mean?"):
            with self.subTest(title=title):
                plan = self.plan([dict(CHAT | SAFE, title=title)])
                self.assertEqual(plan["moves"], [])
                self.assertEqual([s["reason"] for s in plan["skipped"]], ["protected"])
        for title in ("Sketchbook", "[ CMD ]", "[CMD", "CMD:", "[C\u200bMD]"):
            with self.subTest(title=title):
                plan = self.plan([dict(CHAT | SAFE, title=title)])
                self.assertEqual([m["threadId"] for m in plan["moves"]], ["chat"])
                self.assertEqual(plan["skipped"], [])

    def test_protected_id_survives_rename(self):
        refs = self.write("refs", [{"threadId": "chat"}])
        for title in ("Sketchbook", "Kite patterns"):
            with self.subTest(title=title):
                row = dict(CHAT | SAFE, title=title)
                plan = self.plan([row], "--protected", refs)
                self.assertEqual(plan["moves"], [])
                self.assertEqual([s["reason"] for s in plan["skipped"]], ["protected"])

    def test_pull_request_identities(self):
        row = dict(CHAT | SAFE, pullRequestCount=2)
        for other in (dict(LINK, host="other.example"), dict(LINK, repository="org/other"),
                      dict(LINK, number=8)):
            with self.subTest(other=other):
                plan = self.plan([dict(row, pullRequests=[LINK, other])])
                self.assertEqual(len(plan["moves"]), 1)

        invalid = [LINK, dict(LINK, host="FORGE.example"), dict(LINK, repository="Org/Project"),
                   dict(LINK, host=" forge.example ", repository=" org/project ")]
        for field in ("host", "repository", "number"):
            invalid.append({k: v for k, v in LINK.items() if k != field})
            for value in (None, "", " ", False, [], {}):
                invalid.append(LINK | {field: value})
        invalid.extend(dict(LINK, number=n) for n in (0, -1, "7", True, 1.5))
        for other in invalid:
            with self.subTest(other=other):
                plan = self.plan([dict(row, pullRequests=[LINK, other])])
                self.assertEqual(plan["moves"], [])
                skip, = plan["skipped"]
                self.assertEqual((skip["reason"], skip["missing_fields"]),
                                 ("missing-safety-fields", ["pullRequests"]))

    def test_pull_request_watches(self):
        clear = LINK
        for requests, reason in [
            ([clear, {"watching": True}], "busy-queued-or-watched"),
            ([{}, {"watching": True}], "busy-queued-or-watched"),
            ([clear, clear, {"watching": True}], "busy-queued-or-watched"),
            ([clear, dict(clear, watching=True)], "busy-queued-or-watched"),
            *[(value, "missing-safety-fields") for value in
              (None, {}, [{}], [None], [dict(clear, watching=None)], [dict(clear, watching=1)])],
        ]:
            with self.subTest(requests=requests):
                row = CHAT | SAFE
                del row["environmentId"]
                result = self.plan({"threads": [dict(row, pullRequests=requests),
                                                dict(row, threadId="clear", pullRequestCount=1, pullRequests=[clear])]},
                                   "--default-environment", "env-1")
                self.assertEqual([m["threadId"] for m in result["moves"]], ["clear"])
                skip, = result["skipped"]
                self.assertEqual(skip["reason"], reason)
                if reason == "missing-safety-fields":
                    self.assertEqual(skip["missing_fields"], ["pullRequests"])

    def test_guard_hot_sources(self):
        for change in [
            {"hold": "2026-01-02T00:00:00Z"},
            *[{"state": state} for state in
              ("exhausted", "reserve", "throttled")],
        ]:
            with self.subTest(change=change):
                data = quota()
                data["pools"]["google"].update(change)
                move, = self.plan([CHAT | SAFE], data=data)["moves"]
                self.assertTrue(move["emergency"])

        for change in [{"state": ""}, {"state": "unknown"}, {"stale": True},
                       {"historicalBlock": True}]:
            with self.subTest(change=change):
                data = quota("google")
                data["pools"]["google"].update(change)
                plan = self.plan([CHAT | SAFE], data=data)
                self.assertEqual(plan["hot"], [])
                self.assertEqual(plan["skipped"], [])
                self.assertEqual(plan["moves"], [])

    def test_guard_destination_health(self):
        for change in [
            {"hold": "2026-01-02T00:00:00Z"}, {"stale": True}, {"historicalBlock": True},
            {"state": "hold"}, {"state": "OK"}, {"viableAccounts": 0}, {"quotaPressure": None},
            {"remaining": None}, {"sessionRemaining": 24},
        ]:
            with self.subTest(change=change):
                data = quota("google")
                data["pools"]["claude"].update(change)
                data["pools"]["openai"]["sessionRemaining"] = 25
                plan = self.plan([CHAT | SAFE], data=data)
                source = next(h for h in plan["hot"] if h["lab"] == "google")
                self.assertEqual(source["allowed_destinations"], ["openai"])
                move, = plan["moves"]
                self.assertEqual(move["to_lab"], "openai")

    def test_guard_destination_selection(self):
        data = quota()
        del data["pools"]["claude"]
        plan = self.plan([CHAT | SAFE], "--threshold", "0", data=data)
        self.assertEqual([h["allowed_destinations"] for h in plan["hot"]],
                         [["google"], ["openai"]])

        data = quota("google")
        data["pools"]["openai"]["quotaPressure"] = 2
        plan = self.plan([CHAT | SAFE], "--exclude-destination", "openai", data=data)
        self.assertEqual([h["allowed_destinations"] for h in plan["hot"]],
                         [[], ["claude"]])
        self.assertTrue(plan["should_wake"])

    def test_destination_exclusions(self):
        flag = "--exclude-destination"
        result = self.plan([CHAT | SAFE], flag, "google", flag, "claude")
        self.assertEqual([m["to_lab"] for m in result["moves"]], ["openai"])
        for value in ("", "invented"):
            self.cli("candidates", "--pressure-only", "--quota-json", self.quota,
                     flag, value, code=1, error=flag)
        self.cli(*self.record, "--now", NOW, flag, "google", code=1, error=flag)
        self.assertFalse(self.state.exists())

    def test_gate_requires_a_relative_lead(self):
        data = quota()
        del data["pools"]["openai"]
        data["pools"]["google"]["quotaPressure"] = 0.70
        for pressure, code in [(1.00, 0), (0.97, 3)]:
            with self.subTest(pressure=pressure):
                data["pools"]["claude"]["quotaPressure"] = pressure
                self.cli("candidates", "--pressure-only", "--gate",
                         "--quota-json", self.write("q", data), code=code)

    def test_estimated_pressure_leads(self):
        lead = "pressure-lead-gap"
        estimate = "pressure-estimated"
        for source, estimated, excluded, destinations, reason, unavailable in [
            ({}, (), (), ["claude", "openai"], lead, None),
            ({"pressureEstimated": True}, (), (), [], lead, estimate),
            ({}, ("claude", "openai"), (), [], lead, estimate),
            ({"pressureEstimated": True}, ("claude", "openai"), (), [], lead, estimate),
            ({}, ("claude",), (), ["openai"], lead, None),
            ({}, ("claude",), ("openai",), [], lead, estimate),
            ({}, ("claude",), ("claude", "openai"), [], lead, "all-destinations-excluded"),
            ({"degraded": True}, ("claude", "openai"), (), [], lead, "source-partly-unread"),
            ({"state": "exhausted", "pressureEstimated": True}, ("claude",), ("openai",),
             ["claude"], "pool-blocked-exhausted", None),
            ({"sessionRemaining": 10, "pressureEstimated": True}, ("claude",), ("openai",),
             ["claude"], "session-5h-below-threshold", None),
        ]:
            with self.subTest(source=source, estimated=estimated, excluded=excluded):
                data = quota()
                for lab, pool in data["pools"].items():
                    pool["pressureEstimated"] = lab in estimated
                data["pools"]["google"].update(source, quotaPressure=0.6)
                flags = [x for lab in excluded for x in ("--exclude-destination", lab)]
                plan = self.plan([CHAT | SAFE], *flags, data=data)
                gate = json.loads(self.cli("candidates", "--pressure-only", "--gate", *flags,
                                           "--quota-json", self.write("q", data), code=0 if destinations else 3))
                self.assertEqual(gate["hot"], plan["hot"])
                self.assertIs(gate["should_wake"], bool(destinations))
                self.assertIs(plan["should_wake"], bool(destinations))
                self.assertEqual(len(plan["moves"]), int(bool(destinations)))
                if destinations:
                    self.assertIn(plan["moves"][0]["to_lab"], destinations)
                hot, = plan["hot"]
                self.assertEqual(hot["reason"], reason)
                self.assertEqual(hot["allowed_destinations"], destinations)
                self.assertEqual(hot["no_destination_reason"], unavailable)

    def test_destination_pressure_floor(self):
        data = quota("google")
        del data["pools"]["openai"]
        for pressure, eligible in [(0.5999, False), (0.60, True), (0.6001, True)]:
            with self.subTest(pressure=pressure):
                data["pools"]["claude"]["quotaPressure"] = pressure
                gate = json.loads(self.cli("candidates", "--pressure-only", "--gate",
                                           "--quota-json", self.write("q", data), code=0 if eligible else 3))
                plan = self.plan([CHAT | SAFE], data=data)
                self.assertEqual(gate["hot"], plan["hot"])
                hot, = gate["hot"]
                self.assertEqual(hot["reason"], "session-5h-below-threshold")
                self.assertIs(gate["should_wake"], eligible)
                self.assertIs(plan["should_wake"], eligible)
                expected = ["claude"] if eligible else []
                self.assertEqual(hot["allowed_destinations"], expected)
                self.assertEqual([m["to_lab"] for m in plan["moves"]], expected)

    def test_destination_gate_matches_plan(self):
        for shape, excluded, destinations in [
            ("blocked", (), ["claude", "openai"]),
            ("blocked", ("claude",), ["openai"]),
            ("blocked", ("openai", "claude"), []),
            ("degraded", (), []), ("below-floor", (), []),
            ("session", (), ["claude", "openai"]),
            ("lead", (), ["claude"]), ("lead", ("claude",), []),
        ]:
            with self.subTest(shape=shape, excluded=excluded):
                data = quota("google" if shape == "session" else None)
                pools = data["pools"]
                if shape == "lead":
                    pools["google"]["quotaPressure"] = 0.75
                    pools["claude"]["quotaPressure"] = 1.25
                elif shape != "session":
                    pools["google"]["state"] = "exhausted"
                for lab in ("claude", "openai"):
                    if shape == "degraded":
                        pools[lab]["degraded"] = True
                    if shape == "below-floor":
                        pools[lab]["quotaPressure"] = 0.5
                flags = [x for lab in excluded for x in ("--exclude-destination", lab)]
                path = self.write("gate", data)
                args = ["candidates", "--pressure-only", "--quota-json", path, *flags]
                gated = json.loads(self.cli(*args, "--gate", shell=True,
                                            code=0 if destinations else 3))
                self.assertEqual(gated, json.loads(self.cli(*args, shell=True)))
                plan = self.plan([CHAT | SAFE], *flags, data=data)
                self.assertEqual(gated["hot"], plan["hot"])
                self.assertEqual(gated["should_wake"], bool(plan["moves"]))
                self.assertEqual(plan["should_wake"], bool(destinations))
                hot, = gated["hot"]
                self.assertEqual(hot["allowed_destinations"], destinations)
                if destinations:
                    self.assertIn(plan["moves"][0]["to_lab"], destinations)
                else:
                    reason = "all-destinations-excluded" if excluded else "no-healthy-destination"
                    self.assertEqual(hot["no_destination_reason"], reason)
                    self.assertEqual(plan["skipped"][0]["reason"], "no-healthy-destination")
                if not excluded:
                    status = json.loads(self.cli("status", "--quota-json", path))
                    self.assertEqual(status["should_wake"], bool(destinations))
                    self.assertEqual(status["hot"], gated["hot"])

    def test_invalid_idle_type_only_skips_its_row(self):
        for state in ("ok", "exhausted"):
            with self.subTest(state=state):
                data = quota("google")
                data["pools"]["google"]["state"] = state
                rows = [dict(CHAT | SAFE, threadId=str(i), updatedAt=value)
                        for i, value in enumerate((None, 42, {}))]
                result = self.plan(rows + [CHAT | SAFE], data=data)
                self.assertEqual([m["threadId"] for m in result["moves"]], ["chat"])
                self.assertEqual([s["reason"] for s in result["skipped"]], ["unknown-idle-age"] * 3)
