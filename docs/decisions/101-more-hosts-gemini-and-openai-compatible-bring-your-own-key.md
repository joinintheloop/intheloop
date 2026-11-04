# 101: More hosts: Gemini and OpenAI-compatible, bring your own key

- **Status:** accepted
- **Date:** 2026-11-03
- **Lifts:** ADR-097's "Gemini only on test loops", for a person who set up their own key and agreed to what leaves the Mac. **Works with:** ADR-076 (Haiku or Sonnet), ADR-097 (the provider seam), ADR-099 (the host lab)

## Context
The owner: "I want to make it have 1 default host, but then in settings more customizable. Default is on Claude only, but settings ability to tap into Gemini, [others]. It should be flexible enough to let users choose. Goal is to make it easy to get started, strong default that just works out of the box, but also friendly settings to adjust." The repository will be opened later, so this has to work as bring-your-own-key with no lock-in. ADR-097 put the host behind a seam and let Gemini host only synthetic test loops, because the only key was on a free tier that may train on what it's sent. A person's own key, chosen knowingly, is a different case.

## Options
1. **One OpenAI-compatible provider, plus Gemini's native one.** Chat Completions with function calling is what OpenAI, OpenRouter, Groq, Mistral, Ollama, LM Studio and Google's own OpenAI endpoint all speak, so one provider covers them; a preset only fills in the base URL. Pro: two connections cover nearly everything, and the native Gemini provider is already measured. Con: each server's quirks (token limit names, `stream_options`, Gemini's thought signatures) live in one adapter.
2. **A provider per vendor** (OpenAI, Anthropic API, Mistral, …). Pro: each can use its native features. Con: many adapters to keep working, for small differences.
3. **An LLM router library** (LiteLLM-style). Pro: less code. Con: a dependency between our guard and the server, and an install for the person.

And for where the choice lives: in `models` next to `models.host` (one active provider), or a `hosts` block that keeps each connection's settings.

## Choice
1, with no new dependency: `providers/openai-compat.ts` (plain fetch and server-sent events) maps streamed text, tool-call argument fragments, usage and errors to `HostEvent`s exactly as `gemini-text` does, through the same `ToolDispatcher`, guard, ledger and fallback. Anything else the server puts on a call (Gemini's `extra_content` thought signature) is sent back unchanged.

- **Default unchanged.** Claude (Haiku) on the person's Claude login, nothing to set up. Settings › Account › Who hosts keeps Haiku / Sonnet on top; a collapsed **More hosts** below holds two cards, Gemini (own key, model with suggestions) and OpenAI-compatible (server presets, address, model; no key for a server on this Mac). Choosing Haiku or Sonnet is going back to Claude.
- **Config, additive:** `hosts: { use: 'claude'|'gemini'|'openai-compatible', gemini: {model, consentAt, consentFor}, openai: {baseUrl, model, consentAt, consentFor} }`. A `hosts` block rather than one `models.hostProvider`, so switching between the two keeps each one's settings. Absent, or a hand edit that doesn't parse: Claude.
- **Consent is recorded and checked.** Each card says plainly what leaves the Mac (this loop's files and the conversation; not About me, memory, other loops, pictures or screen shares) and that free tiers may train on it; "Agree and host with …" records `consentAt` and `consentFor` (the notice's version and the server's host). `settingsHost` checks it when every meeting starts: a new server, or a new notice, means Claude hosts until they agree again. ADR-097's data scoping is unchanged (`projectOnly` context, no pictures, slimmed tools), and a shared loop is always Claude.
- **Keys** live in the macOS Keychain only, written by the service through `security -i` on stdin (never in a process's arguments): Gemini as `inloop` / `inloop-gemini-api-key` (the bench's item), an OpenAI-compatible key per server host (`inloop-openai-compatible-api-key` / `api.groq.com`), so a key is only ever sent to the server it was saved for. The window gets the last four characters. Keys are scrubbed from errors and never traced.
- **Test** does one short streamed exchange with nothing of the person's in it and reports the time to first words, or the error in plain words (key refused, unknown model, rate limit, can't reach a local server).
- **The phone** shows the Claude choices as before, plus the Mac's other host as one more choice when it's set up (`voice.hosts`, optional fields, so older phones show it like any choice); picking a Claude goes back to Claude, and picking the other host works only if it's already agreed to on the Mac. Keys and setup stay on the Mac.
- **Unchanged:** two failures in a meeting and Claude takes over; the worker that does the real work is always Claude; Gemini Live stays bench-only; the bench's free-key path still needs a test loop. The lab and bench take `openai:<model>` (address in `INLOOP_OPENAI_BASE_URL`, default Gemini's OpenAI endpoint on the free key) and `gemini-text:<model>`.

## Why
A strong default that needs nothing, and a choice that's honest about what it costs in privacy, recorded so the app can hold the person to exactly what they agreed to. One adapter for the common API keeps the surface small enough to keep working as servers change. Revisit when a host earns a place as a default on the bench (ADR-099), or if the person wants pictures or their brain sent to their own host, which would need its own notice and ADR.
