# 010: Calendar invites are files and links, not calendar API access

- **Status:** accepted
- **Date:** 2026-10-28

## Context
M5 asks for calendar invites and `inloop://` deep links: when the host books the next meeting, it should land in the person's calendar, and clicking it should open the app on that meeting. The M5 proposal planned the app's own Google sign-in, with a token in the macOS Keychain.

Looking closer: Google Calendar's event scopes are "sensitive", so a public OAuth client needs Google's app verification before people outside a test list can use it. An open source desktop app can't keep a client secret, so each person running it from source would need their own Google Cloud project. And the app would then hold a long-lived credential to someone's calendar, a new thing to protect. Booking already needs the person's explicit yes (the app asks before `schedule_meeting` books anything), so a click to add the event costs nothing extra.

## Options
1. **Google Calendar API with the app's own OAuth** (the original proposal). The event appears with no extra click. Needs a verified OAuth client, a stored token, and handling for revoked or expired access, and it covers only Google.
2. **The claude.ai Google Calendar connector.** It's tied to the developer's own claude.ai account, and agents in this app deliberately get no account connectors (ADR-005).
3. **A standard .ics file plus a prefilled Google Calendar link.** Opening the .ics shows the event in Calendar.app (which syncs to iCloud, Google or Exchange, whichever accounts are set up), and the Google link opens a filled-in event to save. No credentials anywhere.

## Choice
Option 3. Booking writes `meetings/<booking-id>/invite.ics` and offers both buttons (in the meeting, and on the "building" screen after it). The event carries `inloop://session/<project>/<booking-id>` in its URL field and description. The CLI prints the file path and the Google link.

Links open a **pre-join screen** (what's booked, how many changes are ready, the agenda, Join now), never straight into a meeting with the microphone on. Starting a meeting fulfils the booking that's due (or the one the link named): the booking's record becomes the meeting's, keeping the booking id as `scheduled_id`, so an old calendar link still resolves to "this meeting already happened". Bookings whose time passed without a meeting become `missed`.

## Why
- **Nothing to verify or protect.** No OAuth client, no token, no revocation handling, and it works for every calendar, not just Google.
- **Rebooking updates the event.** Each invite has a stable UID per booking and a SEQUENCE that goes up when it's rebooked, so calendars move the event instead of adding a second one.
- **Links are untrusted input.** Any web page or calendar entry can contain one, so the parser matches the raw string against a strict pattern (URL parsing would quietly turn `..` and `%2e` into something else), and the result only ever selects a screen; it can't start a meeting by itself.
- **Limits:** links need an app whose Info.plist declares the scheme. The packaged app will (M6 adds `CFBundleURLTypes`); until then they're tested by passing the link as an argument and by emitting `open-url`, which is the event macOS sends. *Correction (ADR-013 spike):* registering from dev did succeed, and made the stock Electron binary the system-wide `inloop://` handler, so a clicked link opened a bare Electron window. Dev no longer registers. The SwiftUI spike's bundle receives real links from macOS.
- Revisit if people want meetings to appear with no click at all, or want the app to read their calendar to suggest free times. Either needs real calendar access, and option 1 would come back with a verified client.
