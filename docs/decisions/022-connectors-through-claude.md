# 022: Outside tools come from the person's own Claude connectors

- **Status:** accepted
- **Date:** 2026-10-29

## Context
ADR-019 chose Google Docs, Slides and Sheets for documents, decks and sheets, with Google as an export step "later". The plan was the app's own Google sign-in: an OAuth client in a Google Cloud project, a consent screen, Google's review, and tokens the app would store.

Most people who run In the Loop already have Claude, and claude.ai has connectors: Google Drive, Docs, Sheets, Slides, Gmail, Calendar, Slack and more, each connected once in Claude's settings. Since ADR-021 the app runs the person's own Claude Code, and an Agent SDK session on their Claude login sees those connectors (`claudeai` scope). Measured on the owner's Mac: nine connectors listed, Drive with 11 tools, connected a few seconds after the session starts.

The owner asked "can I use claude connector for the tools like google?" and then said "yes build with claude connectors, and overall goal is claude / ai connectors fully".

## Options
1. **The app's own integrations,** one OAuth client per service.
2. **Connectors through the person's Claude,** with a model choosing the tool calls.
3. **Connectors through the person's Claude, called by the app with no model turn.**

## Choice
Option 3 for actions the app decides on, and connectors as the direction for every outside tool.
- **No integrations of the app's own.** No OAuth clients, no tokens, no Google Cloud project. What the person has connected in Claude is what the app can use. The Google Cloud project made earlier isn't needed.
- **Calls go over the SDK's control channel.** `src/core/connectors/session.ts` starts the person's Claude Code with no tools and no prompt, and calls a connector tool with the SDK's `mcp_call` control request (`result_not_for_model`). So there is no model turn: a call costs nothing, the app's content reaches Google byte for byte, and no model holds these tools. The SDK doesn't wrap `mcp_call` in a public method yet, so the client uses the query's internal `request`, and says to update Claude Code if it's missing.
- **The session runs on the person's Claude login** whatever runs their meetings (an API key or the login), because connectors belong to the Claude account and no model is billed.
- **Copy to Google** (`src/core/connectors/google.ts`), in the Work view for the open piece of work:
  - a document goes as HTML, which Drive turns into a Google Doc (headings, bold, lists and tables survive);
  - a sheet goes as its CSV, which Drive turns into a Google Sheet;
  - a deck becomes an empty Google Slides file, then one batch of Slides requests: a title slide, title-and-body slides with real bullets, and speaker notes from `Note:` lines.
- **Each copy is fresh.** The Drive connector can change a file's details but not replace its content, so "Make a fresh copy" makes a new file. `site/` stays the source of truth. `.inloop/exports.json` keeps every copy, and the Work view links the latest.
- **Only work on the shelf** can be copied: the service checks the path against `listWork`, so the window can't name any other file. If the needed tools aren't connected, nothing is called and the app says how to connect Google.
- **Connected tools** on Home lists the person's connectors and their state, from their Claude Code.
- **The host and builder still don't see connectors** (`disableClaudeAiConnectors` in their isolation settings, ADR-005). Giving an agent a connector is a later step, tool by tool, through the guard.

## Why
- Nothing to sign up for, review or store. People connect a tool once in Claude, and every app on their Claude benefits.
- No model in the loop for a copy means no cost, no paraphrasing, and no chance of the model doing something else with Drive.
- **Checked live:** a document, a sheet and a deck exported to the owner's Drive in 2 to 6 seconds each. Read back through the connector, the Doc kept its heading, bold text, list and table; the Sheet had every cell; the deck had three slides with bullets and speaker notes and no leftover blank slide. The test files were then moved to the trash.

## Costs
- Only works for someone on a Claude account with connectors (Pro, Max, Team or Enterprise), with Claude Code signed in to it. API-key-only users can't copy to Google.
- It depends on claude.ai's connectors and their tool names (`mcp__claude_ai_Google_Drive__create_file`). If those change, the copy fails with the connector's own error. Tests pin the names.
- The `mcp_call` request isn't a public SDK method yet.
- Copies don't sync back. Reading comments from a Google copy back into feedback is a next step (`read_file_content` with comments).

## Next, in the same direction
- Booking meetings straight into Google Calendar through the Calendar connector, instead of an invite file (ADR-010).
- "This could've been an email" check-ins through the Gmail or Slack connectors.
- Starting a project from Drive files the person picks.
- Comments on a Google copy coming back as feedback.
