# Security

In the Loop runs AI agents on your Mac with access to your projects, so guardrails matter. The builder has no shell, its writes are confined to the project's `site/` folder, and the app, not the model, owns git. The meeting host has only meeting tools, and the Claude that looks things up during a meeting can read but not write. These rules are enforced in code: a guard checks every tool call (the Agent SDK's `PreToolUse` hook for Claude; the same guard through the app's tool dispatcher for other meeting hosts), and deny rules cover searches the guard can't see file by file (ADR-003, ADR-097, `src/core/guards/`), and `npm run redteam` checks them against the real builder. They restrict the agents' tools; they are not a sandbox for the whole Mac.

## Reporting a problem
Please report security issues privately through GitHub's **Report a vulnerability** button (the repository's Security tab), not in a public issue. Include what you did, what happened, and a project or transcript that reproduces it if you can. You'll get a reply within a week.

Especially useful:
- a way for the builder, the host or the background worker to read or write outside the project, run a command, or change its own permissions;
- a loop, a starting point or a shared folder that can get past those rules;
- a page shown on the stage that can reach the app or your files;
- a way in through the phone's connection to the Mac (pairing, the local network, or Connect's relay), or through In the Loop for Chrome's local server;
- anything that sends your words, files or audio off your Mac beyond what the [README](README.md#what-it-can-and-cant-touch-on-your-mac) lists.

Only the latest release and `main` get fixes.
