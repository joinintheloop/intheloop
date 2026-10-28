# 007: Show plan usage on a subscription, dollars only on an API key

- **Status:** accepted
- **Date:** 2026-10-28

## Context
M1 and M2 showed the SDK's `total_cost_usd` estimate everywhere: the CLI, the eval scorecard, and a meeting meter that force-closed meetings at $1. On a Claude subscription, nothing is charged per call, so dollar figures are misleading. A per-meeting meter is misleading too, because most usage comes from the builder between meetings, not from the meeting itself (Jack, 2026-10-28).

The SDK emits a `rate_limit_event` for subscription users, with `unifiedWindows.five_hour` and `seven_day` utilization (0–1) and reset times.

## Options
1. Keep dollars, labeled as estimates. Simple, but still implies a charge that never happens.
2. Show tokens only. Honest, but people don't think in tokens, and tokens say nothing about how close they are to a limit.
3. **Billing-aware display:** on a subscription, show plan usage (5-hour and weekly %, with reset times) plus tokens; on an API key or gateway, show estimated dollars.

## Choice
Option 3. `src/core/usage.ts` decides the mode from the auth profile. The runtime records `usage.plan` trace events and the latest plan usage (`~/.inloop/plan-usage.json`). The meeting meter, on a subscription, watches the account-wide 5-hour window: it warns at 80% and asks the host to wrap up at 97%, to leave the builder room to work. Traces keep the SDK's dollar estimate, labeled as an estimate, because `maxBudgetUsd` run guards use it.

## Why
- It matches what the person actually spends: their plan's limits, shared between meetings and building.
- Nothing is hidden: tokens per run are always shown, and API users still get dollars.
- **Supersedes** the meeting dollar soft limit for subscription users (the M1 design).
