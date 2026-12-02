import Foundation

/// The call's audio as plain values: your microphone (muted, open, or held to talk) and Claude's
/// voice on this phone, with barge-in. Pure, like `reduce`: the app's audio engine runs the
/// effects (start the recognizer, speak a sentence) and reports back what happened, so every
/// rule here is tested without a microphone or a speaker.
///
/// The rules, as a call works:
/// - The mic button is one control. Tap: unmute (always listening) or mute. Hold while muted:
///   talk while held, and what you said is sent when you let go (push to talk).
/// - While listening, each finished utterance is sent as a line, and listening carries on.
/// - Claude's replies are spoken here only when the meeting runs on the phone (the Mac's voice
///   is off then) and the speaker is on, one sentence at a time, in order.
/// - Talking over Claude stops it (barge-in): holding the mic at once, an open mic once it hears
///   real words that aren't Claude's own voice coming back through the speaker.
/// - The first use explains why the phone needs the microphone and speech recognition before
///   iOS asks; a "no" leaves the mic muted. Trying to talk after a "no" opens the guide to the
///   app's page in Settings (`guide`); coming back with it turned on unmutes you and says so
///   (`backOn`). A restriction (Screen Time, a profile) gets the same guide, which then says only
///   its owner can lift it.
/// - It's a call on the phone (ADR-051): iOS can take the audio away (a phone call, Siri, an
///   alarm) and give it back; Claude stops talking, the mic stops listening, and both come back
///   when iOS says so, or when you tap Resume. AirPods come and go, and you choose between the
///   loudspeaker and the earpiece. Mute is yours through all of it: nothing here unmutes you.
public struct CallVoice: Sendable, Equatable {
    public enum Mic: Sendable, Equatable { case muted, open }
    public enum Permission: Sendable, Equatable { case unknown, explaining, asking, granted, denied, restricted }
    /// What the person was trying to do when the permission question came up.
    public enum Intent: Sendable, Equatable { case open, hold }
    /// Where the call's audio is: the loudspeaker, the earpiece, or a headset (AirPods, wired,
    /// a car), which carries the mic too.
    public enum Output: String, Sendable, Equatable, Codable { case speaker, receiver, headset }
    /// Why the call's audio is stopped.
    public enum Pause: Sendable, Equatable {
        /// iOS took the audio (a phone call, Siri, an alarm).
        case interrupted
        /// The interruption is over, but iOS didn't say to carry on: Resume brings it back.
        case waiting
        /// You left the app (or locked the phone, `CallAway.lockPauses`): the meeting waits for
        /// you, Resume brings it back, and after `CallAway.limit` it ends (ADR-083).
        case away
    }

    public var mic: Mic = .muted
    /// The mic button is held down (push to talk).
    public var holding = false
    public var permission: Permission = .unknown
    /// Words heard so far in the current utterance, for the live line over your chip.
    public var heard = ""
    /// Claude's voice on this phone.
    public var speaker = true
    /// The meeting runs on this phone (the Mac's voice is off): Claude speaks here.
    public var phoneSpeaks = false
    /// The sentence Claude is saying on this phone now, and what follows it.
    public var saying: String?
    public var queue: [String] = []
    /// The replies being said here, oldest first, with how many of their sentences have started:
    /// a cut tells the Mac, and marks the chat, with what was said of each (ADR-079).
    public var voicing: [VoicedReply] = []
    /// Said aloud lately, to tell Claude's own voice coming back through the mic from yours.
    /// Only while Claude speaks and a moment after (`echoSettled` clears it).
    public var recent: [String] = []
    /// The words the person corrected (ADR-111): Claude's voice says "KROH-ger" where the
    /// sentence reads "Kroger", so its echo is told apart by both forms.
    public var sayAs: [SayAs] = []
    /// The utterance the recognizer is on began as Claude's voice coming back (heard while
    /// Claude spoke, or just after): `recent` is kept until it has finished, however long the
    /// recognizer takes, so its final words are still told apart from yours (the owner, Nov 1:
    /// "The goals card is up" came back as his line after Next cut Claude off).
    public internal(set) var echoInFlight = false
    /// `echoSettled` came while such an utterance was still open: forget `recent` once it ends.
    var settleAfterUtterance = false
    /// This utterance was held to talk: deliberate, never taken for an echo.
    var heldUtterance = false
    /// A held mic was let go: its words are on their way (`finished`).
    public internal(set) var awaitingWords = false
    /// One quiet line when the mic can't work (denied, or the recognizer keeps failing).
    public var problem: String?
    var pending: Intent?
    public internal(set) var failures = 0
    /// What iOS last said about the microphone and speech recognition.
    public var access = CallReadiness()
    /// The guide to turning the mic back on in Settings is up (the person tried to talk while
    /// it was off).
    public var guide = false
    /// The mic came back on from Settings and you were unmuted: say so, once.
    public var backOn = false
    /// The sentence Claude is saying has started to sound (its audio arrived and is playing):
    /// its caption shows from now, in step with the voice.
    public var sounding = false
    /// You've said or typed something and Claude hasn't answered yet: "Thinking…" until the
    /// first sound (or, from a Mac-run meeting, the Mac's own presence).
    public var waitingForClaude = false
    /// What's being said is a bridge line, not Claude's reply.
    public var bridging = false
    /// The captions so far, oldest first, at most two: Claude's sentences as they sound and
    /// your lines as they're sent (`CallCaption`).
    public var said: [CallCaption] = []
    /// The id the next caption gets (and your words as heard carry, before they're sent).
    public internal(set) var captionSeq = 1
    /// Where the audio goes now.
    public var output: Output = .speaker
    /// The phone's own output for when no headset is in: the loudspeaker (the phone on the
    /// table) or the earpiece (held to your ear). Kept between meetings.
    public var builtIn: Output = .speaker
    /// The headset that's connected, by name, if any.
    public var headset: String?
    /// The call's audio is stopped for something else, and why.
    public var paused: Pause?
    /// When you left the app, while `paused == .away`.
    public var awaySince: Date?
    /// A meeting on this phone began with the mic muted: say so plainly, before the person tries
    /// to talk (the owner, 2026-11-01: "if muted when a meeting starts -- make that clear to user
    /// before trying to talk"). Once a meeting; gone for good once they talk (unmute or hold), send
    /// a typed line, or close it. Muting later doesn't bring it back: the quiet muted line does that.
    public var startNotice = false
    /// The start notice has had its chance this meeting.
    var startNoticeOffered = false
    /// The audio line wouldn't stay up after its tries (`LineKeeper`, ADR-087): the mic is off
    /// and `problem` says so, and the meeting goes on by typing. A mic tap or Resume tries again.
    public internal(set) var lineDown = false
    /// Claude's replies that reached the person whole on this phone, counted, and the latest:
    /// said to its end, or (Claude's voice off here) shown as the caption. A reply cut off isn't
    /// one. A background answer's line is reported `heard` from this (ADR-095).
    public internal(set) var delivered = 0
    public internal(set) var lastDelivered: String?

    public init() {}

    /// iOS won't let Claude hear you: refused or restricted.
    public var micOff: Bool { permission == .denied || permission == .restricted }

    /// The recognizer should be running.
    public var listening: Bool { permission == .granted && (mic == .open || holding) && paused == nil }
    /// The call's audio line (the session, and the mic's engine, muted or not) should be running.
    /// It runs for the whole of a meeting on this phone once the mic is allowed, muted or not,
    /// because a running line is what keeps a locked phone in the call (ADR-051); a meeting
    /// followed from the Mac only needs it while you talk.
    public var lineOpen: Bool { !lineDown && ((phoneSpeaks && permission == .granted && paused == nil) || listening) }
    /// Claude is talking on this phone.
    public var speaking: Bool { saying != nil }
    /// The start notice shows now: still muted, not talking, the call not paused. With the mic
    /// off in Settings the mic-off banner says it instead (one mic message at a time).
    public var showsStartNotice: Bool { startNotice && mic == .muted && !holding && paused == nil && !micOff }
}

public enum VoiceEvent: Sendable, Equatable {
    case micTapped
    case holdBegan
    case holdEnded
    /// The explainer's Continue, or its Not now.
    case explained(accepted: Bool)
    case permission(granted: Bool)
    /// What iOS says now about the microphone and speech recognition: on launch, before a mic
    /// tap, and on coming back to the app (from Settings, perhaps).
    case access(CallReadiness)
    /// The Settings guide was closed (or Type instead was picked).
    case guideClosed
    /// "You're back on" has been shown.
    case backOnSeen
    /// The sentence handed to `speak` has started to sound.
    case sentenceStarted
    /// A line typed in the chat went to Claude.
    case typed(String)
    /// Claude answered without words here (the Mac's presence went quiet after thinking).
    case claudeIdle
    /// A Mac-run meeting's caption changed (the Mac speaks; the phone shows its words).
    case captioned(String)
    /// Back in a meeting already under way: Claude's last words, shown, not said, until the next
    /// live line (the backlog isn't read out).
    case caughtUp(String)
    /// A partial result: what's been heard of the utterance so far.
    case heard(String)
    /// The recognizer finished an utterance (a pause, or the hold ended).
    case finished(String)
    case recognizerFailed
    /// A whole reply from Claude (`host`); spoken here if the phone speaks.
    case hostSaid(String)
    /// The Mac's bridge line (ADR-088): said while Claude writes, if nothing is being said and
    /// Claude's reply hasn't come; Claude's sentences follow it.
    case bridgeSaid(String)
    /// The sentence being spoken finished (or was cut off by the synthesizer).
    case sentenceDone
    case speakerTapped
    /// A moment after Claude stopped speaking: what the mic hears now can't be its echo.
    case echoSettled
    /// A tap on Claude's orb: stop talking (what's left of the reply stays in the chat).
    case interrupt
    /// The Mac cut Claude off in a meeting it voices (`host-cut`): its caption says so.
    case cutOnMac
    case meetingOnPhone(Bool)
    /// The meeting is wrapping up (the After card): the mic closes, Claude finishes its goodbye.
    case wrapUp
    /// The meeting ended or the person left: everything off.
    case ended
    /// iOS took the call's audio (a phone call, Siri, an alarm, another app's call).
    case interruptionBegan
    /// iOS gave it back; `shouldResume` is iOS saying to carry on by itself.
    case interruptionEnded(shouldResume: Bool)
    /// The Resume button, after an interruption that didn't resume by itself.
    case resumeTapped
    /// The audio route changed: the connected headset's name, or nil when there's none.
    case routeChanged(headset: String?)
    /// The person picked where the audio goes.
    case outputChosen(CallVoice.Output)
    /// The app left the foreground during a meeting on this phone (ADR-083).
    case appLeft(at: Date)
    /// The start notice's close button.
    case startNoticeClosed
    /// The audio line wouldn't stay up (ADR-087): the mic goes off and says so.
    case lineFailed
    /// The app was opened again (relaunched) with a meeting on this phone still running: it's
    /// back as paused, as if you'd left it (ADR-083), and nothing starts the mic or the audio
    /// until you press Resume (ADR-087).
    case rejoinedAfterRelaunch(at: Date)
}

/// The problem line when the audio line gives up.
public let lineDownProblem = "Your mic isn\u{2019}t working on this phone right now. Type to Claude, or tap the mic to try again."


public enum VoiceEffect: Sendable, Equatable {
    /// Show the one-screen explanation before iOS asks.
    case explain
    case requestPermission
    case startListening
    /// Stop listening. `deliver`: end the audio and report what was said (`finished`); otherwise
    /// throw it away.
    case stopListening(deliver: Bool)
    /// Send a line to Claude (`meeting:say`).
    case send(String)
    case speak(String)
    /// A bridge line: said at once or not at all (a late one would land on Claude's answer).
    case speakBridge(String)
    case stopSpeaking
    /// The person cut Claude off: of the reply `text`, only `said` was said. Mark it in the chat
    /// and tell the Mac (`meeting:cut`), so Claude knows where it was cut.
    case cutOff(text: String, said: String, unsaid: String)
    /// Send the call's audio to this output.
    case route(CallVoice.Output)
}

/// How many recognizer failures in a row before the mic gives up and mutes itself.
let maxRecognizerFailures = 3

@discardableResult
public func reduce(_ v: inout CallVoice, _ event: VoiceEvent) -> [VoiceEffect] {
    let effects = step(&v, event)
    // Talking (an open mic, or holding it) is what the start notice asks for: it's done.
    if v.mic == .open || v.holding { v.startNotice = false }
    return effects
}

private func step(_ v: inout CallVoice, _ event: VoiceEvent) -> [VoiceEffect] {
    switch event {
    case .startNoticeClosed:
        v.startNotice = false
        return []

    case .lineFailed:
        guard !v.lineDown else { return [] }
        let wasListening = v.listening || v.awaitingWords
        v.lineDown = true
        v.mic = .muted
        v.holding = false
        v.heldUtterance = false
        v.awaitingWords = false
        v.heard = ""
        v.problem = lineDownProblem
        return wasListening ? [.stopListening(deliver: false)] : []

    case let .rejoinedAfterRelaunch(at):
        v.phoneSpeaks = true
        v.paused = .away
        v.awaySince = at
        v.lineDown = false
        // Not a fresh start: no "you're muted" notice over the paused line.
        v.startNoticeOffered = true
        v.startNotice = false
        return []

    case .micTapped:
        if v.mic == .open {
            let was = v.listening
            v.mic = .muted
            v.heard = ""
            return was && !v.holding ? [.stopListening(deliver: false)] : []
        }
        guard v.permission == .granted else { return ask(&v, for: .open) }
        v.mic = .open
        v.failures = 0
        v.problem = nil
        v.lineDown = false
        // Unmuting while paused is remembered: the mic opens when the call comes back.
        return v.holding || v.paused != nil ? [] : [.startListening]

    case .holdBegan:
        guard v.permission == .granted else { return ask(&v, for: .hold) }
        guard !v.holding, v.paused == nil else { return [] }
        v.holding = true
        v.heldUtterance = true
        // Pressing to talk is the clearest barge-in there is.
        var effects = bargeIn(&v)
        if v.mic == .muted { v.heard = ""; effects.append(.startListening) }
        return effects

    case .holdEnded:
        guard v.holding else { return [] }
        v.holding = false
        // An open mic keeps listening; a held one hands over what it heard.
        guard v.mic == .muted else { return [] }
        v.awaitingWords = true
        return [.stopListening(deliver: true)]

    case let .explained(accepted):
        guard v.permission == .explaining else { return [] }
        if accepted {
            v.permission = .asking
            return [.requestPermission]
        }
        v.permission = .unknown
        v.pending = nil
        return []

    case let .permission(granted):
        v.permission = granted ? .granted : (v.access.restrictedNeeds.isEmpty ? .denied : .restricted)
        let intent = v.pending
        v.pending = nil
        guard granted else {
            // The meeting's banner says Claude can't hear you, with the way back.
            v.mic = .muted
            return []
        }
        v.problem = nil
        // Unmuting was what they asked for; a hold has been let go of by now.
        if intent == .open {
            v.mic = .open
            return v.listening ? [.startListening] : []
        }
        return []

    case let .access(r):
        v.access = r
        if r.ready {
            let wasOff = v.micOff
            v.permission = .granted
            v.problem = nil
            // Back from Settings with it on, after trying to talk: unmuted, and told so.
            guard v.guide || (wasOff && v.pending != nil) else { return [] }
            v.guide = false
            v.pending = nil
            v.backOn = true
            v.mic = .open
            v.failures = 0
            return v.listening && !v.holding ? [.startListening] : []
        }
        let wasListening = v.listening
        switch r.next {
        case .restricted: v.permission = .restricted
        case .settings: v.permission = .denied
        case .ask, .talk:
            // Not asked yet: our explainer and iOS's prompt are still to come (or on screen).
            if v.permission == .granted || v.micOff { v.permission = .unknown }
        }
        if v.micOff {
            // Turned off in Settings during the call: nothing is heard, and the mic says so.
            v.mic = .muted
            v.holding = false
            v.heard = ""
            return wasListening ? [.stopListening(deliver: false)] : []
        }
        return []

    case .sentenceStarted:
        guard let s = v.saying, !v.sounding else { return [] }
        v.sounding = true
        v.waitingForClaude = false
        caption(&v, CallCaption(who: .claude, text: s))
        return []

    case let .typed(text):
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return [] }
        caption(&v, CallCaption(who: .you, text: t))
        v.waitingForClaude = true
        v.startNotice = false
        return []

    case .claudeIdle:
        v.waitingForClaude = false
        return []

    case let .captioned(text):
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !v.phoneSpeaks else { return [] }
        v.waitingForClaude = false
        caption(&v, CallCaption(who: .claude, text: t))
        return []

    case let .caughtUp(text):
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, v.said.isEmpty else { return [] }
        caption(&v, CallCaption(who: .claude, text: t))
        return []

    case .guideClosed:
        v.guide = false
        v.pending = nil
        return []

    case .backOnSeen:
        v.backOn = false
        return []

    case let .heard(text):
        guard v.listening else { return [] }
        // While Claude speaks, what the mic hears is mostly Claude coming back through the
        // speaker: it isn't shown as you (no "You" caption, no moving ring) unless it's real
        // words, which cut Claude off.
        if v.speaking, !v.holding {
            guard isRealSpeech(text, over: v) else { v.echoInFlight = true; return [] }
            v.heard = steadyHeard(shown: v.heard, partial: text)
            return bargeIn(&v)
        }
        // Just after Claude stopped, its last words can still be on their way through the
        // recognizer: not shown as yours.
        if !v.holding, !v.heldUtterance, v.heard.isEmpty, isEcho(text, of: v.recent) {
            v.echoInFlight = true
            return []
        }
        v.heard = steadyHeard(shown: v.heard, partial: text)
        return []

    case let .finished(text):
        v.heard = ""
        v.failures = 0
        v.awaitingWords = false
        let held = v.heldUtterance
        v.heldUtterance = v.holding
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var effects: [VoiceEffect] = []
        // Claude's own voice, heard back through the speaker, isn't a line from the person. A
        // held mic is deliberate: it's always theirs.
        if !t.isEmpty, held || !isEcho(t, of: v.recent + saidForms(v, v.saying) + v.queue) {
            effects += bargeIn(&v)
            effects.append(.send(t))
            caption(&v, CallCaption(who: .you, text: t))
            v.waitingForClaude = true
        }
        v.echoInFlight = false
        if v.settleAfterUtterance {
            v.settleAfterUtterance = false
            if v.saying == nil { v.recent = [] }
        }
        // An open (or still held) mic listens for the next utterance.
        if v.listening { effects.append(.startListening) }
        return effects

    case .recognizerFailed:
        v.heard = ""
        // That utterance's words won't come now.
        v.echoInFlight = false
        if v.settleAfterUtterance, v.saying == nil { v.recent = [] }
        v.settleAfterUtterance = false
        guard v.listening else { return [] }
        v.failures += 1
        if v.failures >= maxRecognizerFailures {
            v.mic = .muted
            v.holding = false
            v.problem = "Listening stopped working. Tap the mic to try again, or type."
            return [.stopListening(deliver: false)]
        }
        return [.startListening]

    case let .hostSaid(text):
        // Paused, a reply is in the chat but isn't read out later: a backlog after a phone call
        // isn't a conversation.
        v.waitingForClaude = false
        guard v.phoneSpeaks, v.speaker, v.paused == nil else {
            // Read, not heard (Claude's voice off here, or paused): the reply is the caption,
            // as the Mac shows its last line when its voice is off (Codex review).
            if v.phoneSpeaks { caption(&v, CallCaption(who: .claude, text: text.trimmingCharacters(in: .whitespacesAndNewlines))) }
            // With the voice turned off it's read in full there; paused, nobody's there to read it.
            if v.phoneSpeaks, !v.speaker, v.paused == nil { deliver(&v, text) }
            return []
        }
        let sentences = speechSentences(text)
        guard !sentences.isEmpty else { return [] }
        v.voicing.append(VoicedReply(text: text.trimmingCharacters(in: .whitespacesAndNewlines), sentences: sentences))
        if v.saying == nil {
            v.saying = sentences[0]
            v.queue += sentences.dropFirst()
            remember(&v, sentences[0])
            started(&v)
            return [.speak(sentences[0])]
        }
        v.queue += sentences
        return []

    case let .bridgeSaid(text):
        let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !line.isEmpty, v.phoneSpeaks, v.speaker, v.paused == nil, v.waitingForClaude,
              v.saying == nil, v.queue.isEmpty, !v.holding else { return [] }
        v.saying = line
        v.bridging = true
        remember(&v, line)
        return [.speakBridge(line)]

    case .sentenceDone:
        guard v.saying != nil else { return [] }
        // The last sentence of the oldest reply being said has played: that reply was heard whole.
        if !v.bridging, let first = v.voicing.first, first.started >= first.sentences.count {
            v.voicing.removeFirst()
            deliver(&v, first.text)
        }
        v.bridging = false
        v.sounding = false
        if v.queue.isEmpty {
            v.saying = nil
            v.voicing = []
            return []
        }
        let next = v.queue.removeFirst()
        v.saying = next
        remember(&v, next)
        started(&v)
        return [.speak(next)]

    case .interrupt:
        return cutOff(&v)

    case .cutOnMac:
        if !v.phoneSpeaks, let i = v.said.lastIndex(where: { $0.who == .claude }) { v.said[i].cut = true }
        return []

    case .echoSettled:
        guard v.saying == nil else { return [] }
        // An utterance that began as Claude's voice is still with the recognizer: its words
        // are checked against `recent` when they come, and `recent` goes after.
        if v.echoInFlight { v.settleAfterUtterance = true } else { v.recent = [] }
        return []

    case .speakerTapped:
        v.speaker.toggle()
        return v.speaker ? [] : silence(&v)

    case let .meetingOnPhone(on):
        v.phoneSpeaks = on
        v.lineDown = false
        if v.problem == lineDownProblem { v.problem = nil }
        if !on { v.paused = nil; v.awaySince = nil; v.startNotice = false }
        if on, !v.startNoticeOffered {
            v.startNoticeOffered = true
            v.startNotice = v.mic == .muted
        }
        return on ? [] : silence(&v)

    case .wrapUp:
        // Words still on their way from a released hold are dropped too (Codex review).
        let wasListening = v.listening || v.awaitingWords
        v.mic = .muted
        v.holding = false
        v.heard = ""
        v.awaitingWords = false
        // Off in Settings to turn the mic on: coming back after the wrap-up mustn't open it.
        v.guide = false
        v.startNotice = false
        v.pending = nil
        return wasListening ? [.stopListening(deliver: false)] : []

    case .ended:
        let wasListening = v.listening || v.awaitingWords
        v.awaitingWords = false
        v.mic = .muted
        v.holding = false
        v.heard = ""
        v.pending = nil
        v.paused = nil
        v.awaySince = nil
        v.lineDown = false
        if v.problem == lineDownProblem { v.problem = nil }
        // The call is over on this phone: nothing later (an echo settling, a late sentence) may
        // open the line again (Codex review).
        v.phoneSpeaks = false
        if v.permission == .explaining || v.permission == .asking { v.permission = .unknown }
        v.guide = false
        v.backOn = false
        v.startNotice = false
        v.startNoticeOffered = false
        v.waitingForClaude = false
        v.said = []
        v.recent = []
        v.echoInFlight = false
        v.settleAfterUtterance = false
        var effects = silence(&v)
        if wasListening { effects.insert(.stopListening(deliver: false), at: 0) }
        return effects

    case .interruptionBegan:
        // Only a call on this phone pauses; outside one there's nothing to stop.
        guard v.phoneSpeaks || v.listening || v.awaitingWords else { return [] }
        // Away from the app already: it stays that way, and only Resume brings it back.
        guard v.paused != .away else { return [] }
        let wasListening = v.listening || v.awaitingWords
        v.paused = .interrupted
        // The finger is off the button by the time a phone call is answered; half a sentence
        // isn't sent. The mic's mute stays as it was.
        v.holding = false
        v.heldUtterance = false
        v.awaitingWords = false
        v.heard = ""
        var effects = silence(&v)
        if wasListening { effects.insert(.stopListening(deliver: false), at: 0) }
        return effects

    case let .interruptionEnded(shouldResume):
        guard v.paused == .interrupted else { return [] }
        guard shouldResume else {
            v.paused = .waiting
            return []
        }
        return resume(&v)

    case .resumeTapped:
        guard v.paused != nil else { return [] }
        return resume(&v)

    case let .routeChanged(headset):
        let had = v.headset
        v.headset = headset
        if had == nil, headset != nil {
            // AirPods in: iOS moves the call to them, mic and all.
            v.output = .headset
            return [.route(.headset)] + relisten(&v)
        }
        guard had != nil, headset == nil, v.output == .headset else { return [] }
        // AirPods out: back to the phone's own output. What Claude was saying stops rather
        // than carrying on out loud where people can hear it; the rest is in the chat.
        v.output = v.builtIn
        return silence(&v) + [.route(v.output)] + relisten(&v)

    case let .appLeft(at):
        // Only a meeting on this phone pauses; one followed from the Mac goes on there.
        guard v.phoneSpeaks, v.paused != .away else { return [] }
        let wasListening = v.listening || v.awaitingWords
        v.paused = .away
        v.awaySince = at
        v.holding = false
        v.heldUtterance = false
        v.awaitingWords = false
        v.heard = ""
        var effects = silence(&v)
        if wasListening { effects.insert(.stopListening(deliver: false), at: 0) }
        return effects

    case let .outputChosen(output):
        guard output != v.output, output != .headset || v.headset != nil else { return [] }
        // The mic moves with a headset; between the speaker and the earpiece it stays.
        let micMoves = (output == .headset) != (v.output == .headset)
        v.output = output
        if output != .headset { v.builtIn = output }
        return [.route(output)] + (micMoves ? relisten(&v) : [])
    }
}

private func resume(_ v: inout CallVoice) -> [VoiceEffect] {
    v.paused = nil
    v.awaySince = nil
    // Resume tries the line again too.
    v.lineDown = false
    if v.problem == lineDownProblem { v.problem = nil }
    return v.listening ? [.startListening] : []
}

/// The mic moved (to a headset, or back): a fresh recognizer for the new input. Words half
/// heard on the old one are dropped.
private func relisten(_ v: inout CallVoice) -> [VoiceEffect] {
    guard v.listening else { return [] }
    v.heard = ""
    return [.stopListening(deliver: false), .startListening]
}

private func ask(_ v: inout CallVoice, for intent: CallVoice.Intent) -> [VoiceEffect] {
    switch v.permission {
    case .unknown:
        v.permission = .explaining
        v.pending = intent
        return [.explain]
    case .denied, .restricted:
        // iOS won't ask again: the guide to Settings (or, restricted, who can allow it).
        v.guide = true
        v.pending = intent
        return []
    case .explaining, .asking, .granted:
        return []
    }
}

/// Stops Claude's voice on this phone, and drops what it hadn't said yet.
private func bargeIn(_ v: inout CallVoice) -> [VoiceEffect] {
    guard v.saying != nil || !v.queue.isEmpty else { return [] }
    return cutOff(&v)
}

/// The person cut Claude off (talking over it, a tap on the orb, Next): it stops, and each reply
/// it was in the middle of is reported with what was said of it, so the chat marks it and Claude
/// hears where it was cut. The caption says "you cut in".
private func cutOff(_ v: inout CallVoice) -> [VoiceEffect] {
    guard v.saying != nil else { return silence(&v) }
    var effects: [VoiceEffect] = []
    // The first is the one cut mid-way (in its last sentence, perhaps); any after it never started.
    for r in v.voicing {
        let said = r.sentences.prefix(r.started).joined(separator: " ")
        let unsaid = r.sentences.dropFirst(r.started).joined(separator: " ")
        effects.append(.cutOff(text: r.text, said: said, unsaid: unsaid))
    }
    if let i = v.said.lastIndex(where: { $0.who == .claude }) { v.said[i].cut = true }
    return silence(&v) + effects
}

private func silence(_ v: inout CallVoice) -> [VoiceEffect] {
    let was = v.saying != nil
    v.saying = nil
    v.sounding = false
    v.queue = []
    v.voicing = []
    return was ? [.stopSpeaking] : []
}

private func deliver(_ v: inout CallVoice, _ text: String) {
    v.delivered += 1
    v.lastDelivered = text.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// A sentence of the oldest reply in `voicing` started (`saying` was just set to it).
private func started(_ v: inout CallVoice) {
    while let first = v.voicing.first, first.started >= first.sentences.count { v.voicing.removeFirst() }
    guard !v.voicing.isEmpty else { return }
    v.voicing[0].started += 1
}

/// One of Claude's replies being said on this phone.
public struct VoicedReply: Sendable, Equatable {
    public var text: String
    public var sentences: [String]
    /// Sentences that started to sound (the one cut mid-way counts: it was heard in part).
    public var started = 0
}

/// Adds a caption, keeping the last two. The same line twice (a partial that became final, a
/// sentence said again) shows once.
private func caption(_ v: inout CallVoice, _ c: CallCaption) {
    if v.said.last == c { return }
    var c = c
    c.id = v.captionSeq
    v.captionSeq += 1
    v.said.append(c)
    if v.said.count > 2 { v.said.removeFirst(v.said.count - 2) }
}

private func remember(_ v: inout CallVoice, _ sentence: String) {
    v.recent += saidForms(v, sentence)
    if v.recent.count > 8 { v.recent.removeFirst(v.recent.count - 8) }
}

/// A sentence as written and, when a corrected word changes it, as the voice says it.
private func saidForms(_ v: CallVoice, _ sentence: String?) -> [String] {
    guard let sentence else { return [] }
    let said = SaidRight.apply(sentence, v.sayAs)
    return said == sentence ? [sentence] : [sentence, said]
}

/// Words, not a cough: at least two of them, and not Claude's own voice coming back.
func isRealSpeech(_ text: String, over v: CallVoice) -> Bool {
    let words = wordsOf(text)
    guard words.count >= 2 else { return false }
    if v.heldUtterance { return true }
    return !isEcho(text, of: v.recent + saidForms(v, v.saying))
}

/// Most of what was heard is in what Claude just said: the speaker leaking into the mic. Echo
/// cancellation catches most of it; this catches the rest. Words match loosely, since the
/// recognizer mishears a loudspeaker ("cards" for "card", "its" for "it's").
public func isEcho(_ heard: String, of said: [String]) -> Bool {
    let words = wordsOf(heard)
    guard !words.isEmpty, !said.isEmpty else { return false }
    let spoken = Set(said.flatMap(wordsOf))
    let matched = words.filter { w in spoken.contains(w) || (w.count >= 4 && spoken.contains { nearlySame(w, $0) }) }.count
    return Double(matched) / Double(words.count) >= 0.7
}

/// One letter added, dropped or changed.
private func nearlySame(_ a: String, _ b: String) -> Bool {
    let a = Array(a), b = Array(b)
    guard abs(a.count - b.count) <= 1, b.count >= 3 else { return false }
    var i = 0, j = 0, edits = 0
    while i < a.count, j < b.count {
        if a[i] == b[j] { i += 1; j += 1; continue }
        edits += 1
        if edits > 1 { return false }
        if a.count > b.count { i += 1 } else if b.count > a.count { j += 1 } else { i += 1; j += 1 }
    }
    return edits + (a.count - i) + (b.count - j) <= 1
}

private func wordsOf(_ s: String) -> [String] {
    s.lowercased()
        .components(separatedBy: CharacterSet.alphanumerics.inverted)
        .filter { !$0.isEmpty }
}

/// A reply as the sentences it's spoken in, one at a time: the Mac's `speechSentences`
/// (src/service/app-channel.ts), so the phone pauses where the Mac would.
public func speechSentences(_ text: String) -> [String] {
    var out: [String] = []
    for line in text.components(separatedBy: .newlines) {
        var current = ""
        let chars = Array(line)
        var i = 0
        while i < chars.count {
            let c = chars[i]
            current.append(c)
            if ".!?…".contains(c), i + 1 < chars.count, chars[i + 1].isWhitespace {
                out.append(current)
                current = ""
                while i + 1 < chars.count, chars[i + 1].isWhitespace { i += 1 }
            }
            i += 1
        }
        out.append(current)
    }
    return out.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
}
