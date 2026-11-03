import Foundation
import Testing
@testable import InLoopKit

/// Unpair on the phone: the Mac is told (`phone:leave`) before anything is wiped, and the wipe
/// happens whatever the Mac said.
@Suite("Unpairing from the phone")
struct UnpairingTests {
    /// What happened, in order, across the transport and the wipe.
    actor Log {
        var lines: [String] = []
        func add(_ s: String) { lines.append(s) }
    }

    /// A Mac that answers `phone:leave` one way, and writes each call to the log.
    actor LeavingMac: MacTransport {
        enum Mode { case answers, asleep, away, hangs, forgotten, connectOff, hangsThenWiFi, connectOffEverywhere }
        let mode: Mode
        let log: Log
        var looked = false
        init(_ mode: Mode, log: Log) { self.mode = mode; self.log = log }

        func hello() async throws -> Hello {
            await log.add("hello")
            looked = true
            if mode == .away { throw TransportError.unreachable("down") }
            return Hello(mac: "Fake")
        }

        func call(_ envelope: PhoneEnvelope) async throws -> CallResult {
            await log.add("call \(envelope.call?.method ?? "?")")
            switch mode {
            // On Connect, which was turned off: out there, but the Wi-Fi still answers.
            case .connectOff:
                if looked { return CallResult(for: envelope.id, ok: true) }
                throw TransportError.removed
            case .connectOffEverywhere: throw TransportError.removed
            // A Wi-Fi address that stopped answering; after looking again, the Mac is there.
            case .hangsThenWiFi:
                if looked { return CallResult(for: envelope.id, ok: true) }
                try await Task.sleep(for: .seconds(30))
                return CallResult(for: envelope.id, ok: true)
            case .answers: return CallResult(for: envelope.id, ok: true, result: ["left": true])
            case .asleep: throw TransportError.relayed
            case .away: throw TransportError.unreachable("down")
            case .hangs:
                try await Task.sleep(for: .seconds(30))
                return CallResult(for: envelope.id, ok: true)
            case .forgotten: throw TransportError.unpaired
            }
        }

        nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> { AsyncThrowingStream { $0.finish() } }
        func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope { throw TransportError.unreachable("down") }
    }

    private func unpair(_ mode: LeavingMac.Mode, firstTry: Duration = .milliseconds(150),
                        timeout: Duration = .seconds(2)) async -> (Unpairing.MacHeard, [String]) {
        let log = Log()
        let heard = await Unpairing.run(LeavingMac(mode, log: log), firstTry: firstTry, timeout: timeout) { await log.add("wipe") }
        return (heard, await log.lines)
    }

    @Test func tellsTheMacBeforeWiping() async {
        let (heard, lines) = await unpair(.answers)
        #expect(heard == .removed)
        #expect(lines == ["call phone:leave", "wipe"])
    }

    @Test func aSleepingMacGetsItThroughTheRelay() async {
        let (heard, lines) = await unpair(.asleep)
        #expect(heard == .queued)
        #expect(lines == ["call phone:leave", "wipe"])
        #expect(Unpairing.message(heard, mac: "Studio") == "Removed from this phone. Your Mac will drop it next time it's open.")
    }

    @Test func anUnreachableMacIsLookedForOnceThenTheWipeGoesAhead() async {
        let (heard, lines) = await unpair(.away)
        #expect(heard == .unreachable)
        #expect(lines == ["call phone:leave", "hello", "call phone:leave", "wipe"])
    }

    @Test func aMacThatNeverAnswersDoesNotHoldTheWipe() async {
        let started = Date()
        let (heard, lines) = await unpair(.hangs, firstTry: .milliseconds(100), timeout: .milliseconds(300))
        #expect(heard == .unreachable)
        #expect(lines.last == "wipe")
        #expect(Date().timeIntervalSince(started) < 5)
    }

    @Test func aStalledFirstTryLeavesTimeToFindTheMacAgain() async {
        // Codex review: a dead Wi-Fi address used to take the whole wait.
        let (heard, lines) = await unpair(.hangsThenWiFi)
        #expect(heard == .removed)
        #expect(lines == ["call phone:leave", "hello", "call phone:leave", "wipe"])
    }

    @Test func connectTurnedOffIsNotTheMacForgettingIt() async {
        // Codex review: `.removed` from Connect can mean only that Connect is off; the Wi-Fi pairing
        // stays, so try the other way, and say so if nothing answers.
        let (heard, lines) = await unpair(.connectOff)
        #expect(heard == .removed)
        #expect(lines == ["call phone:leave", "hello", "call phone:leave", "wipe"])
        let (alone, _) = await unpair(.connectOffEverywhere)
        #expect(alone == .unreachable)
    }

    @Test func aMacThatAlreadyForgotItCountsAsRemoved() async {
        let (heard, _) = await unpair(.forgotten)
        #expect(heard == .removed)
    }

    @Test func noConnectionAtAllStillWipes() async {
        let log = Log()
        let heard = await Unpairing.run(nil) { await log.add("wipe") }
        #expect(heard == .unreachable)
        #expect(await log.lines == ["wipe"])
    }

    @Test func leaveMayWaitInTheRelayButNeverInTheOutbox() {
        #expect(PhoneMethod.durable.contains(PhoneMethod.leave))
        #expect(!PhoneMethod.queueable.contains(PhoneMethod.leave))
        #expect(PhoneMethod.queueable.isSubset(of: PhoneMethod.durable))
    }
}
