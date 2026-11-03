# 066: Tips about the iPhone app, and an illustrated setup guide

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner, on Oct 31: "find ways to mention iphone app, including on moodboards, mention that you can share to app, with guide for setup -- including how to set the app as share option (and order near top), set up for iphone - take inspo from other apps that show directions, small nudges towards phone app and features that could be useful, like hints."

The iPhone app (ADR-045 to 048, 051, 057) can pair by QR (ADR-046), save from any app through the share sheet, and take meetings that keep going on the lock screen. Nothing on the Mac said so outside Settings › Your phone, and nothing said how to put In the Loop near the top of the share sheet, where iOS buries a new share extension past the end of the app row.

The constraints are the UI principles (`docs/brain/ui-principles.md`): four screens, show up when relevant, calm by default, "no badges asking for attention". The app isn't on the App Store or TestFlight yet (`docs/phone/RELEASE.md`); the owner installs it from Xcode.

## Options
**What a nudge is**
1. **A: a small paper card in context, with rules.** One per screen; each shows on one or two days; one new tip a day across the app; it never suggests something you've already done; "Got it", "Don't show tips like this", and one switch in Settings. The references are Apple's TipKit, Things' and Linear's tips.
2. **B: a single "Get the iPhone app" banner on Home.** Simple, but it's a persistent banner, and it can't explain saving on a moodboard or taking a meeting after one.
3. **C: an onboarding step only.** Seen once, before the person knows why they'd want it.

**Where the state lives**
1. **A: the window's localStorage** for what was shown and dismissed (`inloop.tips`) and the guide's place (`inloop.phoneGuide`), as the meeting's hints already do; **plus `~/InTheLoop/phone-firsts.json`**, written by the service, for what the phone has done (a first share-sheet save, a first in-app save, a first phone meeting).
2. **B: everything in config.toml.** Survives a new window store, but tips are per-window UI state and config is for choices.
3. **C: derive "has shared" from moodboard pins.** No new file, but pins don't say share sheet vs app, and a deleted pin would bring the tip back.

**The "Get the app" link**
1. **A: one constant, `IPHONE_APP_URL` in `src/app/shared/tips.ts`, undefined until there's an App Store or TestFlight link.** `appLink()` takes only https links on `apps.apple.com` or `testflight.apple.com`; anything else counts as none. Without one, the guide says "If you have In the Loop on your iPhone, open it now" and offers "It's open on my iPhone" instead of a button.
2. **B: a field in the person's config.toml.** Each person would have to set the owner's link.
3. **C: fetched at runtime.** A network call and a server for one string.

## Choice
**The rules** (`src/app/shared/tips.ts`, tested in `test/tips.test.ts`):
- **One at a time.** `pickTip(screen, facts, ctx, store, now)` returns the first tip in `TIPS` order that applies, or none.
- **Once or twice.** Each tip counts one show per day it appears (`markShown`). On that day it stays; after its `max` days it's gone. Home's standing row (`max: 0`) is the exception: it stays until you pair or hide it.
- **One new tip a day.** A tip never shown before waits if another one was shown for the first time today. The standing row doesn't use the day up.
- **Never what you've done.** Each tip has the state it's for and the fact that ends it. The facts come from `PhoneStatus`: `paired` is a paired phone, and `firsts.share` and `firsts.meeting` come from `phone-firsts.json`. The service notes a first in `moodboard:save` (by `from`) and when a meeting starts with `channel: 'phone'`, then pushes a fresh `phone-status`. Saves filed before the file existed count too, read from `moodboard/filed.json`.
- **Easy to stop.** "Got it" (the × in a tip's corner) ends one tip. On a card, "Don't show tips like this" ends every phone tip. Pre-join and After use a one-line tip (`TipLine`, a pine phone chip) with only the ×, because a card there competes with the screen's main button. Settings › About In the Loop has **Tips**, one switch; turning it back on brings back muted families but not dismissed tips.
- **No phone, no tips.** A shell without `api.phone` (the Electron dev app) shows none.

**The placements, and why each:**
1. **Home's sidebar, until paired: a quiet row, "In the Loop on your iPhone · Save ideas and take meetings on the go"**, shaped like the Moodboards and Settings rows under it, with a × on hover. Home is where people decide what to do next; a row says the app exists without a banner. It shows no badge or dot (ui-principles 8).
2. **Home's sidebar, paired but never shared: one card, "Put In the Loop in your share sheet"**, shown on one day only. The share sheet's order is the step people miss, and it decides whether saving from the phone happens at all.
3. **An empty moodboard: "Save from your iPhone: share any photo, page or post to In the Loop. Show me how"**, as a line under the empty board's own words. The Inbox's empty state has the same line. These lines are part of the empty state, so the tips switch doesn't hide them, and "Show me how" goes once a share has come in. An empty board is exactly when the phone helps.
4. **A board filled only on the Mac** (three or more pins, none from the phone): **"Save from your iPhone"** once, under Claude's reading. It reaches the people who already curate and haven't tried the phone.
5. **Pre-join, paired, loop ready, never met on the phone: one line, "Rather take it on your phone? Open In the Loop on your iPhone and tap Meet now."** It shows on two days at most. That's the moment the choice is made. It shows only when the loop is ready, because that's when the phone's Meet now appears.
6. **After a meeting, never met on the phone: one line, "Take the next one on your phone. It keeps going when you lock it, like a call. Show me how"**, under Back to home. It shows on two days at most. When the person isn't paired, the line explains the feature and "Show me how" opens the guide at its first step.
7. **Settings › Your phone: the guide as a checklist.** It has five steps, each ticked when done. The next step to do says "Show me how" and the others say it on hover. When every step is done, the checklist folds to "Your iPhone is all set up."

The past-work and new-loop flows get **none**: they're focused flows where a phone pitch would be a detour, and the kickoff already has its own moodboard zone.

**The guide** (`PhoneGuide.tsx`, `PhoneArt.tsx`) is a sheet opened from any "Show me how" (`showPhoneGuide(step)`, hosted once in `App`). A drawn phone sits on the pine field at the left, in the identity: paper screens, pine and sage, the amber dot, other apps as soft shapes, never named. Five steps sit at the right, the open one with its words and what to do:
1. **Get the app**: the App Store or TestFlight button when `IPHONE_APP_URL` is set; until then, "If you have In the Loop on your iPhone, open it now", with a hand tick.
2. **Pair**: "On this Mac, open Settings › Your phone and click Pair a phone…", and **Show the code**, which opens Settings › Your phone and makes the code at once (`requestPairing`). It ticks when a phone is paired.
3. **Put it in your share sheet**: a. "On your iPhone, tap Share in Safari or Photos." b. "Swipe the row of apps to the end and tap More." c. "Tap Edit, then the green + beside In the Loop." d. "Drag it to the top of Favorites, then tap Done." It has a hand tick and also ticks on the first share-sheet save.
   **Source:** Apple, *Customize sharing options in an iPhone app*, iPhone User Guide, <https://support.apple.com/guide/iphone/customize-sharing-options-iphc572ca489/ios>, checked on the iOS 18 and iOS 26 versions on 2026-10-31. Both say: "Swipe left over the row of buttons, tap More, then tap Edit"; "Add an option to Favorites: Tap [the Add button]"; "Change the order of options in Favorites: Drag [the Reorder button] next to any option"; "Tap Done". The picture shows the Favorites list in Edit, with In the Loop dragged to the top and green + buttons under Suggestions.
4. **Try it: share a photo**: ticks on the first share-sheet save.
5. **Take a meeting on your phone**: ticks on the first meeting taken on the phone.

The guide opens on the step asked for, else where you left off if that isn't done, else the first step to do. It keeps the same height on every step. Settings' checklist and the sheet share one store, so a tick shows in both.

**On the iPhone:** after pairing, Today shows a one-time card, "Put In the Loop in your share sheet" (`ShareSheetCard.swift`, placed with one line in TodayView), with the same four steps stacked, each with a small drawn phone. × dismisses it for good, and it never shows once the share extension has delivered a save (`noteSharedOnce` when the app picks up the extension's drop).

**The design critique** (one independent pass against "would this pass in a top-10 app?") changed the following:
- After's tip was clipped below the fold at 1180, so it and pre-join's became one-line tips.
- Cards have × for Got it, so only two text actions remain.
- Each guide step has one name everywhere.
- Step 1's words got shorter, with "I have it".
- The guide's count got more contrast.
- The board tip is as wide as Claude's reading.
- The iPhone card's carousel, which clipped words, became a stacked list.

It was pushed back on twice:
- **Fewer placements** (keep only the moodboard and After). The owner asked for nudges in several places. The rules mean only one shows on a screen and one new one a day, the Home row and Home card never show together, and the row goes when a phone is paired.
- **A phone glyph instead of the Open O on cards.** The brief asks for the Open O on paper cards. The one-line tips do use the phone chip.

## Why
- In context and rare beats a banner: people learn a feature when it's useful, and a second mention on the same day is noise. TipKit's own guidance ("show tips sparingly, dismiss for good") says the same.
- What the phone did is the service's fact, not the window's. A window that wasn't open when the phone shared would otherwise keep suggesting it.
- A missing link is worse than no link. The constant is one line to set at release, and the URL check means a placeholder can't become a button.
- Drawn phones, not screenshots, keep the guide in the identity, don't age with each iOS release's chrome, and don't show other companies' apps.

## Decisions for the owner
1. **Tips with caps and a daily limit** (A). B: one Home banner until paired. C: an onboarding step only.
2. **One new tip a day, and the standing Home row exempt.** B: no daily limit (a first afternoon could show three). C: one tip a week.
3. **Home's row stays until paired or hidden**, the one tip that isn't capped by days. B: capped at two days like the rest (it disappears before many people get the phone). C: none on Home, Settings only.
4. **The moodboard's empty-state line ignores the tips switch** (it says how the screen fills). B: the switch hides it too. C: only "Show me how" is a tip.
5. **The app link as a shipped constant, undefined for now** (A). B: per-person config. C: remote config.
6. **No line in the past-work and new-loop flows.** B: one line at the end of past work ("Save from your iPhone, too"). C: a step in the kickoff.
7. **Pre-join and After get a one-line tip, not a card** (the screen's main button stays the one thing to do), with no "Don't show tips like this" on the line itself; Settings' switch still turns them off. B: the full card (clipped at 1180 on After). C: no tip on those screens.
8. **"Don't show tips like this" mutes every phone tip**, because all the tips are phone tips today. B: it hides only that tip, the same as Got it. C: no mute, only Settings.

## Revisit
- When the app is on the App Store or TestFlight: set `IPHONE_APP_URL`, and reshoot the guide's first step.
- If iOS changes the share sheet's Edit flow, change `SHARE_SHEET_STEPS` and the iPhone card together.
- If more tip families arrive (keyboard shortcuts, the Board role), "Don't show tips like this" should name the family.
