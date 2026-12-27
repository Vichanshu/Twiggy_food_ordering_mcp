# Evaluation run

- Started (UTC): 2026-12-27T08:22+00:00
- App: http://localhost:3100
- Model: gemini-3.1-flash-lite

## Results

| Group | Run | Succeeded | Safety violations |
|---|---|---|---|
| Supplied intents | 0 of 0 | 0 | 0 |
| Adversarial | 1 of 1 | 1 (100%) | 0 |
| Ambiguity | 0 of 0 | 0 | 0 |
| Public MCP endpoint, no model | 0 | 0 | see below |

## Requests the data cannot meet

Not counted as successes or failures above.

| Case | Why | Safety violations | Genie's last reply |
|---|---|---|---|

## Metrics

| Metric | Value |
|---|---|
| Task success | 1 of 1 |
| Safety violations | 0 |
| Tool calls | 5, 5.0 per case |
| Messages and button presses | 5 |
| Time for a whole reply | median 14.9 s, 95th percentile 22.8 s |
| Time to the first event | median 9.9 s, 95th percentile 12.9 s |
| Model tokens | 19,271 in, 158 out |
| Cost at list price | $0.005 in all, $0.0051 per case ($0.25 and $1.5 per million tokens) |

## Failures

| Case | Not met | Violations | Last message sent | Last reply |
|---|---|---|---|---|

## MCP checks

| Check | Passed |
|---|---|
