# 151: Builds run on Opus 5.6, with Opus 5.5 behind it

- **Status:** accepted
- **Date:** 2026-12-22
- **Works with:** ADR-021 (the person's own Claude Code), ADR-076 (who hosts)

## Context
Ticket #294. The builder was pinned to Opus 5.5. Opus 5.6 needs Claude Code 2.1.354 or later, and the installed Agent SDK (0.3.312) brought 2.1.312. Two things can also keep Opus 5.6 from a person: an Enterprise plan has it off until an admin turns it on, and it isn't offered to an organization with zero data retention.

## Options when Opus 5.6 is refused
1. **Fail, and say why.** Honest, but the person has just given a whole meeting and gets nothing for it.
2. **Ask for the model first.** One more call before every build, for a rare case.
3. **Fall back to Opus 5.5** (chosen). It did this work until today.

## Choice
- The SDK is 0.3.356, and `models.builder` defaults to `claude-opus-5-6`. A builder set in config.json still wins, and has no fallback: someone who chose a model gets that model or the reason.
- Opus 5.5 is passed as the SDK's `fallbackModel`, so Claude Code switches by itself. Tried on 2.1.356 against a stand-in API, it did for all four refusals: a missing model, no permission, a Claude Code too old, and no data retention. It also switches when Opus 5.6 stays overloaded.
- Behind that, `ClaudeAgentRuntime` starts the same prompt over on Opus 5.5 when a run ends with the model itself refused and nothing done yet. The packaged app runs whatever Claude Code the person has (ADR-021), and Claude Code's docs leave some refusals out of its own switch. Usage limits and sign-in trouble are left to the code that already handles them.
- The run's trace says which model worked, and an eval case whose build fell back fails, so one model's work is never scored as another's.

## An older Claude Code
The new SDK hands MCP servers to Claude Code over stdin, and a Claude Code before 2.1.326 stops at that. The packaged app runs the person's own, so anyone with the Brain app connected and an older install would have had every build fail. `ANY_CLAUDE_CODE` (`src/core/runtime/claude.ts`) keeps the command line for servers and settings, which any version reads; neither carries a secret. Checked with real installs and an outside MCP server: with the SDK's default 2.1.312 didn't start, and with this 2.1.280 and 2.1.312 both ran a host and a builder session.

## Effort
Builds drop from `high` to `medium`; live edits were already there.

| | 5.5 high (before) | 5.6 high | 5.6 medium (chosen) |
|---|---|---|---|
| Nine build cases, one round: mean time | 269 s | 310 s | 201 s |
| mean tokens | 871k | 806k | 530k |
| mean cost at API prices | $1.17 | $1.57 | $1.12 |
| mean picture grade (0 to 1) | 0.79 | 0.74 | 0.78 |
| Website case, final rubric | 3 of 3 (0.88) | 3 of 3 (0.87) | 3 of 3 (0.86) |
| Website case, first wording | 2 of 2 | 0 of 2 | 1 of 3 |

The other cases (asking for a folder, picking formats, feedback that sticks, three logo cases) passed in every finished run of all three. Once the reasons bug below was fixed, `builder-addresses-feedback` passed 3 of 3 live at 5.6 medium. High bought nothing the cases can see, for about half as long again. These are small samples: they show no drop, not a gain. Someone who falls back to Opus 5.5 also builds at medium, which wasn't measured; `effort.builder` in config.json puts it back.

## What the evals first got wrong
- **Reasons.** `reason_coverage` failed on Opus 5.6 every time (77 to 89%) and on 5.5 in one run of three. Claude Code now returns a tool's result while the rest of the response is still arriving, and the trace cleared the stated reason at every result, so a response's second edit onward read as unexplained. Opus 5.6 makes more edits per response, so it lost more. The reason now holds until the next response. Re-mapped offline, all 20 recorded runs, both models, are at 100%. Many of those reasons come from Claude's summarized thinking and not from a written `Reason:` line, more so on 5.6; the trace labels which.
- **The website rubric.** It allows two typefaces, and the grader counted the hand-drawn shop sign as a third; on the phone it marked down placeholders that the desktop rubric calls correct. Both are now spelled out. All three setups were run again on the new wording.
- **The spreadsheet case** fails on both models, because the grader sees one sheet of several (#305).

## Privacy
Opus 5.6 needs 30-day retention at Anthropic. Our privacy page says what goes to Anthropic and that Anthropic's own policy covers it there. It promises nothing about how long, so nothing in it had to change.
