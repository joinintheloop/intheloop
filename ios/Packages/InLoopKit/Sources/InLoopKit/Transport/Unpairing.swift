import Foundation

/// Unpairing from the phone (Settings › Unpair this iPhone). The Mac is told first
/// (`phone:leave`), briefly and best effort, so its own list drops this phone; then the phone
/// wipes itself whatever the answer, because the person asked for that and nothing on the Mac
/// may stand in the way. Telling the Mac goes before the wipe: the wipe deletes the Wi-Fi secret
/// and the Connect identity that the call needs.
public enum Unpairing {
    /// What the Mac heard of it.
    public enum MacHeard: Sendable, Equatable {
        /// It answered (or already didn't know this phone): it has forgotten it.
        case removed
        /// Through Connect, while the Mac sleeps: the request waits in the relay, and the Mac
        /// forgets this phone when it next opens.
        case queued
        /// Couldn't tell: not on its Wi-Fi, no Connect, or no answer in time.
        case unreachable
    }

    /// Tells the Mac, then runs `wipe` (once, whatever happened), and says what the Mac heard.
    public static func run(_ transport: (any MacTransport)?, firstTry: Duration = .seconds(3),
                           timeout: Duration = .seconds(12), wipe: @Sendable () async -> Void) async -> MacHeard {
        let heard = await tellMac(transport, firstTry: firstTry, timeout: timeout)
        await wipe()
        return heard
    }

    /// Sends `phone:leave` on the route in use, given `firstTry`; if that doesn't answer (or
    /// Connect says this phone is out, which can mean only that Connect was turned off while the
    /// Wi-Fi pairing stays), it looks for the Mac again (the Wi-Fi, then Connect, where a sleeping
    /// Mac's mailbox still takes it) and sends once more, within `timeout` in all.
    public static func tellMac(_ transport: (any MacTransport)?, firstTry: Duration = .seconds(3),
                               timeout: Duration = .seconds(12)) async -> MacHeard {
        guard let transport else { return .unreachable }
        let env = PhoneEnvelope.call(PhoneMethod.leave)
        let clock = ContinuousClock()
        let deadline = clock.now + timeout
        switch await attempt(env, on: transport, within: min(firstTry, timeout), lookFirst: false) {
        case let .done(heard): return heard
        case .tryAgain: break
        }
        let left = deadline - clock.now
        guard left > .zero else { return .unreachable }
        switch await attempt(env, on: transport, within: left, lookFirst: true) {
        case let .done(heard): return heard
        // Connect still says it's out and nothing else answered: the Wi-Fi pairing may remain.
        case .tryAgain: return .unreachable
        }
    }

    private enum Attempt: Sendable { case done(MacHeard), tryAgain }

    private static func attempt(_ env: PhoneEnvelope, on transport: any MacTransport, within limit: Duration,
                                lookFirst: Bool) async -> Attempt {
        do {
            return .done(try await Session.within(limit) {
                if lookFirst { _ = try? await transport.hello() }
                return heard(try await transport.call(env))
            })
        } catch TransportError.relayed {
            return .done(.queued)
        } catch TransportError.unpaired {
            // The Mac answered on its Wi-Fi: it doesn't know this phone any more.
            return .done(.removed)
        } catch {
            return .tryAgain
        }
    }

    private static func heard(_ r: CallResult) -> MacHeard { r.ok ? .removed : .unreachable }

    /// One line for the person, after the phone has wiped itself.
    public static func message(_ heard: MacHeard, mac: String) -> String {
        switch heard {
        case .removed: "Unpaired. \(mac) has forgotten this iPhone too."
        case .queued: "Removed from this phone. Your Mac will drop it next time it's open."
        case .unreachable: "Removed from this phone. If \(mac) still lists it, unpair it there in Settings › Your phone."
        }
    }
}
