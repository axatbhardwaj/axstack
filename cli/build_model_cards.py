#!/usr/bin/env python3
"""Reproducibly build model_cards.json from a mypriors.com/api/snapshot JSON.

Maps each mypriors model ID to its exact Axstack dispatch ID, provider driver,
and T3 effort option key (matching runtime/allocation/quota-pick.mjs),
and computes uniform 0-100 domain strength profiles across the 10 target models.
"""

from __future__ import annotations

import argparse
import collections
import json
import urllib.request
from pathlib import Path
from typing import Any

SNAPSHOT_URL = "https://mypriors.com/api/snapshot"
LOCAL_SNAPSHOT_SOURCE = "local snapshot"

# Exact mapping: mypriors_id -> (dispatch_model_id, canonical_lab, driver, effort_option)
TARGET_MODELS: dict[str, tuple[str, str, str, str]] = {
    "claude-opus-5.6": ("claude-opus-5-6", "claude", "claudeAgent", "effort"),
    "claude-fable-5.2": ("claude-fable-5-2", "claude", "claudeAgent", "effort"),
    "gpt-6.3-astra": ("gpt-6.3-astra", "openai", "codex", "reasoningEffort"),
    "gemini-4-neon": ("gemini-4-neon", "google", "antigravity", "thought_level"),
    "claude-sonnet-5.6": ("claude-sonnet-5-6", "claude", "claudeAgent", "effort"),
    "gemini-4-helium": ("gemini-helium", "google", "antigravity", "thought_level"),
    "gpt-6.2-sol": ("gpt-6.2-sol", "openai", "codex", "reasoningEffort"),
    "gpt-6.1-terra": ("gpt-6.1-terra", "openai", "codex", "reasoningEffort"),
    "claude-haiku-5.5": ("claude-haiku-5-5", "claude", "claudeAgent", "effort"),
    "gpt-6-luna": ("gpt-6-luna", "openai", "codex", "reasoningEffort"),
}

DOMAINS: dict[str, list[str]] = {
    "coding_bugfix": ["aa-frontiercode-2-0", "cursorbench", "bughunt", "swe-sweep"],
    "agentic_terminal": [
        "terminalbench-4.1",
        "aa-terminalbench-v4-1",
        "arena-agent-success",
        "aa-automationbench-aa",
    ],
    "frontend_ui_design": [
        "designarena-hii",
        "vals-vibe-code-v1-1-1",
        "epoch-furniture-assembly",
        "chartography",
    ],
    "deep_reasoning_math": [
        "arc-agi-2",
        "simplebench",
        "frontiermath-tiers-1-3-v2",
        "epoch-otis-mock-aime",
    ],
    "long_context": ["aa-mlcr-aa"],
    "research_factuality": [
        "aa-omniscience-v1-1",
        "epoch-simpleqa-verified",
        "aa-omniscience-v1-1-non-hallucination",
    ],
    "writing_comms": [
        "workability-writing",
        "workability-knowledge",
        "arena-text-instruction-following",
    ],
}


class SnapshotDateError(ValueError):
    """The snapshot does not contain a nonempty date."""


def build_cards_from_snapshot(
    payload: dict[str, Any], *, source: str = LOCAL_SNAPSHOT_SOURCE,
) -> dict[str, Any]:
    snap = payload.get("snapshot", payload)
    date = snap.get("date")
    if not isinstance(date, str) or not date.strip():
        raise SnapshotDateError("Snapshot requires a nonempty date")

    target_set = set(TARGET_MODELS.keys())
    benches = {b["id"]: b for b in snap["benchmarks"]}
    models = {m["id"]: m for m in snap["models"] if m["id"] in target_set}
    vars_by_id = {v["id"]: v for v in snap["variants"] if v.get("modelId") in target_set}

    best_per_model_bench: dict[str, dict[str, float]] = collections.defaultdict(dict)
    var_metrics: dict[str, dict[str, float]] = collections.defaultdict(dict)

    for o in snap["observations"]:
        vid = o.get("variantId")
        if vid not in vars_by_id:
            continue
        bid = o["benchmarkId"]
        val = o.get("value")
        if val is None:
            continue
        var_metrics[vid][bid] = float(val)
        mid = vars_by_id[vid]["modelId"]
        hib = benches.get(bid, {}).get("higherIsBetter", True)
        prev = best_per_model_bench[bid].get(mid)
        if prev is None or (hib and val > prev) or (not hib and val < prev):
            best_per_model_bench[bid][mid] = float(val)

    norm_bench: dict[str, dict[str, float]] = {}
    for bids in DOMAINS.values():
        for bid in bids:
            vals = best_per_model_bench.get(bid, {})
            if not vals:
                continue
            lo, hi = min(vals.values()), max(vals.values())
            span = (hi - lo) if hi > lo else 1.0
            higher = benches.get(bid, {}).get("higherIsBetter", True)
            norm_bench[bid] = {
                mid: round(
                    100.0 * (v - lo if higher else hi - v) / span, 1,
                )
                for mid, v in vals.items()
            }

    out_models: dict[str, Any] = {}
    for mid, (dispatch_id, canonical_lab, driver, effort_option) in TARGET_MODELS.items():
        if mid not in models:
            raise ValueError(f"Snapshot missing expected model {mid!r}")
        dom_scores: dict[str, float] = {}
        data_available: dict[str, bool] = {}
        for dom, bids in DOMAINS.items():
            scores = [norm_bench[b][mid] for b in bids if b in norm_bench and mid in norm_bench[b]]
            dom_scores[dom] = round(sum(scores) / len(scores), 1) if scores else 0
            data_available[dom] = bool(scores)

        variants: list[dict[str, Any]] = []
        for vid in sorted(var_metrics.keys()):
            if vars_by_id[vid]["modelId"] != mid:
                continue
            bmap = var_metrics[vid]
            eff = vars_by_id[vid]["effort"]
            aa = bmap.get("aa-intelligence-index-v5.1.1")
            t3_time = bmap.get("t3-turn-time") or bmap.get("t3-minutes-per-turn")
            t3_cost = bmap.get("t3-cost-per-turn")
            aa_cost = bmap.get("aa-cost-per-task-index")
            tps = bmap.get("aa-output-speed")
            if any(x is not None for x in (aa, t3_time, t3_cost, aa_cost)):
                variants.append(
                    {
                        "variant_id": vid,
                        "effort": eff,
                        "aa_index_v5_1_1": round(aa, 2) if aa is not None else None,
                        "t3_min_per_turn": round(t3_time, 2) if t3_time is not None else None,
                        "t3_cost_per_turn_usd": round(t3_cost, 4) if t3_cost is not None else None,
                        "aa_cost_per_task_usd": round(aa_cost, 2) if aa_cost is not None else None,
                        "output_tps": round(tps, 1) if tps is not None else None,
                    }
                )

        out_models[mid] = {
            "name": models[mid]["name"],
            "dispatch_model_id": dispatch_id,
            "lab": canonical_lab,
            "driver": driver,
            "effort_option": effort_option,
            "domain_strengths_0_100": dom_scores,
            "domain_data_available": data_available,
            "variants": variants,
        }

    return {
        "source": source,
        "snapshot_date": date,
        "generated_at": snap.get("generatedAt"),
        "domains": DOMAINS,
        "models": out_models,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build local model cards from Priors and its benchmark publishers. "
        "Scores have their own reuse terms. Do not republish the generated file."
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--snapshot", help="Path to local snapshot.json")
    source.add_argument("--fetch", action="store_true", help=f"Fetch live snapshot from {SNAPSHOT_URL}")
    parser.add_argument("--out", default=Path(__file__).resolve().with_name("model_cards.json"), help="Output path")
    args = parser.parse_args()

    if args.fetch:
        with urllib.request.urlopen(SNAPSHOT_URL, timeout=30) as resp:
            raw = resp.read()
    else:
        raw = Path(args.snapshot).read_bytes()

    card_source = SNAPSHOT_URL if args.fetch else LOCAL_SNAPSHOT_SOURCE
    try:
        payload = json.loads(raw.decode("utf-8", errors="strict"))
        cards = build_cards_from_snapshot(payload, source=card_source)
    except SnapshotDateError as error:
        parser.error(str(error))
    except (
        AttributeError, KeyError, OverflowError,
        RecursionError, TypeError, ValueError,
    ):
        parser.error("Invalid snapshot data")
    Path(args.out).write_text(json.dumps(cards, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {args.out} ({len(cards['models'])} models, snapshot_date={cards['snapshot_date']})")


if __name__ == "__main__":
    main()
