"""Compare the release CLI with the checkout's allocation entry points."""

from copy import deepcopy
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
NOW = "2026-01-01T05:00:00Z"
RESET = "2026-01-04T17:00:00Z"
DRIVERS = {"openai": "codex", "claude": "claudeAgent", "google": "antigravity"}


def usage(remaining):
    accounts = []
    for lab in ("openai", "claude"):
        if lab in remaining:
            windows = [dict(kind=kind, windowDurationMins=duration, resetsAt=RESET,
                            usedPercent=100 - remaining[lab])
                       for kind, duration in (("weekly", 10080), ("session", 300))]
            accounts.append(dict(driver=DRIVERS[lab], id="demo",
                                 usageLimits=dict(checkedAt=NOW, windows=windows)))
    rows = [dict(kind="cliproxy", accounts=accounts)]
    if "google" in remaining:
        rows.append(dict(kind="antigravity", checkedAt=NOW, buckets=[
            dict(id="gemini-" + window, window=window, reset_time=RESET,
                 remaining_fraction=remaining["google"] / 100) for window in ("weekly", "5h")]))
    return rows


def wrappers(folder, node):
    def save(name, value):
        path = folder / name
        path.write_text(json.dumps(value))
        return str(path)

    providers = {d: dict(driver=d, enabled=True) for d in DRIVERS.values()}
    fixed = ["--usage-file", str(folder / "usage"), "--now", NOW,
             "--settings", save("settings", dict(providerInstances=providers)),
             "--cache-file", str(folder / "cache")]
    for name in ("quota", "launch", "dispatch"):
        module = ROOT.parent / "runtime/allocation" / (name + ".mjs")
        script = folder / module.name
        script.write_text(f"""
import {{ appendFileSync }} from 'node:fs';
import * as api from {json.dumps(module.as_uri())};
appendFileSync('calls', '{name}\\n');
const args = [...process.argv.slice(2), ...{json.dumps(fixed)}];
if (api.planLaunch) {{
  const {{ result, code }} = await api.planLaunch(args);
  console.log(JSON.stringify(result));
  process.exitCode = code;
}} else process.exitCode = await api.main(args);
""")
    save("paths.json", dict(node=node, quota_script=str(folder / "quota.mjs"),
                            cards=str(folder / "cards")))


class RouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.binary = Path(temp.name) / "axstack"
        subprocess.run(["blood", "build", "--release", "-o", cls.binary], cwd=ROOT, check=True)
        cls.node = shutil.which("node")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        wrappers(self.folder, self.node)
        self.calls = self.folder / "calls"

    def run_command(self, *args):
        return subprocess.run(args, cwd=self.folder, env=dict(HOME=str(self.folder), PATH=os.defpath),
                              capture_output=True, text=True, timeout=10)

    def compare(self, role, preferred, remaining, *flags, baseline=25, snapshot=None):
        cards = json.loads((ROOT / "tests/fixtures/cards.json").read_text())
        winner = {"openai": "gpt-6.3-astra", "claude": "claude-opus-5.6", "google": "gemini-4-neon"}[preferred]
        if role == "author" and preferred == "openai" and "--purpose" not in flags:
            winner = "gpt-6.2-sol"
        for name, card in cards["models"].items():
            card["domain_strengths_0_100"]["coding_bugfix"] = 95 if name == winner else 25
        if baseline is None:
            del cards["models"]["gpt-6.3-astra"]
        elif preferred != "openai":
            cards["models"]["gpt-6.3-astra"]["domain_strengths_0_100"]["coding_bugfix"] = baseline
        (self.folder / "cards").write_text(json.dumps(cards))
        (self.folder / "usage").write_text(json.dumps(snapshot or usage(remaining)))
        script = "dispatch" if role in ("owner", "scout") else "launch"
        uses_cards = role == "driver"
        args = [] if script == "dispatch" else [
            "--task", "coding_bugfix",
            *(["--cards", str(self.folder / "cards")] if uses_cards else []),
        ]
        direct = self.run_command(self.node, script + ".mjs", "--role", "axstack-" + role,
                                  *args, *flags, "--json")
        self.assertIn(direct.returncode, (0, 2), direct.stderr)
        answer = json.loads(direct.stdout)
        self.calls.write_text("")
        cli = self.run_command(self.binary, "route", "--config", "paths.json", "--role", role,
                               "--strength", "coding_bugfix", *flags)
        self.assertEqual(cli.returncode, direct.returncode, cli.stderr)
        shown = json.loads(cli.stdout)
        self.assertEqual(shown["decided_by"], "dispatcher" if script == "dispatch" else "launch helper")
        for key in ("reason", "taskUsed", "purposeReason", "purposeChanged", "dispatchReason", "rule"):
            self.assertEqual(shown.get(key), answer.get(key), key)
        self.assertEqual(shown["quotaWarnings"], answer.get("quotaWarnings", []))
        self.assertIn("T3 live models", shown["unchecked"])
        self.assertNotIn("live quota", shown["unchecked"])
        self.assertEqual("review round" in shown["unchecked"], role == "reviewer")
        if direct.returncode == 0:
            self.assertEqual(shown["source"], cards["source"] if uses_cards else "")
            self.assertEqual(shown["snapshot_date"], cards["snapshot_date"] if uses_cards else "")
        if direct.returncode == 2:
            self.assertIsNone(shown.get("selected_model"))
            self.assertEqual(shown["status"], "hold")
        elif role == "scout":
            for group in ("proposals", "judges"):
                self.assertEqual(len(shown[group]), 3)
                for seat, expected in zip(shown[group], answer[group], strict=True):
                    self.assertEqual(seat["model"], expected["model"])
                    self.assertEqual(seat["lab"], expected["lab"])
                    self.assertEqual(seat.get("fallback"), expected.get("fallback"))
                    self.assertEqual({seat["effort_option"]: seat["effort"]}, expected["target"]["options"])
        else:
            target = answer["target"] if script == "dispatch" else answer["delegateArgs"]["target"]
            self.assertEqual(shown["selected_model"], target["model"])
            self.assertEqual(shown["selected_driver"], target["providerInstanceId"])
            self.assertEqual(DRIVERS[shown["selected_lab"]], shown["selected_driver"])
            self.assertEqual({shown["selected_effort_option"]: shown["selected_effort"]}, target["options"])
        self.assertEqual(self.calls.read_text().splitlines(), [script])
        self.assertNotRegex(cli.stdout, r'"(delegateArgs|modelSelection|target|replay)"\s*:')

        return shown

    def test_decisions(self):
        for role, preferred, labs, flags in [
            ("owner", "google", ["openai", "google"], []),
            ("author", "google", ["claude", "google"], []),
            ("reviewer", "openai", ["openai", "claude"], ["--purpose", "peer"]),
            ("driver", "claude", DRIVERS, []),
            ("reviewer", "claude", ["openai"], ["--author-lab", "openai"]),
        ]:
            with self.subTest(role=role, flags=flags):
                self.compare(role, preferred, dict.fromkeys(labs, 60), *flags)

    def test_different_weekly_resets(self):
        snapshot = usage(dict.fromkeys(DRIVERS, 60))
        accounts = snapshot[0]["accounts"]
        second = deepcopy(accounts[0])
        second["id"] = "second"
        second["usageLimits"]["windows"][0]["resetsAt"] = "2026-01-05T05:00:00Z"
        accounts.append(second)
        for hours in (2, 1):
            earlier = deepcopy(snapshot)
            at = NOW.replace("05:00", f"{5 - hours:02}:00")
            for account in earlier[0]["accounts"]:
                limits = account["usageLimits"]
                limits["checkedAt"] = at
                limits["windows"][0]["usedPercent"] -= hours * 10
            (self.folder / "usage").write_text(json.dumps(earlier))
            quota = ROOT.parent / "runtime/allocation/quota.mjs"
            seed = self.run_command(self.node, quota, "status", "--json", "--now", at,
                                    "--usage-file", "usage", "--settings", "settings", "--cache-file", "cache")
            self.assertEqual(seed.returncode, 0, seed.stderr)
        for role, flags, status in [
            ("driver", ["--lab", "google"], "ok"), ("owner", [], "ok"),
            ("scout", ["--tokens", "1000"], "ok"), ("scout", ["--tokens", "80001"], "hold"),
        ]:
            with self.subTest(role=role, flags=flags):
                result = self.compare(role, "google", {}, *flags, snapshot=snapshot)
                self.assertEqual(result["status"], status)
                warning = next(w for w in result["quotaWarnings"] if w["lab"] == "openai")
                self.assertIsNone(warning["weeklyResetAt"])
                self.assertTrue(warning["projectedExhaustionAt"])

    def test_unsupported_purpose(self):
        for role, flags in [("driver", []), ("verifier", ["--mode", "video"])]:
            with self.subTest(role=role):
                result = self.compare(role, "google", dict.fromkeys(DRIVERS, 60),
                                      "--purpose", "unknown", *flags)
                self.assertEqual(result["status"], "hold")

    def test_role_matrix(self):
        for role, options in [
            ("owner", "--security"), ("owner", "--lab google"),
            ("driver", "--purpose performance"), ("driver", "--purpose investigation"),
            ("driver", "--security"), ("driver", "--lab claude"),
            ("author", "--purpose performance"), ("author", "--purpose investigation"),
            ("author", "--purpose complex"), ("author", "--author-lab google"),
            ("reviewer", "--author-lab openai --exclude claude --security"),
            ("reviewer", "--purpose release --author-lab gpt-6.2-sol"),
            ("reviewer", "--purpose peer"), ("sweeper", ""),
            ("sweeper", "--purpose maintenance --tokens 80001"),
            ("sweeper", "--purpose maintenance --tokens 80000"),
            ("scout", "--tokens 1000"), ("scout", "--tokens 80001"),
            *(("verifier", "--mode " + m) for m in ("browser", "device", "video")),
        ]:
            for preferred in DRIVERS:
                with self.subTest(role=role, options=options, preferred=preferred):
                    self.compare(role, preferred, dict.fromkeys(DRIVERS, 60), *options.split())

    def test_role_quota_states(self):
        for role, options in [
            ("owner", []), ("driver", []), ("author", []),
            ("reviewer", ["--author-lab", "claude", "--exclude", "openai"]),
            ("verifier", ["--mode", "browser"]), ("sweeper", []), ("scout", ["--tokens", "1000"]),
        ]:
            for remaining in (18, 7, None):
                pools = {} if remaining is None else dict.fromkeys(DRIVERS, remaining)
                with self.subTest(role=role, remaining=remaining):
                    result = self.compare(role, "google", pools, *options)
                    if remaining is None:
                        self.assertEqual(result["status"], "hold")

    def test_damaged_cache(self):
        (self.folder / "usage").write_text(json.dumps(usage({"openai": 60})))
        for damage in ("{", json.dumps(dict(version=1, accounts={}, holds={"openai": "bad"}))):
            (self.folder / "cache").write_text(damage)
            message = self.route("--role", "owner", calls=["dispatch"], code=1)
            self.assertNotIn(str(self.folder), message)
            self.assertIn("dispatch.mjs", message)
            shutil.copyfile(ROOT / "tests/fixtures/cards.json", self.folder / "cards")
            self.assertIn("launch.mjs", self.route("--strength", "other", code=1))

    def test_quota_boundaries(self):
        for remaining in (0, 4.99, 5, 7, 10, 10.01, 18, 60, None):
            pools = {} if remaining is None else {"openai": remaining}
            with self.subTest(remaining=remaining):
                for role, flags, minimum in [
                    ("driver", ["--lab", "openai"], 10.01),
                    ("reviewer", ["--author-lab", "google"], 5),
                    ("verifier", ["--mode", "video"], 10.01),
                ]:
                    result = self.compare(role, "openai", pools, *flags)
                    self.assertEqual(result["status"], "ok" if (remaining or 0) >= minimum else "hold")
        self.compare("reviewer", "openai", dict.fromkeys(DRIVERS, 60),
                     "--author-lab", "openai", "--author-lab", "google", "--exclude", "claude")
        for purpose in ("peer", "release"):
            self.compare("reviewer", "google", {"google": 7}, "--purpose", purpose,
                         "--author-lab", "openai", "--exclude", "claude")

    def test_missing_and_zero(self):
        for score in (None, 0, 25):
            with self.subTest(score=score):
                result = self.compare("driver", "claude", dict.fromkeys(DRIVERS, 60), baseline=score)
                self.assertEqual(result["taskUsed"], bool(score))

    def route(self, *args, code=0, calls=("launch",)):
        self.calls.write_text("")
        result = self.run_command(self.binary, "route", "--config", "paths.json", *args)
        self.assertEqual(result.returncode, code, result.stderr)
        self.assertEqual(self.calls.read_text().splitlines(), list(calls))
        if code == 1:
            self.assertEqual(result.stdout, "")
            return result.stderr
        return json.loads(result.stdout)

    def test_examples(self):
        self.compare("driver", "claude", dict.fromkeys(DRIVERS, 60))
        (self.folder / "build").mkdir()
        (self.folder / "build/axstack").symlink_to(self.binary)
        self.calls.write_text("")
        example = "build/axstack route --config paths.json --strength coding_bugfix --tier standard"
        run = self.run_command(*example.split())
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(self.calls.read_text().splitlines(), ["launch"])
        result = json.loads(run.stdout)
        self.assertIn("launch path chooses the effort", result["notes"][0])
        self.assertTrue(result["taskUsed"])
        self.assertNotIn("ranked_candidates", result)
        self.assertIn("grants no permission", result["notice"])
        self.assertFalse(self.route("--strength", "other")["taskUsed"])
        self.assertIn("Unknown task type", self.route("--strength", "unknown", code=2)["reason"])
        self.assertEqual(self.route("--role", "owner", calls=["dispatch"])["status"], "ok")
        legacy = self.route("--strength", "other", "--role", "reviewer", "--exclude-lab", "codex")
        self.assertNotEqual(legacy["selected_lab"], "openai")
        config = json.loads((self.folder / "paths.json").read_text())
        del config["cards"]
        (self.folder / "paths.json").write_text(json.dumps(config))
        self.assertFalse(self.route("--strength", "coding_bugfix")["taskUsed"])

    def test_ignored_prediction(self):
        self.compare("driver", "claude", dict.fromkeys(DRIVERS, 60))
        prediction = dict(owner=dict(label="demo", prob=1), workload_flags={},
                          task_strength=dict(primary="coding_bugfix", active=["writing_comms"],
                                             probs={"writing_comms": 1}, fallback=True),
                          difficulty_tier=dict(label="light", effective="frontier", prob=1, fallback=True),
                          host_placement=dict(status="withheld_uncertain"))
        (self.folder / "prediction").write_text(json.dumps(prediction))
        result = self.route("--router-json", "prediction")
        self.assertTrue(result["taskUsed"])
        ignored = [
            "task_strength.active", "task_strength.probs", "task_strength.fallback",
            "difficulty_tier.label", "difficulty_tier.effective", "difficulty_tier.prob",
            "difficulty_tier.fallback"]
        self.assertCountEqual(result["ignored_hints"], ignored)
        owner_pred = self.route("--role", "owner", "--router-json", "prediction", calls=["dispatch"])
        self.assertCountEqual(owner_pred["ignored_hints"], [*ignored, "task_strength.primary"])
        owner_strength = self.route("--role", "owner", "--strength", "coding_bugfix", calls=["dispatch"])
        self.assertEqual(owner_strength["ignored_hints"], ["--strength"])
        self.assertEqual(self.route("--role", "owner", calls=["dispatch"])["ignored_hints"], [])

    def test_refused_options(self):
        self.assertIn("--strength other", self.route(code=1, calls=[]))
        for args in [("--tier", "frontier"), ("--tier", "light"), ("--tier", "unknown"),
                     ("--allow-expanded-models",), ("--allow-extended-effort",),
                     ("--role", "owner", "--cards", "cards"), ("--role", "scout", "--cards", "cards")]:
            with self.subTest(args=args):
                message = self.route("--strength", "other", *args, code=1, calls=[])
                self.assertIn("Omit", message)
                self.assertEqual(len(message.splitlines()), 1)

    def test_exclude_lab_requires_reviewer(self):
        self.compare("author", "claude", dict.fromkeys(DRIVERS, 60), "--author-lab", "claude")
        for role in ("author", "driver", "owner", "scout", "verifier", "sweeper"):
            with self.subTest(role=role):
                error = self.route("--exclude-lab", "claude", "--role", role, "--strength", "other",
                                   code=1, calls=[])
                self.assertIn("--author-lab", error)
                self.assertEqual(len(error.splitlines()), 1)

    def test_saved_and_missing(self):
        missing = self.route("--quota-json", "missing", code=2, calls=[])
        self.assertIn("status and candidates still accept saved reports", missing["reason"])
        (self.folder / "saved").write_text(json.dumps(dict(pools={})))
        result = self.route("--quota-json", "saved", code=2, calls=[])
        self.assertIn("status and candidates", result["reason"])
        self.assertIn("live quota", result["unchecked"])
        self.assertIsNone(result["selected_model"])
        (self.folder / "usage").write_text(json.dumps(usage(dict.fromkeys(DRIVERS, 60))))
        for script, role in (("launch.mjs", "driver"), ("dispatch.mjs", "owner")):
            (self.folder / script).unlink()
            result = self.route("--role", role, "--strength", "other", code=2, calls=[])
            self.assertIn(script, result["reason"])
            self.assertIn("matching release", result["reason"])
            self.assertIsNone(result["selected_model"])
        for args in [["status"], ["candidates", "--pressure-only"]]:
            direct = self.run_command(self.binary, *args, "--config", "paths.json")
            self.assertEqual(direct.returncode, 0, direct.stderr)

    def test_bad_output(self):
        held = json.dumps(dict(action="held", reason="blocked"))
        pick = json.dumps(dict(action="pick", reason="allowed"))
        blank_held = json.dumps(dict(action="held", reason="   "))
        blank_pick = json.dumps(dict(action="pick", reason="   ", delegateArgs=dict(
            target=dict(model="gpt-6.3-astra", options=dict(reasoningEffort="high")))))
        incomplete = json.dumps(dict(action="pick", reason="allowed", delegateArgs=dict(
            target=dict(options=dict(reasoningEffort="high")))))
        for code, output in [(1, "private"), (9, held), (0, held), (2, pick), (0, pick),
                             (0, blank_pick), (2, blank_held), (0, incomplete), (0, "{")]:
            with self.subTest(code=code, output=output):
                (self.folder / "launch.mjs").write_text(f"""
import {{appendFileSync}} from 'node:fs';
appendFileSync('calls', 'launch\\n');
console.error('/private/invented');
console.log({json.dumps(output)});
process.exitCode = {code};
""")
                message = self.route("--strength", "other", code=1)
                self.assertNotIn("private", message)
                if code == 1:
                    self.assertIn("directly", message)

    def test_hold_keeps_host_advice_and_warnings(self):
        warning = dict(lab="openai", reason="runs-out-before-reset",
                       projectedExhaustionAt=NOW, weeklyResetAt=RESET)
        warnings = [warning, dict(warning, lab="google", weeklyResetAt=None),
                    dict(warning, lab="claude", projectedExhaustionAt=None)]
        reply = dict(action="held", reason="Exact reason.", quotaWarnings=warnings,
                     replay=dict(argv=["private"]))
        (self.folder / "launch.mjs").write_text(f"""
import {{appendFileSync}} from 'node:fs';
appendFileSync('calls', 'launch\\n');
console.log(JSON.stringify({json.dumps(reply)}));
process.exitCode = 2;
""")
        prediction = dict(owner=dict(label="demo", prob=1), workload_flags={},
                          task_strength=dict(primary="other", probs={}),
                          difficulty_tier=dict(label="light", effective="light"),
                          host_placement=dict(status="advisory_ready", eligible_hosts=["worker"]))
        (self.folder / "prediction").write_text(json.dumps(prediction))
        result = self.route("--router-json", "prediction", code=2)
        self.assertEqual(result["device"]["status"], "hold_unknown_host_holds")
        self.assertEqual(result["reason"], reply["reason"])
        self.assertEqual(result["quotaWarnings"], warnings)
        self.assertNotIn("private", json.dumps(result))

    def test_role_card_identity(self):
        self.compare("driver", "openai", {"openai": 60})
        cards = json.loads((self.folder / "cards").read_text())
        model = cards["models"]["gpt-6.3-astra"]
        model.update(lab="google", driver="antigravity", effort_option="thought_level")
        (self.folder / "cards").write_text(json.dumps(cards))
        result = self.route("--strength", "coding_bugfix")
        self.assertEqual(result["selected_lab"], "openai")
        self.assertEqual(result["selected_driver"], "codex")
        self.assertEqual(result["selected_effort_option"], "reasoningEffort")
        self.route("--strength", "coding_bugfix", "--role", "reviewer",
                   "--author-lab", "openai", code=2)

    def test_forwarded_options(self):
        self.compare("driver", "openai", dict.fromkeys(DRIVERS, 60))
        for name in ("launch", "dispatch"):
            script = self.folder / (name + ".mjs")
            script.write_text("import {writeFileSync} from 'node:fs';\n"
                              "writeFileSync('arguments', JSON.stringify(process.argv.slice(2)));\n"
                              + script.read_text())
        for role, flags in [
            ("driver", []),
            ("reviewer", ["--author-lab", "gpt-6.2-sol", "--exclude", "claude",
                          "--security", "--purpose", "release"]),
            ("author", ["--lab", "openai"]),
            ("verifier", ["--mode", "video"]),
            ("owner", ["--security"]),
            ("scout", ["--tokens", "70000"]),
        ]:
            with self.subTest(role=role):
                dispatcher = role in ("owner", "scout")
                self.route("--role", role, "--strength", "other", *flags,
                           calls=["dispatch" if dispatcher else "launch"])
                args = json.loads((self.folder / "arguments").read_text())
                expected = ["--json", "--role", "axstack-" + role, *flags]
                if not dispatcher:
                    expected.extend(["--task", "other"])
                    if role == "driver":
                        expected.extend(["--cards", str(self.folder / "cards")])
                self.assertCountEqual(args, expected)

    def test_config_cards_only_for_drivers(self):
        usable = json.loads((ROOT / "tests/fixtures/cards.json").read_text())
        old = deepcopy(usable)
        old["snapshot_date"] = "2025-11-01"
        usable_path = self.folder / "usable-cards"
        old_path = self.folder / "old-cards"
        usable_path.write_text(json.dumps(usable))
        old_path.write_text(json.dumps(old))
        (self.folder / "usage").write_text(json.dumps(usage(dict.fromkeys(DRIVERS, 60))))
        roles = [
            ("driver", []), ("author", []), ("reviewer", ["--author-lab", "openai"]),
            ("verifier", ["--mode", "browser"]), ("sweeper", []),
            ("owner", []), ("scout", ["--tokens", "1000"]),
        ]
        for cfg_cards, flag_cards in [
            (old_path, None), (usable_path, old_path), (usable_path, None), (old_path, usable_path),
        ]:
            cfg = json.loads((self.folder / "paths.json").read_text())
            cfg["cards"] = str(cfg_cards)
            (self.folder / "paths.json").write_text(json.dumps(cfg))
            for role, extra in roles:
                with self.subTest(cfg=cfg_cards.name, flag=flag_cards and flag_cards.name, role=role):
                    dispatcher = role in ("owner", "scout")
                    script = "dispatch" if dispatcher else "launch"
                    if dispatcher and flag_cards:
                        self.assertIn("Omit", self.route("--role", role, *extra,
                                                         "--cards", str(flag_cards), code=1, calls=[]))
                        continue
                    passed = flag_cards or (cfg_cards if role == "driver" else None)
                    direct_args = [] if dispatcher else ["--task", "coding_bugfix",
                                                         *(["--cards", str(passed)] if passed else [])]
                    direct = self.run_command(self.node, script + ".mjs", "--role", "axstack-" + role,
                                              *direct_args, *extra, "--json")
                    cli_flags = ["--role", role, "--strength", "coding_bugfix", *extra,
                                 *(["--cards", str(flag_cards)] if flag_cards else [])]
                    shown = self.route(*cli_flags, code=direct.returncode, calls=[script])
                    if direct.returncode == 1:
                        self.assertIn("--cards", shown)
                        continue
                    answer = json.loads(direct.stdout)
                    self.assertEqual(shown["reason"], answer["reason"])
                    self.assertEqual(shown.get("taskUsed"), answer.get("taskUsed"))
                    if role == "scout":
                        for group in ("proposals", "judges"):
                            self.assertEqual([s["model"] for s in shown[group]],
                                             [s["model"] for s in answer[group]])
                    else:
                        target = answer["target"] if dispatcher else answer["delegateArgs"]["target"]
                        self.assertEqual(shown["selected_model"], target["model"])
                        self.assertEqual({shown["selected_effort_option"]: shown["selected_effort"]},
                                         target["options"])
                    card_data = json.loads(passed.read_text()) if passed else {}
                    self.assertEqual(shown["source"], card_data.get("source", ""))
                    self.assertEqual(shown["snapshot_date"], card_data.get("snapshot_date", ""))

    def test_missing_quota_script_and_node(self):
        (self.folder / "usage").write_text(json.dumps(usage(dict.fromkeys(DRIVERS, 60))))
        absent = self.folder / "absent/quota.mjs"

        def expect_err(args, flag, route_example=False):
            with self.subTest(args=args, flag=flag):
                self.calls.write_text("")
                res = self.run_command(self.binary, "route", "--strength", "other", *args)
                self.assertEqual((res.returncode, res.stdout, self.calls.read_text()), (1, "", ""))
                self.assertIn(flag, res.stderr)
                if route_example:
                    self.assertIn("axstack route", res.stderr)
                    for other in ("status", "candidates"):
                        self.assertNotIn(other, res.stderr)

        for role in ("driver", "owner"):
            expect_err(["--role", role, "--node", self.node, "--quota-script", str(absent)], "--quota-script")
            expect_err(["--role", role, "--quota-script", str(absent)], "--node", True)
        expect_err(["--node", self.node], "--quota-script", True)
        expect_err(["--live-load", "--load-script", str(self.folder / "quota.mjs")], "--node", True)
        link = self.folder / "quota-link.mjs"
        link.symlink_to(self.folder / "quota.mjs")
        self.assertEqual(self.run_command(self.binary, "route", "--strength", "other",
                                          "--node", self.node, "--quota-script", str(link)).returncode, 0)
        cfg = json.loads((self.folder / "paths.json").read_text())
        cfg["quota_script"] = str(absent)
        (self.folder / "paths.json").write_text(json.dumps(cfg))
        self.assertIn("--quota-script", self.route("--strength", "other", code=1, calls=[]))
        folder_quota = self.folder / "quota.mjs"
        folder_quota.unlink()
        folder_quota.mkdir()
        for role in ("driver", "owner"):
            expect_err(["--role", role, "--node", self.node, "--quota-script", str(folder_quota)], "--quota-script")
        folder_quota.rmdir()
        folder_quota.write_text("")
        for script, role in (("launch.mjs", "driver"), ("dispatch.mjs", "owner")):
            (self.folder / script).unlink()
            expect_err(["--role", role, "--quota-script", str(folder_quota)], "--node", True)
            res = self.run_command(self.binary, "route", "--role", role, "--strength", "other",
                                   "--node", self.node, "--quota-script", str(folder_quota))
            self.assertEqual(res.returncode, 2)
            held = json.loads(res.stdout)
            self.assertIn(script, held["reason"])
            self.assertIsNone(held["selected_model"])

    def test_bad_scout_panel(self):
        seat = lambda model, opt, effort: dict(target=dict(model=model, options={opt: effort}))
        proposals = [seat("claude-haiku-5-5", "effort", "medium"),
                     seat("gpt-6.1-terra", "reasoningEffort", "medium"),
                     seat("gemini-helium", "thought_level", "medium")]
        judges = [seat("claude-fable-5-2", "effort", "high"),
                  seat("gpt-6.3-astra", "reasoningEffort", "high"),
                  seat("gemini-4-neon", "thought_level", "high")]
        for key, bad, error in [
            ("proposals", proposals[:2], "Incomplete"),
            ("judges", judges[:2], "Incomplete"),
            ("proposals", [proposals[0], judges[0], proposals[2]], "Duplicate"),
            ("judges", [judges[0], seat("claude-opus-5-6", "effort", "high"), judges[2]], "Duplicate"),
        ]:
            with self.subTest(key=key, error=error):
                reply = dict(action="pick", reason="panel", proposals=proposals, judges=judges)
                reply[key] = bad
                (self.folder / "dispatch.mjs").write_text(
                    f"import {{appendFileSync}} from 'node:fs'; appendFileSync('calls', 'dispatch\\n');\n"
                    f"console.log(JSON.stringify({json.dumps(reply)}));\n")
                self.assertIn(error, self.route("--role", "scout", "--tokens", "1000",
                                                code=1, calls=["dispatch"]))

    def test_scout_fable_fallback(self):
        snapshot = usage(dict.fromkeys(DRIVERS, 60))
        claude = next(a for a in snapshot[0]["accounts"] if a["driver"] == "claudeAgent")
        claude["usageLimits"]["windows"].append(dict(
            id="seven_day_fable", kind="weekly", windowDurationMins=10080, resetsAt=RESET, usedPercent=96))
        result = self.compare("scout", "google", {}, "--tokens", "1000", snapshot=snapshot)
        self.assertEqual(result["status"], "ok")
        judge = next(s for s in result["judges"] if s["lab"] == "claude")
        self.assertEqual(judge["model"], "claude-opus-5-6")
        self.assertEqual(judge["fallback"], dict(reason="Fable council gate closed",
                                                 **{"from": "claude-fable-5-2"}))

    def test_mode_non_verifier(self):
        shutil.copyfile(ROOT / "tests/fixtures/cards.json", self.folder / "cards")
        (self.folder / "usage").write_text(json.dumps(usage(dict.fromkeys(DRIVERS, 60))))
        for role, extra in [
            ("driver", []), ("author", []), ("reviewer", ["--author-lab", "openai"]),
            ("sweeper", []), ("owner", []), ("scout", ["--tokens", "1000"]),
        ]:
            with self.subTest(role=role):
                dispatcher = role in ("owner", "scout")
                script = "dispatch" if dispatcher else "launch"
                direct_args = [] if dispatcher else ["--task", "coding_bugfix",
                                                     *(["--cards", str(self.folder / "cards")]
                                                       if role == "driver" else [])]
                direct = self.run_command(self.node, script + ".mjs", "--role", "axstack-" + role,
                                          *direct_args, "--mode", "browser", *extra, "--json")
                shown = self.route("--role", role, "--strength", "coding_bugfix",
                                   "--mode", "browser", *extra, code=direct.returncode, calls=[script])
                if direct.returncode == 0:
                    answer = json.loads(direct.stdout)
                    self.assertEqual(shown["selected_model"], answer["target"]["model"])
                    self.assertEqual(shown["reason"], answer["reason"])
                else:
                    self.assertIn(script + ".mjs", shown)
