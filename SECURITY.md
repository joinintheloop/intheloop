# Security

In the Loop runs AI agents on your Mac with access to your projects, so guardrails matter. The builder has no shell, its writes are confined to the project's `site/` folder, and the app, not the model, owns git (ADR-003). `npm run redteam` checks these against the real builder.

## Reporting a problem
Please report security issues privately through GitHub's **Report a vulnerability** button (the repository's Security tab), not in a public issue. Include what you did, what happened, and a project or transcript that reproduces it if you can. You'll get a reply within a week.

Especially useful:
- a way for the builder or host to read or write outside the project, run a command, or change its own permissions;
- a page shown on the stage that can reach the app or your files;
- anything that sends your words, files or audio off your Mac beyond the Claude API calls the app makes.
