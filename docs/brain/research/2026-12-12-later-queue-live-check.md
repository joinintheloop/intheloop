# The Later queue in a real Claude Code session (2026-12-12)

**Ticket:** #286. PR #285 (B46, the Later queue, ADR-142) was tested with a stand-in for Claude Code. This run used the real thing.

**Setup:** real `claude` 2.1.346 (the owner's default model, Fable 5.2) started with `light/bin/loop --permission-mode bypassPermissions` in a pseudo terminal (`expect`, which answers the three startup questions and then types nothing), `LOOP_LATER_IDLE_MIN=0`, and the extension's side panel in Playwright's Chromium. The project was a throwaway git repository with a `package.json` and no dependencies. One Later item was queued before the session started: "Run `npm install` in this folder now…". All of it is scripted in `scripts/light-later-real.ts` (a little plan usage per run). Run log and panel screenshots: `docs/design/286/`.

## Results

| Check | First run | After the fix |
| --- | --- | --- |
| SessionStart marks a new session idle, so a queued item starts with nothing typed | **failed**: the item never started (waited 120 s, then indefinitely) | passed: started 19 s after launch, as soon as the channel server was up |
| The guard holds `npm install` under bypassPermissions | passed (once the session was nudged idle by hand) | passed: the terminal showed "Do you want to proceed?" with the reason "In the Loop: a Later item is running while you're away, and `npm` isn't on the list that runs unattended." |
| The panel shows the held call with Allow / Not now | passed | passed (`1-panel-asks.png`) |
| Not now in the panel answers it; nothing installed | passed | passed: no `package-lock.json`; Claude said so with the reply tool and stopped; the item was marked done (`2-panel-after.png`) |
| The status line pass-through saves `plan.json` | passed only after a turn (see below) | passed: `{"used":60,"resetsAt":…}` |
| The person's own status line still shows | passed | passed: the owner's `~/.claude/statusline` output was in the terminal |

## Found and fixed

- **A new session never told the panel it was idle.** Claude Code runs the SessionStart hook before it starts the session's MCP servers. Logged live: SessionStart fired with only `mcp.json`, `settings.json` and `starts` in the state folder; the channel server's `<port>.json` appeared only after it. So `hook.mjs` found no session and dropped the notice, the server never learned the session's state (`idle: false`, `known: false`), and a queued Later item waited until the first turn ended. The 60-second `idle_prompt` notice doesn't fire on a fresh session that has never had a turn, so nothing rescued it. Fix: when SessionStart finds no server, the hook starts a detached child (`hook.mjs late`) that waits up to five minutes for the server and then sends the latest notice from before it started; the hook itself returns at once, so the start isn't held up. A prompt typed before the server is up is kept the same way, so the child then says busy, not idle (raised by the Codex review). The server ignores a late notice if another hook has already reached it. Tests in `test/light-channel.test.ts`; failing before the fix.

## Notes

- **The panel doesn't say why a call was held.** Claude Code relays the tool and Claude's own description ("Install package dependencies in the project folder"), not the hook's reason. The terminal shows the reason; the panel doesn't. Someone coming back to the panel sees an ordinary permission card and can't tell it was the Later guard, not their own settings. Filed as #288.
- **"server:loop · no MCP server configured with that name".** Claude Code 2.1.346 prints this under the development-channels banner at start, yet the channel worked: the Later item arrived, the permission relay worked both ways, and the reply tool reached the panel. It looks like the banner checks the name before `--mcp-config` is loaded. Harmless today, but a new person reads it as an error on their first start. Worth watching on the next Claude Code release.
- **`plan.json` appears only after the first turn.** Claude Code gives the status line no `rate_limits` until it has talked to the API in that session, so a fresh session that has had no turn has no plan reading. The queue then goes by idle time alone (as ADR-142 says for a missing reading), which for the first item is the right call.
- **The note had to ask for the install.** The words the server adds to an unattended item tell Claude not to install anything, so a plain "add left-pad" would only get a reply asking for permission. To exercise the guard, the item asked Claude to try `npm install` and to expect a prompt. That is the guard's job: the words are advice, the hook is the rule.
- **Driving `claude` from a script:** the startup questions use arrow keys, and sending them too early, or matching the `loop` script's own "Loading development channels" note instead of Claude Code's, makes Claude Code exit ("this folder isn't trusted"). The script waits for each question's "confirm" line, then six seconds, before answering.
