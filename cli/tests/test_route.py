"""Compare the release CLI with the checkout's allocation entry points."""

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

    def compare(self, role, preferred, remaining, *flags):
        cards = json.loads((ROOT / "tests/fixtures/cards.json").read_text())
        for card in cards["models"].values():
            card["domain_strengths_0_100"]["coding_bugfix"] = 95 if card["lab"] == preferred else 25
        (self.folder / "cards").write_text(json.dumps(cards))
        (self.folder / "usage").write_text(json.dumps(usage(remaining)))
        script = "dispatch" if role in ("owner", "scout") else "launch"
        args = [] if script == "dispatch" else ["--task", "coding_bugfix", "--cards", "cards"]
        direct = self.run_command(self.node, script + ".mjs", "--role", "axstack-" + role,
                                  *args, *flags, "--json")
        self.assertIn(direct.returncode, (0, 2), direct.stderr)
        answer = json.loads(direct.stdout)
        self.calls.write_text("")
        cli = self.run_command(self.binary, "route", "--config", "paths.json", "--role", role,
                               "--strength", "coding_bugfix", *flags)
        self.assertEqual(cli.returncode, direct.returncode, cli.stderr)
        shown = json.loads(cli.stdout)
        if direct.returncode == 2:
            self.assertIsNone(shown.get("selected_model"))
            self.assertEqual(shown.get("reason"), answer["reason"])
        else:
            target = answer["target"] if script == "dispatch" else answer["delegateArgs"]["target"]
            self.assertEqual(shown["selected_model"], target["model"])
            self.assertEqual({shown["selected_effort_option"]: shown["selected_effort"]}, target["options"])
        self.assertEqual(self.calls.read_text().splitlines(), [script])
        self.assertNotRegex(cli.stdout, r'"(delegateArgs|modelSelection|target|replay)"\s*:')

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
