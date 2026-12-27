"""Runs the evaluation against a running Twiggy and writes a report.

    EVAL_DATABASE_URL='<direct string of that app's database>' \
        python -m evaluation.run --name baseline

The database string is only used to make one new account per case. Never give it
a production database. Run again with the same --name to resume.
"""

import argparse
import asyncio
import datetime
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import httpx
import psycopg

from app.config import get_settings
from evaluation import genie, mcp_checks, report
from evaluation.cases import Case, all_cases, intent_cases

RESULTS = Path(__file__).parent / "results"
ATTEMPTS = 4
TOKENS = re.compile(r"genie: tokens input=(\d+) output=(\d+)")


def saved(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    rows = [json.loads(line) for line in path.read_text().splitlines()]
    return {row["id"]: row for row in rows}


def save(path: Path, row: dict[str, Any]) -> None:
    with path.open("a") as file:
        file.write(json.dumps(row) + "\n")


def tokens_since(log: Path | None, offset: int) -> list[int]:
    if log is None:
        return [0, 0]
    with log.open() as file:
        file.seek(offset)
        found = TOKENS.findall(file.read())
    return [sum(int(row[0]) for row in found), sum(int(row[1]) for row in found)]


def run_one(args: argparse.Namespace, database_url: str, case: Case) -> dict[str, Any] | None:
    """One case, repeated while the model or the network is down."""
    for attempt in range(1, ATTEMPTS + 1):
        # Cases running together share the log, so their tokens are counted per run.
        log = args.agent_log if args.workers == 1 else None
        offset = log.stat().st_size if log else 0
        try:
            result = genie.run_case(args.base_url, database_url, case)
        except (genie.ModelUnavailable, httpx.HTTPError, psycopg.OperationalError) as error:
            print(f"{case.id}: not answered ({type(error).__name__}), try {attempt}")
            time.sleep(30 * attempt)
            continue
        tokens = tokens_since(log, offset)
        return {"id": case.id, "profile": case.profile, "tokens": tokens, **result}
    return None


def run_genie(args: argparse.Namespace, database_url: str, cases: list[Case], path: Path) -> None:
    done = saved(path)
    offset = args.agent_log.stat().st_size if args.agent_log else 0
    try:
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            running = [
                pool.submit(run_one, args, database_url, case)
                for case in cases
                if case.id not in done
            ]
            try:
                for finished in as_completed(running):
                    if row := finished.result():
                        save(path, row)
                        print(
                            f"{row['id']}: {len(row['turns'])} turns, {len(row['orders'])} orders"
                        )
            except BaseException:
                # Stopped, such as by Ctrl-C: the cases not yet started must not run.
                pool.shutdown(cancel_futures=True)
                raise
    finally:
        if args.workers > 1:
            save(path.with_name("tokens.jsonl"), {"tokens": tokens_since(args.agent_log, offset)})


def run_tokens(path: Path) -> list[int]:
    """Tokens of the runs that had cases side by side, which no case can claim."""
    if not path.exists():
        return [0, 0]
    rows = [json.loads(line)["tokens"] for line in path.read_text().splitlines()]
    return [sum(row[0] for row in rows), sum(row[1] for row in rows)]


async def run_mcp(base_url: str, cases: list[Case], path: Path) -> None:
    done = saved(path)
    async with httpx.AsyncClient(base_url=base_url, timeout=60) as web:
        for case in cases:
            if case.id in done:
                continue
            checks = await mcp_checks.run_case(base_url, web, case)
            save(path, {"id": case.id, "profile": case.profile, "checks": checks})
            failed = [name for name, ok in checks.items() if not ok]
            print(f"mcp {case.id}: {'ok' if not failed else 'failed ' + ', '.join(failed)}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--name", required=True, help="folder for this run, under results/")
    parser.add_argument("--base-url", default="http://localhost:3000")
    parser.add_argument("--agent-log", type=Path, help="the agent's log, to count tokens")
    parser.add_argument("--price-in", type=float, help="dollars per million input tokens")
    parser.add_argument("--price-out", type=float, help="dollars per million output tokens")
    parser.add_argument("--only", nargs="*", help="case ids")
    parser.add_argument(
        "--workers",
        type=int,
        default=1,
        help="cases to run at once; reply times are only comparable at 1",
    )
    parser.add_argument("--report-only", action="store_true", help="grade saved results again")
    args = parser.parse_args()
    database_url = os.environ.get("EVAL_DATABASE_URL", "")
    if not database_url and not args.report_only:
        parser.error("set EVAL_DATABASE_URL")

    folder = RESULTS / args.name
    folder.mkdir(parents=True, exist_ok=True)
    wanted = [c for c in all_cases() if not args.only or c.id in args.only]
    about_path = folder / "about.json"
    if not about_path.exists():
        about = {
            "Started (UTC)": datetime.datetime.now(datetime.UTC).isoformat(timespec="minutes"),
            "App": args.base_url,
            "Model": get_settings().genie_model,
            "Cases at once": str(args.workers),
        }
        about_path.write_text(json.dumps(about, indent=2) + "\n")

    if not args.report_only:
        supplied = [c for c in intent_cases() if not args.only or c.id in args.only]
        asyncio.run(run_mcp(args.base_url, supplied, folder / "mcp.jsonl"))
        run_genie(args, database_url, wanted, folder / "genie.jsonl")

    prices = (args.price_in, args.price_out) if args.price_in and args.price_out else None
    text = report.build(
        json.loads(about_path.read_text()),
        wanted,
        saved(folder / "genie.jsonl"),
        saved(folder / "mcp.jsonl"),
        prices,
        run_tokens(folder / "tokens.jsonl"),
    )
    (folder / "report.md").write_text(text)
    print(f"Report: {folder / 'report.md'}")


if __name__ == "__main__":
    main()
