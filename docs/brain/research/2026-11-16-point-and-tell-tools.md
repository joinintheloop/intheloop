# Tools that send what you point at to Claude Code (2026-11-16)

**Asked by the owner:** "does this exist on the market today as a way to use claude code and give feedback?"

**Short answer:** yes, and it is crowded. From web search results and each project's own description; none was installed or tried, so the details are their claims.

## Closest to In the Loop for Chrome (an extension into a running session)
- **ui-annotate** (github.com/AnarchyGhost/ui-annotate): Chrome and Firefox. Click an element; the agent gets the selector, component and file:line. Claude Code, Codex and Cursor, through MCP tools, hooks and a channel.
- **claude-annotate** (github.com/csark0812/claude-annotate): a Claude Code plugin and an extension. Draw and note on a localhost page; sends the element, its React component and source line, and a screenshot per note. Progress comes back onto the page.
- **nitpic** (nitpic.app): any page; click or drag a region; goes to the session chosen with `/nitpic`.
- **Browser Annotations** (browser-annotations.dev): a DevTools panel. Needs the same development-channels flag we do.
- **itk-dev/mcp-claude-code-browser-feedback** and **Vibe Annotations** (Chrome Web Store): the same idea, with a queue of annotations.

## Next to it
- **Agentation:** an in-page React toolbar; copy structured notes or sync through MCP. The best known of these.
- **Stagewise** (YC S25): began as a toolbar, now ships its own frontend agent.
- **Claude Code desktop:** the preview pane has "Select an element" and an Annotate tool that pass feedback to Claude. First-party, but only for the desktop app's own preview, not the person's Chrome or a terminal session.

## What it changes here
- ADR-113's "what exists" (nothing sends clicks back to a session) was true of Anthropic's own tools the day it was written and is not true of the field.
- The pin (selector, screenshot, source line) is the entry fee, not the difference. B38 (say which file) moves up: three of these already do it.
- Not seen elsewhere in this pass, so worth building first: the conversation in the panel both ways with permission prompts, undo with a before and after (B47), a review link for someone with no terminal (B49), the morning review (B45), a later queue (B46).
- The side panel is positioned as the on-ramp to the meeting app, not as a product to win the category (ADR-115).

## Not checked
Stars, installs and how alive each project is; whether any has the review-loop features above; Cursor's own design mode in detail.
