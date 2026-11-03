# Releasing the iOS app: TestFlight, then the App Store

Everything in the repo is ready (ADR-052): the icon, the privacy manifest, the encryption answer, signing, the archive script and a demo mode for App Review. What's left is Apple account work, in order below. Steps 1–5 get a build onto your own iPhone through TestFlight; 6–7 are for later; 8–11 are what you paste into App Store Connect.

What's already set, so you don't have to look:

| | |
|---|---|
| Bundle id | `com.intheloop.ios`, its share extension `com.intheloop.ios.share` and widgets `com.intheloop.ios.widgets` |
| Version | `MARKETING_VERSION` in `ios/Config/Base.xcconfig` (now `0.2.0`) |
| Build number | the UTC time of the archive, `YYYYMMDD.HHMM` (set by `scripts/ios-archive.sh`) |
| Signing | automatic; your team in `ios/Config/Local.xcconfig` (gitignored) |
| Encryption | `ITSAppUsesNonExemptEncryption = NO` (step 10) |
| Privacy manifest | `ios/Resources/PrivacyInfo.xcprivacy` (step 9) |
| Entitlements | the App Group `group.com.intheloop.ios` for the app, its share extension (ADR-057, step 3) and its broadcast extension (ADR-089); steps 6–7 add the rest |
| Icon | `ios/Icon/*.svg` → `npx tsx scripts/make-ios-icon.ts` → `ios/Resources/Assets.xcassets` |

## 1. The Apple Developer account

You already have one: the Mac app is signed with "Developer ID Application: AllButNew LLC". The iOS app goes on the same team.

1. Go to [developer.apple.com/account](https://developer.apple.com/account) and sign in.
2. Under **Membership details**, check that the membership is active (renewal date in the future) and note the **Team ID** (10 characters). You're the Account Holder or an Admin if you can see **Certificates, IDs & Profiles** in the sidebar.
3. If the agreements banner shows at the top ("Review the updated agreement"), accept it. App Store Connect blocks uploads until you do.
4. In [App Store Connect](https://appstoreconnect.apple.com) › **Business** (was Agreements, Tax and Banking): the **Free Apps** agreement is active by default. You only need the Paid Apps agreement, tax and banking if Connect becomes paid later.

## 2. Xcode and the team on this Mac

1. Open Xcode › **Settings…** › **Accounts** › **+** › **Apple ID**, sign in, and check that "AllButNew LLC" is listed under Team.
2. In Terminal:
   ```sh
   cp ios/Config/Local.xcconfig.example ios/Config/Local.xcconfig
   ```
   and replace `ABCDE12345` with your Team ID. (`security find-identity -v -p codesigning` shows it too, in brackets after your name.) This file is gitignored.

## 3. The App ID, `com.intheloop.ios`

`scripts/ios-archive.sh` lets Xcode register it automatically on the first archive, so this step is optional. To do it by hand first (and see it):

1. [Certificates, IDs & Profiles](https://developer.apple.com/account/resources/identifiers/list) › **Identifiers** › **+**.
2. **App IDs** › Continue › **App** › Continue.
3. Description: `In the Loop iOS`. Bundle ID: **Explicit**, `com.intheloop.ios`.
4. Capabilities: tick **App Groups** only (push and the device name come in steps 6–7).
5. Continue › Register.

### The App Group, for "Save to In the Loop"

The share extension (ADR-057) drops saves into a folder it shares with the app, the App Group `group.com.intheloop.ios` (`INLOOP_APP_GROUP` in `ios/Config/Base.xcconfig`; both entitlements files read it from there). With automatic signing, the first `scripts/ios-archive.sh` registers the group, the extension's App ID `com.intheloop.ios.share`, and the capability on both, so this is optional too. By hand:

1. **Identifiers** › the filter at the top right › **App Groups** › **+** › Description `In the Loop`, Identifier `group.com.intheloop.ios` › Register.
2. **Identifiers** › **+** › App IDs › App › Bundle ID **Explicit** `com.intheloop.ios.share`, tick **App Groups** › Register. The same for `com.intheloop.ios.broadcast`, the live screen share's broadcast extension (ADR-089).
3. For each of `com.intheloop.ios`, `com.intheloop.ios.share` and `com.intheloop.ios.broadcast`: open it › App Groups › **Configure** › tick `group.com.intheloop.ios` › Continue › Save.

If the group id is taken, change `INLOOP_APP_GROUP` in `Base.xcconfig`; nothing else names it. Simulator builds are unsigned and get no group container; there the app and extension share a folder of the simulated device instead (`AppGroup.directory()`).

If it says the bundle id is taken, someone else registered it: pick `com.allbutnew.intheloop`, change `PRODUCT_BUNDLE_IDENTIFIER` in `ios/project.yml`, and tell the next session (Connect's pairing doesn't depend on it).

## 4. The App Store Connect app record

1. [App Store Connect](https://appstoreconnect.apple.com) › **Apps** › **+** › **New App**.
2. Platforms: **iOS**. Name: `In the Loop` (if it's taken, use the fallback in step 11). Primary language: **English (U.S.)**. Bundle ID: pick `com.intheloop.ios` from the list. SKU: `intheloop-ios`. User access: **Full Access**.
3. Create.
4. In the new app › **App Information**: Category **Productivity**, secondary **Business**. Content Rights: "No, it does not contain, show, or access third-party content".
5. **App Privacy** › Get Started: answer as in step 9, then Publish. Privacy Policy URL: see step 9 (needed before external testing or the store, not for internal TestFlight).
6. **Pricing and Availability**: Free, all countries (or just yours for now).

## 5. TestFlight, internal testing

1. Archive and upload from the repo root:
   ```sh
   df -h /                        # an archive needs about 1.5 GB free
   scripts/ios-archive.sh --upload
   ```
   The first time, Xcode registers the App ID (if step 3 was skipped) and makes a distribution certificate and profile; a Keychain prompt may ask to allow `codesign`: **Always Allow**. To just build the .ipa without uploading, run it without `--upload` (it lands in `ios/.build/export/`; drag it into Apple's Transporter app to upload).
2. In App Store Connect › your app › **TestFlight**, the build appears under **iOS Builds** after 5–30 minutes of processing (an email says when). It won't ask about encryption: the Info.plist answers it.
3. **Internal Testing** › **+** › name the group `Me` › Create. Turn on **Enable automatic distribution**.
4. In the group › **Testers** › **+** › tick yourself (anyone with an App Store Connect role can be an internal tester; up to 100) › Add.
5. On your iPhone, install **TestFlight** from the App Store, open the email invite (or TestFlight itself, signed in with the same Apple ID), and **Install**.
6. Builds expire after 90 days. Each new `scripts/ios-archive.sh --upload` reaches the group automatically.

External testers (people outside the team) need Beta App Review: fill in **Test Information** (feedback email, the review notes from step 8, the privacy policy URL) before adding an external group.

## 6. The device-name entitlement (request it now; it takes days)

Since iOS 16, an app sees every iPhone as "iPhone" unless Apple grants `com.apple.developer.device-information.user-assigned-device-name`. Without it the Mac lists the phone as "iPhone" and asks "Approve iPhone?", which is fine for one phone and confusing for two.

1. Open the request form: [developer.apple.com/contact/request/user-assigned-device-name](https://developer.apple.com/contact/request/user-assigned-device-name/) (signed in as the Account Holder).
2. App: In the Loop, `com.intheloop.ios`. Paste as the reason:
   > In the Loop is a companion to our Mac app. The user pairs their iPhone with their own Mac, and the Mac shows the phone's name in its list of paired devices and in the prompt that asks the user to approve a new phone ("Approve Jack's iPhone?"). The name is sent only to the user's own Mac, over their local network or end-to-end encrypted, and is used only so the user can tell their devices apart and recognize the one they're approving. It isn't sent to us or any third party, and it isn't used for tracking or advertising.
3. When Apple approves (an email): Identifiers › `com.intheloop.ios` › **Capabilities** (or **Additional Capabilities**) › tick **User Assigned Device Name** › Save.
4. Then in `ios/Resources/InLoopiOS.entitlements`, inside `<dict>`, add:
   ```xml
   <key>com.apple.developer.device-information.user-assigned-device-name</key>
   <true/>
   ```
   and archive again. Don't add it before step 3: signing fails while the App ID lacks it.

## 7. An APNs key (later: push for a meeting starting while the app is closed)

Not needed for TestFlight. When push is built (ADR-048's "revisit"):

1. Certificates, IDs & Profiles › **Keys** › **+**.
2. Name: `In the Loop APNs`. Tick **Apple Push Notifications service (APNs)** › Configure: environment **Sandbox & Production**, key restriction **Team Scoped (All Topics)** › Save › Continue › Register.
3. **Download** the `.p8` (only once). Keep it in `~/Documents/intheloop-private/` or your password manager, never in this repo. Note the **Key ID** shown, and your Team ID.
4. Identifiers › `com.intheloop.ios` › Capabilities › tick **Push Notifications** › Save.
5. If push goes through Firebase Cloud Messaging: Firebase console › project `in-the-loop-513121` › Project settings › **Cloud Messaging** › Apple app configuration › APNs Authentication Key › Upload the `.p8` with its Key ID and Team ID.
6. The app then adds `aps-environment` to its entitlements (the comment in `InLoopiOS.entitlements` has the line). One key serves every app on the team.

## 8. App Review notes (paste into App Review Information › Notes)

Sign-in required: **No** (leave the demo account fields empty).

> In the Loop for iOS is a remote for In the Loop, a Mac app where you work with Claude in scheduled meetings. The iPhone shows the loops (projects) on the user's own Mac, lets them answer questions and send notes, and can take a meeting. It pairs with the Mac by scanning a QR code, over the local network or an optional end-to-end encrypted relay. All AI work happens on the Mac.
>
> To review without a Mac, use the demo: on the first screen, tap "No Mac nearby? Try a demo" at the bottom, under the Scan the code button. The app then runs on a made-up Mac with sample loops, offline. A "Demo" banner shows at the top with "Exit demo" to go back to pairing.
>
> In the demo you can: open a loop from Today; send a note with "Tell Claude"; answer a question under "For you"; and start a meeting with "Meet now" on the next meeting card. The meeting plays a scripted session: Claude shows the work, asks a decision (tap an option), and ends with a summary. Voice is simulated in the demo, so it won't ask for the microphone.
>
> Permissions, with a real Mac: Local Network (to find the Mac with Bonjour), Camera (only to scan the pairing code), Microphone and Speech Recognition (only when the user unmutes in a meeting; speech is recognized on the device and only the words go to their Mac).
>
> Accounts: the app has no sign-in. The optional relay ("Connect") creates an anonymous account per device; "Unpair this iPhone" in Settings deletes it.

Contact: your name, phone and email.

## 9. Privacy: the App Store label, the manifest, a policy

The manifest (`ios/Resources/PrivacyInfo.xcprivacy`) and the label must agree. "Collected" means sent off the phone where we (or a partner) can read it beyond answering the request. Talking to the user's own Mac isn't collection. Connect's content is end-to-end encrypted with keys only the user's devices hold, so we can't read it; what we can see is its envelope.

**App Store Connect › App Privacy, answers:**

1. Do you or your third-party partners collect data from this app? **Yes** (only when the user turns on Connect, but the label has no "optional" setting).
2. Data types: tick only these two.
   - **Identifiers › User ID.** The phone's anonymous Firebase account id, which keeps its mailbox in the relay.
     - Used for: **App Functionality**. Linked to the user: **Yes**. Used for tracking: **No**.
   - **Usage Data › Product Interaction.** The unencrypted envelope of each Connect message: when it was sent, its size and state.
     - Used for: **App Functionality**. Linked to the user: **Yes**. Used for tracking: **No**.
3. Everything else: **not collected**. In particular:
   - Audio, and Speech recognition: on the device; only the words go, to the user's own Mac.
   - User Content (notes, answers, meeting text) and the device name: to the user's own Mac, directly or end-to-end encrypted.
   - Photos or Videos: the camera only reads the pairing code, on the device.
   - Contacts, location, health, financial info, browsing and search history, diagnostics, purchases, sensitive info: none.
4. The label reads: "Data Linked to You: Identifiers, Usage Data", "Data Not Used to Track You".

Required-reason APIs in the manifest: **User defaults** `CA92.1` (the app's own launch settings and a one-time move of old data) and **System boot time** `35F9.1` (elapsed time for timeouts). No file timestamps or disk space. No third-party SDKs: Firebase is reached over its REST APIs.

**A privacy policy URL** is needed before external TestFlight or the store. A page on any site you control works (a GitHub Pages page in this repo's `docs/`, or the product site later). Draft:

> In the Loop for iOS is a remote for In the Loop on your Mac. It talks to your Mac directly over your Wi-Fi. What it shows and what you send (notes, answers, what you say in a meeting) goes only to your Mac.
>
> If you turn on Connect, so the app works away from home, the app and your Mac exchange messages through our relay on Google Firebase. Their contents are end-to-end encrypted with keys only your devices hold: we can't read them. We can see an anonymous account id for each device and when messages were sent and how big they were, which the relay needs to work. Messages are deleted after 30 days. Unpairing your iPhone deletes its account.
>
> Speech is recognized on your iPhone; audio never leaves it. The camera is used only to scan your Mac's pairing code. The app has no ads, no analytics and no tracking, and we don't sell or share data. Questions: <your email>.

(Check the 30 days against what Connect actually keeps before publishing; PLAN.md lists 30-day retention as an open owner decision.)

## 10. Export compliance (encryption)

`ITSAppUsesNonExemptEncryption = NO` is in the app's Info.plist, so App Store Connect won't ask on each build. Why that's the answer (ADR-052):

- The app uses encryption: HTTPS (TLS) to Firebase, and AES-256-GCM with HKDF-SHA256 keys for Connect's end-to-end encryption of the user's own data. (The Wi-Fi link to the Mac is local HTTP with a pairing secret, no encryption of its own.)
- All of it is **standard** algorithms, and all of it is **Apple's operating system's** implementation: CryptoKit and `URLSession`. The app bundles no cryptographic library (no OpenSSL, libsodium, BoringSSL) and has no algorithm of its own.
- Apple's guidance ("Complying with Encryption Export Regulations") is that encryption built into the operating system is exempt from export documentation upload. If App Store Connect ever asks, the answers are: uses encryption **Yes**; "proprietary or non-standard algorithms" **No**; "standard algorithms instead of, or in addition to, the encryption in Apple's operating system" **No** (→ "None of the algorithms mentioned above").
- Under the US rules themselves this is a mass-market item (5D992.c, EAR 740.17(b)(1)); since 2021 that needs no classification request, and no annual self-classification report for an app using only standard cryptography.

This changes if the app ever ships its own crypto (for example a Firebase SDK that brings BoringSSL through gRPC, or OpenSSL): then the key becomes `YES`, and you'd answer the questions and may need to upload documentation (and a French declaration for France). This is a reading of Apple's guidance, not legal advice.

## 11. The App Store listing (draft)

- **Name** (30): `In the Loop`. If taken: `In the Loop – Meetings` or `In the Loop Remote`.
- **Subtitle** (30): `Your loops, from your iPhone`
- **Promotional text** (170): `Answer Claude between meetings, send a note to any loop, and take a meeting from wherever you are. Pairs with In the Loop on your Mac.`
- **Keywords** (100): `meetings,projects,ai,assistant,agenda,decisions,feedback,remote,mac,companion,schedule,builder`
  (Leave "Claude" out of keywords: Guideline 2.3.7 bars other companies' marks there. The description can say what it works with.)
- **Description:**

> In the Loop is a Mac app where you work with Claude in scheduled meetings instead of chat. You set up a loop (a website, a deck, a plan), Claude works on it between meetings, and you meet to see the work and decide what's next.
>
> This is its iPhone app. It pairs with In the Loop on your Mac and keeps you in the loop when you're away from your desk.
>
> • Today: what's ready, what needs you, and your next meetings at a glance.
> • For you: Claude's questions, answered in a sentence.
> • Tell Claude: send a note to any loop. If your Mac is asleep, it waits and goes when it wakes.
> • Take a meeting: see the work on stage, talk or type, make the decisions Claude asks for, and get a short summary at the end.
> • Connect (optional): reach your Mac away from home, end-to-end encrypted.
>
> All the work happens on your Mac, with your own Claude plan. The iPhone never holds an AI key. Speech is recognized on your iPhone and only the words go to your Mac.
>
> Requires In the Loop on a Mac. No Mac yet? Tap "Try a demo" on the first screen to look around.

- **Support URL**: a page or a mailto-backed page you control (required). **Marketing URL**: optional.
- **Screenshots**: one iPhone size is required, 6.9" (1320 × 2868) or 6.5"; `scripts/ios-shots.sh` makes shots from fixtures (add an iPhone 16 Pro Max simulator for the 6.9" size). Today, a loop, the meeting, a decision and the After card tell the story.
- **Age rating**: answer No to everything → 4+.
- **Copyright**: `2026 AllButNew LLC`.
