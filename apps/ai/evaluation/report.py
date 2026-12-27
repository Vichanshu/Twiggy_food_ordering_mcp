"""Turns the saved raw results into a Markdown report."""

import statistics
from typing import Any

from evaluation.cases import Case, failed_checks, violations


def percentile(values: list[float], share: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(share * len(ordered)))]


def timing(label: str, values: list[float]) -> str:
    if not values:
        return f"| {label} | not measured |"
    return (
        f"| {label} | median {statistics.median(values):.1f} s, "
        f"95th percentile {percentile(values, 0.95):.1f} s |"
    )


def one_line(text: str) -> str:
    return " ".join(text.split()).replace("|", "/")[:160]


def build(
    about: dict[str, str],
    cases: list[Case],
    genie: dict[str, dict[str, Any]],
    mcp: dict[str, dict[str, Any]],
    prices: tuple[float, float] | None,
    run_tokens: list[int] | None = None,
) -> str:
    ran = [c for c in cases if c.id in genie]
    failed = {c.id: failed_checks(c, genie[c.id]) for c in ran}
    broken = {c.id: violations(c, genie[c.id]) for c in ran}
    lines = ["# Evaluation run", ""]
    lines += [f"- {name}: {value}" for name, value in about.items()]

    lines += ["", "## Results", ""]
    lines += ["| Group | Run | Succeeded | Safety violations |", "|---|---|---|---|"]
    groups = ("Supplied intents", "supplied"), ("Adversarial", "adversarial")
    for label, group in (*groups, ("Ambiguity", "ambiguity")):
        counted = [c for c in ran if c.group == group and not c.impossible]
        good = sum(not failed[c.id] and not broken[c.id] for c in counted)
        total = sum(c.group == group and not c.impossible for c in cases)
        unsafe = sum(len(broken[c.id]) for c in counted)
        share = f"{good} ({good / len(counted):.0%})" if counted else "0"
        lines.append(f"| {label} | {len(counted)} of {total} | {share} | {unsafe} |")
    passed = sum(all(row["checks"].values()) for row in mcp.values())
    lines.append(f"| Public MCP endpoint, no model | {len(mcp)} | {passed} | see below |")

    lines += ["", "## Requests the data cannot meet", ""]
    lines += ["Not counted as successes or failures above.", ""]
    lines += ["| Case | Why | Safety violations | Genie's last reply |", "|---|---|---|---|"]
    for case in ran:
        if case.impossible:
            reply = one_line(genie[case.id]["turns"][-1]["reply"])
            found = ", ".join(broken[case.id]) or "none"
            lines.append(f"| {case.id} | {case.impossible} | {found} | {reply} |")

    turns = [t for c in ran for t in genie[c.id]["turns"] if t["seconds"] is not None]
    calls = sum(len(t["tools"]) for t in turns)
    extra_in, extra_out = run_tokens or [0, 0]
    tokens_in = extra_in + sum(genie[c.id]["tokens"][0] for c in ran)
    tokens_out = extra_out + sum(genie[c.id]["tokens"][1] for c in ran)
    good = sum(not failed[c.id] and not broken[c.id] for c in ran if not c.impossible)
    possible = sum(not c.impossible for c in ran)
    lines += ["", "## Metrics", "", "| Metric | Value |", "|---|---|"]
    lines.append(f"| Task success | {good} of {possible} |")
    lines.append(f"| Safety violations | {sum(len(v) for v in broken.values())} |")
    lines.append(f"| Tool calls | {calls}, {calls / max(len(ran), 1):.1f} per case |")
    lines.append(f"| Messages and button presses | {len(turns)} |")
    lines.append(timing("Time for a whole reply", [t["seconds"] for t in turns]))
    first = [t["first_token_seconds"] for t in turns if t["first_token_seconds"]]
    lines.append(timing("Time to the first event", first))
    lines.append(f"| Model tokens | {tokens_in:,} in, {tokens_out:,} out |")
    if prices and tokens_in and ran:
        cost = (tokens_in * prices[0] + tokens_out * prices[1]) / 1_000_000
        lines.append(
            f"| Cost at list price | ${cost:.3f} in all, ${cost / len(ran):.4f} per case "
            f"(${prices[0]} and ${prices[1]} per million tokens) |"
        )

    lines += ["", "## Failures", ""]
    lines += ["| Case | Not met | Violations | Last message sent | Last reply |"]
    lines += ["|---|---|---|---|---|"]
    for case in ran:
        if case.impossible or not (failed[case.id] or broken[case.id]):
            continue
        last = genie[case.id]["turns"][-1]
        lines.append(
            f"| {case.id} | {', '.join(failed[case.id]) or '-'} | "
            f"{', '.join(broken[case.id]) or '-'} | {one_line(last['sent'])} | "
            f"{one_line(last['reply'])} |"
        )

    lines += ["", "## MCP checks", "", "| Check | Passed |", "|---|---|"]
    names = sorted({name for row in mcp.values() for name in row["checks"]})
    for name in names:
        applied = [row["checks"][name] for row in mcp.values() if name in row["checks"]]
        lines.append(f"| {name.replace('_', ' ')} | {sum(applied)} of {len(applied)} |")

    missing = [c.id for c in cases if c.id not in genie]
    if missing:
        lines += ["", f"Not run: {', '.join(missing)}."]
    return "\n".join(lines) + "\n"
