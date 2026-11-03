# 073: The Voice lab: every phone voice side by side, scored, and chosen

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner, 2026-11-01: "i want to see examples of the different speech options for phone -- so I can test what is best and judge; maybe make my phone app have screens -- like developer screens to see and judge options". And: "the app needs a good experience -- needs a realistic voice".

In a meeting on the iPhone, Claude speaks each sentence in the Mac's natural voice (Kokoro, chosen in Settings), fetched over the Wi-Fi from `GET /v2/speech?text=` (ADR-070). Away from home, or when the Mac is slow, the phone reads it with the best English `AVSpeechSynthesizer` voice installed. Nobody could hear those options next to each other, and the phone's own voice couldn't be chosen at all.

## Options and choices
**Where it lives.** (A) You › Developer › Voice lab: a quiet "Developer" row at the very bottom of You opens a Developer screen that lists judging screens, starting with this one. (B) A section in You › Voice (that screen is the Mac's meeting voice; mixing a test bench into it makes it busier for everyone). (C) A hidden gesture (undiscoverable, and the owner asked for screens). **A**. It's a fifth thing in You, not a fifth screen of the app (ui-principles), and it stays out of the way.

**What it plays.** The same three short lines in every voice: a greeting with the person's first name, a sentence with a number and a name, and a question. Fixed lines so only the voice differs. Options: every natural voice the Mac lists in the settings snapshot (not "Mac voice", the system one, which the Mac can't send as audio), this iPhone's default voice and every Enhanced or Premium voice installed for the person's language, and a Personal Voice when one is allowed. With no Enhanced or Premium voice it says where to download one (Settings › Accessibility › Spoken Content › Voices). Personal Voice is asked for only from its own button on this screen.

**Fetching a Mac voice.** (A) The same endpoint with an optional `&voice=<id>`, served outside a meeting, made fresh each time (never from the meeting's cache), so the time the phone measures is what making it takes. A Mac that hasn't loaded its model loads it first (up to 25 s). Refused with 409 while a meeting runs on the Mac (its voice is busy there). The Mac says so with a new capability, `voice-lab`; without it the phone says to update the Mac and offers only its own voices. (B) A new endpoint (more surface for the same thing). (C) Bundling recorded samples in the app (not what the Mac really makes, and no timing). **A**. Old Macs ignore an unknown query parameter, but they'd answer with Claude's meeting voice or 404, so the phone never sends `voice=` to a Mac without `voice-lab`.

**Speed.** Each Mac voice shows how long its first line took to arrive, measured on the phone from request to WAV (Wi-Fi and making it). The next two lines are fetched one after the other while the first plays, as in a meeting.

**Recording scores.** (A) Scores (1–5) are kept on the phone and also sent as a new phone method, `voice:rate`, which the Mac appends as one JSON line to `.inloop/voice-lab.jsonl` under the In the Loop home: option, kind, name, score, first-line time, and when. (B) A field in the settings snapshot (round-trips scores the Mac never uses, and the snapshot is shared by every phone). (C) The phone only (the owner judges across days and phones; a file on the Mac is where the other evidence already lives). **A**: the simplest additive path. It is a command, so a retry doesn't write the line twice.

**"Use this voice".** A Mac voice sets the Mac's voice with the existing `voice:set` (and so also the Mac's own meetings, as You › Voice does). An iPhone voice or Personal Voice is stored on the phone and reads every meeting on this iPhone, even on the Mac's Wi-Fi; choosing a Mac voice again goes back to the Mac's voice when it can, and keeps the chosen iPhone voice for away from home, marked "Away from home" in the lab. (B) An iPhone voice only as the fallback (then "Use this voice" on a phone voice would do nothing you could hear at home). (C) A separate fallback picker (one more control for the same choice).

## Fixtures
The fixture Mac says `voice-lab` and answers each line with silence as long as the line takes to say, after a wait that differs by voice, so the screen, its timings and the UI test work in the simulator. `voice:rate` answers `recorded`.

**Protocol:** still 2. ADDITIVE: the `voice-lab` capability, `voice=` on `GET /v2/speech`, the `voice:rate` method. **Data model:** ADDITIVE: `.inloop/voice-lab.jsonl` on the Mac; `voiceLab.prefs` in the phone's UserDefaults.
