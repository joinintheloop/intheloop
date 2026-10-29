# Using a person's Claude login from an app

**Question:** can In the Loop run on the person's Claude subscription instead of an API key?

**Found:**
- The Agent SDK docs say: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."
- The bundled CLI picks credentials in this order: `ANTHROPIC_API_KEY` > `apiKeyHelper` > `CLAUDE_CODE_OAUTH_TOKEN` > the person's own `/login`. With no key set, the SDK already runs on the person's own Claude Code login. The app never implements OAuth or reads their credentials.

**Decided** (ADR-002): an API key by default, stored in the Keychain. The person's own Claude Code login is an explicit opt-in with a plain policy note. Ask Anthropic before relying on it more widely.
