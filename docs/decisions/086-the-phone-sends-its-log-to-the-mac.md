# 086: The iPhone keeps a structured log and sends it to the Mac

- **Status:** accepted
- **Date:** 2026-11-01

## Context
On 2026-11-01 three agents couldn't explain bugs in the owner's iPhone meetings (the voice switching to the system voice, Claude's echo taken as his line, the stage not updating) because the phone's logs lived only in iOS's unified log on his iPhone. The Mac's own side is in `~/Library/Logs/In the Loop/shell.log`, which an agent can read. The owner said yes to the phone sending its logs to the Mac.

It's a product, so what goes in the log matters: the phone hears everything said in a meeting.

## Options
**Where the log lives**
- A. **On the person's own Mac**, beside shell.log, sent over the transports the phone already uses (the Wi-Fi bridge; Connect's end-to-end encrypted relay away from home).
- B. A crash/log service (Sentry, Firebase Crashlytics). Easier to search across users, but it sends meeting details to a third party and a cloud bill; against "your work stays on your Mac".
- C. Only on the phone, shared by hand (a "Send log" button). No new protocol, but the agents debugging can't reach it, which is the problem.

**How it travels**
- A. **A new phone method, `log:append`**, a batch of numbered lines, answered with the last seq kept. Additive; PROTOCOL stays 2.
- B. A command in the ledger. The ledger keeps every command for 30 days; log batches would crowd it, and seq numbers already make resends harmless.

**What a line may say**
- A. **Lengths, ids and timings by default; words only with a Developer switch** (You › Developer › Detailed meeting logs).
- B. Always the words. Most useful for debugging, and wrong for a product: the log outlives the meeting and copies the transcript somewhere new.

**The phone's events in the run trace**
- A. **No: phone.log carries the run id**, and `inloop phone-log --meeting <run_…|mtg_…>` finds the meeting's window from its trace and merges both sides.
- B. Write phone lines into `<project>/runs/<run>.jsonl`. The trace's `seq` and order belong to one writer (the host's session), lines can arrive after the run ended (caught up after a reconnect), and the run files are the model's record that evals replay; mixing a device log into them muddies all three.

## Choice
A, A, A, A.

- **InLoopKit `Log/`**: `PhoneLog.shared` with `PhoneLogger(category)` (voice, audio, recognizer, transport, meeting, stage, ui, pip, connect, app, screen; levels debug, info, warn, error). It replaces the app's `os.Logger`s and still writes to the system log. `LogStore` appends JSON lines to `Application Support/InLoop/logs/phone.jsonl` on a background queue (never on the main actor), rotates at 512 KB and keeps four files (~2 MB), numbers each line with a `seq` that survives relaunches, and keeps an `install` id and the last acknowledged seq in `state.json`. Lines the Mac never acknowledged are sent after a relaunch. `PhoneLog.said(text)` is how a line mentions something said: "42 chars", or the words with Detailed meeting logs on. Each line carries the meeting's loop and a phone-made meeting id (`p…`) from joining to leaving.
- **`LogShipper`**: sends the lines after the last acknowledged one, at most 24 KB of JSON and 400 lines a batch (a sealed Connect command is at most 64 KB of base64; `CloudTransport.fitsCommand` checks it in the tests), every 5 s on the Wi-Fi and once a minute through Connect (each call there is two relay writes), and at once when a meeting ends on the phone or the app leaves the foreground. Only to a Mac that lists `logs`. A failed batch stays and goes after the next connect.
- **The Mac**: `PhoneHub` answers `log:append` from a paired caller only (it's not in the ledger), and `PhoneLogSink` (`src/phone/phone-log.ts`) drops lines at or below the last seq kept per install (`phone-log.state.json`), writes the rest to `phone.log` as `<time> <LEVEL> <category> [dev=… loop=… mtg=… run=… meeting=… #seq] message`, and rotates at 2 MB, keeping three old files. The run and meeting ids come from a `MeetingBook` of the meetings this service ran (the service now notes them from the meeting's first trace event, `liveMeeting().runId`), matched by loop and time, so lines caught up after the meeting still find it. The folder is `INLOOP_LOG_DIR`, else a set `INLOOP_HOME`'s `.inloop/logs` (a smoke run never writes into the owner's), else `~/Library/Logs/In the Loop`.
- **Reading**: `inloop phone-log [--meeting <id>] [--since 1h] [--category voice,recognizer] [--loop <name>] [--phone-only]` prints phone.log merged with shell.log in time order. shell.log's service lines have no time of their own and take the line before's.

What's logged: the voice chosen for a meeting and why, each sentence (Mac or iPhone voice, ms from asking to sound, length), Mac-voice retries and the switch to the iPhone's voice with its reason; recognizer first partials, finals with partial and echo counts, echo drops, failures, typed lines; barge-ins and cut-offs; stage updates received and each stage picture shown (size, ms) or failed; the audio route, interruptions, leaving the app, pause and resume, picture in picture; connects, lost connections and retries.

## Why
- The people (and agents) fixing a phone meeting can read both sides of it, in order, from one command, right after it happened.
- Nothing new leaves the person's devices: the Mac is theirs, and Connect only ever sees sealed blobs.
- Words stay out by default, so turning logging on for everyone costs no privacy; a developer can turn them on for one session.

## Consequences
- The phone does a little more work in meetings: a lock and an append per line, with file writes and the batch's JSON off the main actor. Recognizer partials are counted, not logged one by one.
- Through Connect, a meeting adds about one relay call a minute (two document writes), well inside the free tier.
- No App Store privacy label change: the log isn't collected by us; it goes to the person's own Mac (as notes and saves already do). The privacy manifest's comment says so.
- Lines use the phone's clock; the merge assumes both clocks are set by the network (they are on iOS and macOS by default).
