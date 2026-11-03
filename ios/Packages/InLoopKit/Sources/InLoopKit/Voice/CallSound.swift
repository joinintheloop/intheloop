import Foundation

// The call's sounds (ADR-075), made from a few sine waves when they're played: no recordings,
// nothing licensed, nothing to download. The Mac app keeps an identical copy of this file at
// mac/Sources/InLoop/CallSound.swift (test/call-sounds.test.ts keeps the two the same).
//
// Each note is a soft struck bar: the fundamental, a quiet octave and a faint woody partial, a
// few milliseconds of attack and a quick exponential fade. Quiet on purpose (about -17 dBFS at
// the peak, well under Claude's voice), and short: 0.4 to 0.7 seconds.

/// One of the call's sounds.
public enum CallCue: String, CaseIterable, Sendable {
    /// You're in, and Claude is there: two notes rising a fifth.
    case join
    /// You left, or the meeting ended: the same two notes, falling.
    case leave
    /// A decision or a confirmation card has landed: one soft note.
    case card
    /// It's decided (or confirmed): a quick rising third.
    case decided
}

public enum CallSound {
    /// The sounds' sample rate: mono, 24 kHz, which is plenty for notes under 3 kHz.
    public static let rate = 24_000.0

    private struct Note {
        var at: Double // seconds from the start
        var hz: Double
        var gain: Float
        var decay: Double // seconds for the note to fall to about a third
    }

    private static func notes(_ cue: CallCue) -> [Note] {
        switch cue {
        case .join: [Note(at: 0, hz: 587.33, gain: 0.8, decay: 0.16), Note(at: 0.12, hz: 880.0, gain: 1, decay: 0.16)]
        case .leave: [Note(at: 0, hz: 880.0, gain: 0.8, decay: 0.16), Note(at: 0.12, hz: 587.33, gain: 0.9, decay: 0.16)]
        case .card: [Note(at: 0, hz: 739.99, gain: 0.7, decay: 0.11)]
        case .decided: [Note(at: 0, hz: 739.99, gain: 0.75, decay: 0.1), Note(at: 0.075, hz: 932.33, gain: 0.9, decay: 0.15)]
        }
    }

    /// The loudest any sound gets (about -17 dBFS): heard over a room, never over Claude.
    public static let peak: Float = 0.14

    /// How long the sound lasts, in seconds, to the sample.
    public static func duration(_ cue: CallCue) -> Double {
        Double(samples(cue).count) / rate
    }

    /// The sound, as mono samples at `rate`.
    public static func samples(_ cue: CallCue) -> [Float] {
        let notes = notes(cue)
        // Each note rings for three and a half of its decays (about -30 dB by then), then the sound ends.
        let end = notes.map { $0.at + $0.decay * 3.5 }.max() ?? 0
        var out = [Float](repeating: 0, count: Int((end * rate).rounded(.up)))
        let attack = 0.006
        for n in notes {
            let start = Int(n.at * rate)
            for i in start..<out.count {
                let t = Double(i - start) / rate
                let rise = min(1, t / attack)
                let env = rise * rise * exp(-t / n.decay)
                let w = 2 * Double.pi * n.hz * t
                // A struck bar: the fundamental, a quiet octave that fades sooner, a faint partial
                // a little under three times up (what makes it wood or glass, not a beep).
                let tone = sin(w) + 0.22 * sin(2 * w) * exp(-t / 0.05) + 0.06 * sin(2.76 * w) * exp(-t / 0.03)
                out[i] += Float(env * tone) * n.gain
            }
        }
        // Scaled to the peak, and the last few milliseconds faded to nothing (no click).
        let loudest = out.map(abs).max() ?? 1
        let scale = loudest > 0 ? peak / loudest : 0
        let fade = Int(0.02 * rate)
        for i in out.indices {
            let tail = out.count - i
            out[i] *= scale * (tail < fade ? Float(tail) / Float(fade) : 1)
        }
        return out
    }

    /// The sound as a 16-bit mono WAV, for players that take a file.
    public static func wav(_ cue: CallCue) -> Data {
        let s = samples(cue)
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        let bytes = UInt32(s.count * 2)
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes)
        d.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1)
        u32(UInt32(rate)); u32(UInt32(rate) * 2); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(bytes)
        for v in s { u16(UInt16(bitPattern: Int16(max(-1, min(1, v)) * 32767))) }
        return d
    }
}
