import Foundation
import Testing
@testable import InLoopKit

@Suite("Why the iPhone can't reach its Mac, and what fixes it (ADR-074)")
struct ReachTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    var away: AppState.Connection { .offline(since: t0, reason: .unreachable) }

    func cause(_ f: Reach.Facts) -> Reach.Cause? { Reach.diagnose(f) }

    @Test("connected, finding it, unpaired or an older Mac: no diagnosis, they have their own words")
    func notOffline() {
        #expect(cause(.init(connection: .online(since: t0))) == nil)
        #expect(cause(.init(connection: .connecting)) == nil)
        #expect(cause(.init(connection: .offline(since: t0, reason: .unpaired))) == nil)
        #expect(cause(.init(connection: .offline(since: t0, reason: .incompatible("old")))) == nil)
    }

    @Test("Connect's relay says asleep: asleep since its last word")
    func relayAsleep() {
        #expect(cause(.init(connection: .offline(since: t0, reason: .asleep), connectOn: true, network: .cellular))
            == .asleep(since: t0, saidSo: false))
        // The relay says asleep when In the Loop quits too: the Mac's own word wins.
        #expect(cause(.init(connection: .offline(since: t0, reason: .asleep), connectOn: true, network: .cellular, macAway: .quit))
            == .closed(since: t0))
    }

    @Test("the Mac's own last word on the Wi-Fi: asleep, or In the Loop closed")
    func macSaid() {
        #expect(cause(.init(connection: away, network: .wifi, macAway: .sleep)) == .asleep(since: t0, saidSo: true))
        #expect(cause(.init(connection: away, network: .wifi, macAway: .quit)) == .closed(since: t0))
        // Even with Local Network off afterwards, what the Mac said is the more certain.
        #expect(cause(.init(connection: away, network: .wifi, localNetworkDenied: true, macAway: .quit)) == .closed(since: t0))
    }

    @Test("no network on the phone comes first")
    func phoneOffline() {
        #expect(cause(.init(connection: away, connectOn: true, relayAnswered: false, network: .none)) == .phoneOffline)
        #expect(cause(.init(connection: away, network: .none, macAway: .sleep)) == .phoneOffline)
    }

    @Test("Local Network refused: say so, with Open Settings")
    func localNetwork() {
        let f = Reach.Facts(connection: away, network: .wifi, localNetworkDenied: true)
        #expect(cause(f) == .localNetworkOff)
        let a = ReachAdvice(.localNetworkOff, facts: f, mac: "Jack's Mac mini", ago: { _ in "5 min ago" })
        #expect(a.fix == .openSettings)
        #expect(a.checklist.first { $0.id == "local" }?.known == .problem)
    }

    @Test("Connect off and not on a Wi-Fi: join its Wi-Fi, or turn on Connect")
    func notOnWifi() {
        let f = Reach.Facts(connection: away, network: .cellular)
        #expect(cause(f) == .notOnWifi(cellular: true))
        let a = ReachAdvice(.notOnWifi(cellular: true), facts: f, mac: "M", ago: { _ in "" })
        #expect(a.fix == .turnOnConnect)
        #expect(a.detail.contains("mobile data"))
    }

    @Test("Connect on: a relay that doesn't answer is the phone's connection; one that does isn't")
    func relay() {
        #expect(cause(.init(connection: away, connectOn: true, relayAnswered: false, network: .cellular)) == .relayUnreachable)
        #expect(cause(.init(connection: away, connectOn: true, relayAnswered: true, network: .wifi)) == .unknown)
        // Connect on: being on mobile data isn't a problem, so no "join its Wi-Fi".
        #expect(cause(.init(connection: away, connectOn: true, relayAnswered: true, network: .cellular)) == .unknown)
    }

    @Test("on a Wi-Fi with Connect off and nothing answering: In the Loop closed, asleep or another Wi-Fi")
    func noAnswer() {
        let f = Reach.Facts(connection: away, network: .wifi)
        #expect(cause(f) == .noAnswerOnWifi)
        let a = ReachAdvice(.noAnswerOnWifi, facts: f, mac: "Jack's Mac mini", ago: { _ in "" })
        #expect(a.headline == "Jack's Mac mini isn\u{2019}t answering")
        #expect(a.fix == .turnOnConnect)
    }

    @Test("nothing known: the honest generic line, with the checklist")
    func unknown() {
        let f = Reach.Facts(connection: away)
        #expect(cause(f) == .unknown)
        let a = ReachAdvice(.unknown, facts: f, mac: "M", ago: { _ in "" })
        #expect(a.fix == nil)
        #expect(a.checklist.count == 4)
        #expect(a.checklist.allSatisfy { $0.known == .unknown })
    }

    @Test("every sheet reminds that In the Loop runs on the Mac")
    func reminder() {
        #expect(ReachAdvice.reminder("Jack's Mac mini").contains("runs on Jack's Mac mini"))
    }

    @Test("asleep says since when, and that notes wait")
    func asleepWords() {
        let f = Reach.Facts(connection: .offline(since: t0, reason: .asleep), connectOn: true)
        let a = ReachAdvice(.asleep(since: t0, saidSo: false), facts: f, mac: "M", ago: { _ in "47 min ago" })
        #expect(a.headline == "M is asleep")
        #expect(a.short == "Since 47 min ago \u{B7} notes wait for it")
        #expect(a.checklist.first?.known == .problem)
    }

    @Test("the reducer keeps the Mac's mac-away until it answers again")
    func reducer() throws {
        var s = AppState()
        _ = reduce(&s, .connected(Hello(mac: "M", capabilities: []), at: t0, route: .lan))
        let json = #"{"v":2,"id":"e1","ts":1,"from":"mac","body":{"kind":"events","seq":1,"boot":"b","events":[{"type":"mac-away","why":"quit"}]}}"#
        let env = try #require(Wire.envelope(Data(json.utf8)))
        _ = reduce(&s, .received(env, at: t0))
        #expect(s.macAway == .quit)
        _ = reduce(&s, .connected(Hello(mac: "M", capabilities: []), at: t0, route: .lan))
        #expect(s.macAway == nil)
    }

    @Test("a relay that can't be reached at all reads as not answered, through the real transport")
    func relayUnreachable() async throws {
        let vaults = ConnectVaults.memory()
        let invite = ConnectInvite(owner: "U", mac: "M", invite: "i", pairKey: "k", expiresAt: Date().addingTimeInterval(600))
        vaults.membership.save(ConnectMembership(invite: invite, challenge: "c", label: "Test", approved: true))
        vaults.identity.save(FirebaseIdentity(uid: "P", refreshToken: "r"))
        // Nothing listens on port 1: every request fails as "no network".
        let cloud = try #require(CloudTransport(project: .emulators(firestore: "127.0.0.1:1", auth: "127.0.0.1:1"), vaults: vaults))
        let session = Session(lan: nil, cloud: cloud)
        await #expect(throws: TransportError.self) { try await session.hello() }
        #expect(await session.relayAnswered == false)
    }
}
