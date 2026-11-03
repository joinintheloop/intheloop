import Foundation
import Testing
@testable import InLoopKit

/// ADR-095: a question the host hands to a background Claude, on the phone: the job events and
/// `meeting:jobs` decode, later revisions win, the chip shows the right one, and the phone tells
/// the Mac what it saw (`seen`) and what it said to the end (`heard`).
@Suite("Background jobs in a meeting")
struct JobsTests {
    let t0 = Date(timeIntervalSince1970: 1_793_640_000)

    private func jobEvents() throws -> [PhoneEvent] {
        try #require(try fixture("events-jobs.json").events).events
    }

    private func jobs(_ events: [PhoneEvent]) -> [PhoneJob] {
        events.compactMap { if case let .job(j) = $0.kind { return j }; return nil }
    }

    private func job(_ id: String, _ state: PhoneJob.State, rev: Int, since: TimeInterval = 0,
                     line: String? = nil, detail: String? = nil) -> PhoneJob {
        PhoneJob(id: id, question: "Q \(id)?", state: state, since: t0.addingTimeInterval(since), line: line, detail: detail, rev: rev)
    }

    private func job(_ state: PhoneJob.State, rev: Int, line: String? = nil) -> PhoneJob {
        job("job_aaaa", state, rev: rev, line: line)
    }

    // MARK: The protocol

    @Test func jobEventsDecode() throws {
        let all = jobs(try jobEvents())
        #expect(all.map(\.state) == [.working, .ready, .saying, .said, .failed])
        #expect(all.map(\.rev) == [2, 3, 4, 5, 4])
        let working = all[0]
        #expect(working.id == "job_k3m9xq")
        #expect(working.question == "What does one customer cost on Instagram compared with the newsletter?")
        #expect(working.since == Date(timeIntervalSince1970: 1_793_640_000))
        #expect(all[1].topic == "cost per customer by channel")
        #expect(all[1].endedAt == Date(timeIntervalSince1970: 1_793_640_041))
        #expect(all[2].line?.hasPrefix("Claude's back on the cost per customer") == true)
        let said = all[3]
        #expect(said.spoken?.hasPrefix("Your numbers don't split") == true)
        #expect(said.detail?.contains("£520") == true)
        #expect(said.sources == [.init(kind: "file", ref: "site/board/numbers.csv")])
        #expect(said.confidence == "sure")
        #expect(all[4].id == "job_t7v8w9")
    }

    @Test func anUnknownStateReadsAsWorking() {
        let raw: JSONValue = ["type": "job", "job": ["id": "job_zz99", "question": "Why?", "state": "pondering",
                                                    "since": .number(1_793_640_000_000), "rev": 1]]
        guard case let .job(j) = PhoneEvent(raw).kind else { Issue.record("not a job"); return }
        #expect(j.state == .working)
        // No id or rev: it can't be ordered or acknowledged, so it isn't a job.
        #expect(PhoneEvent(["type": "job", "job": ["question": "Why?", "rev": 1]]).kind == .other("job"))
        #expect(PhoneEvent(["type": "job", "job": ["id": "job_zz99"]]).kind == .other("job"))
    }

    @Test func theJobCalls() throws {
        let seen = try #require(try fixture("call-meeting-job.json").call)
        #expect(seen.method == PhoneMethod.meetingJob)
        #expect(seen.args == [["id": "job_k3m9xq", "action": "seen", "rev": 3]])
        let list = try #require(try fixture("call-meeting-jobs.json").call)
        #expect(list.method == PhoneMethod.meetingJobs && list.args.isEmpty)
        let floor = try #require(try fixture("call-meeting-floor.json").call)
        #expect(floor.method == PhoneMethod.meetingFloor)
        #expect(floor.args == [["floor": "hearing"]])
    }

    @Test func meetingJobsAnswerDecodes() throws {
        let r = try #require(try fixture("result-meeting-jobs.json").result)
        #expect(r.ok && r.for == "fx-call-meeting-jobs")
        let list = try #require(PhoneJob.list(r.result))
        #expect(list.count == 1)
        #expect(list[0].state == .working && list[0].note == "Still looking" && list[0].rev == 2)
        #expect(PhoneJob.list(["something": "else"]) == nil)
    }

    // MARK: Revisions

    @Test func laterRevisionsWinAndOlderOnesAreIgnored() {
        var jobs = MeetingJobs()
        #expect(jobs.apply(job(.working, rev: 2), at: t0) == .new)
        #expect(jobs.apply(job(.ready, rev: 3), at: t0) == .updated(from: .working))
        #expect(jobs.apply(job(.ready, rev: 3), at: t0) == .repeated)
        // A resend of rev 2 that arrives after rev 3 changes nothing.
        #expect(jobs.apply(job(.working, rev: 2), at: t0) == .stale)
        #expect(jobs["job_aaaa"]?.state == .ready)
    }

    @Test func theFixtureStreamEndsSaidAndFailed() throws {
        var state = AppState()
        reduce(&state, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        let env = try fixture("events-jobs.json")
        reduce(&state, .received(env, at: t0))
        let m = try #require(state.meeting)
        #expect(m.jobs["job_k3m9xq"]?.state == .said)
        #expect(m.jobs["job_k3m9xq"]?.rev == 5)
        #expect(m.jobs["job_t7v8w9"]?.state == .failed)
        // The said job's detail is in the chat as Claude's, with its sources, and never spoken.
        let detail = try #require(m.transcript.last)
        #expect(detail.who == .claude && detail.aside)
        #expect(detail.text.hasPrefix("numbers.csv has ad spend"))
        #expect(detail.refs == ["site/board/numbers.csv"])
        // The same events again (a replay) add nothing.
        var again = state
        reduce(&again, .received(PhoneEnvelope(id: "x", from: .mac, body: .events(EventBatch(seq: 10, boot: "boot-a1", events: env.events!.events))), at: t0))
        #expect(again.meeting?.transcript.count == m.transcript.count)
    }

    @Test func aJobNeverStartsAMeeting() throws {
        var state = AppState()
        reduce(&state, .received(try fixture("events-jobs.json"), at: t0))
        #expect(state.meeting == nil)
    }

    @Test func meetingJobsReplacesTheList() throws {
        var state = AppState()
        reduce(&state, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        reduce(&state, .jobAnswered(job("job_gone", .working, rev: 1), at: t0))
        reduce(&state, .jobAnswered(job("job_k3m9xq", .working, rev: 1), at: t0))
        let fetched = try #require(PhoneJob.list(try fixture("result-meeting-jobs.json").result?.result))
        reduce(&state, .jobsFetched(fetched, at: t0))
        let m = try #require(state.meeting)
        #expect(m.jobs.all.map(\.id) == ["job_k3m9xq"])
        #expect(m.jobs["job_k3m9xq"]?.note == "Still looking")
        // A newer revision that came on the stream meanwhile stays.
        reduce(&state, .jobAnswered(job("job_k3m9xq", .ready, rev: 7), at: t0))
        reduce(&state, .jobsFetched(fetched, at: t0))
        #expect(state.meeting?.jobs["job_k3m9xq"]?.state == .ready)
    }

    // MARK: The chip

    @Test func theChipShowsTheNewestOpenJobWithTheCountOfOthers() {
        var jobs = MeetingJobs()
        #expect(jobs.chip(at: t0) == nil)
        jobs.apply(job("job_old", .working, rev: 1, since: 0), at: t0)
        jobs.apply(job("job_new", .ready, rev: 1, since: 30), at: t0)
        let chip = jobs.chip(at: t0)
        #expect(chip?.job.id == "job_new" && chip?.more == 1)
        #expect(chip?.title == "Claude\u{2019}s answer is ready" && chip?.tell == "Tell me" && chip?.cancellable == false)
        // Once the newest is said, the older one shows on its own.
        jobs.apply(job("job_new", .said, rev: 2, since: 30), at: t0)
        let next = jobs.chip(at: t0)
        #expect(next?.job.id == "job_old" && next?.more == 0)
        #expect(next?.title == "Claude is looking into: Q job_old?" && next?.tell == "Tell me now" && next?.cancellable == true)
        jobs.apply(job("job_old", .cancelled, rev: 2), at: t0)
        #expect(jobs.chip(at: t0) == nil)
    }

    @Test func aFailedJobShowsForAFewSecondsThenGoes() {
        var jobs = MeetingJobs()
        jobs.apply(job(.working, rev: 1), at: t0)
        jobs.apply(job(.failed, rev: 2), at: t0.addingTimeInterval(60))
        let at = t0.addingTimeInterval(61)
        #expect(jobs.chip(at: at)?.title == "Claude couldn\u{2019}t find that")
        #expect(jobs.chip(at: at)?.tell == nil)
        #expect(jobs.nextChange(after: at) == t0.addingTimeInterval(64))
        #expect(jobs.chip(at: t0.addingTimeInterval(64.5)) == nil)
    }

    @Test func savingAndFiledHideOrStayQuiet() {
        var jobs = MeetingJobs()
        jobs.apply(job(.saying, rev: 1, line: "Here it is."), at: t0)
        let chip = jobs.chip(at: t0)
        #expect(chip?.title == "Claude\u{2019}s answer" && chip?.tell == nil && chip?.cancellable == false)
        jobs.apply(job(.filed, rev: 2), at: t0)
        #expect(jobs.chip(at: t0) == nil)
    }

    @Test func elapsedTime() {
        #expect(jobElapsed(since: t0, now: t0.addingTimeInterval(41)) == "0:41")
        #expect(jobElapsed(since: t0, now: t0.addingTimeInterval(125)) == "2:05")
        // The Mac's clock a little ahead of the phone's: never negative.
        #expect(jobElapsed(since: t0, now: t0.addingTimeInterval(-3)) == "0:00")
    }

    // MARK: What the phone tells the Mac

    @Test func everyJobEventIsAcknowledgedRepeatsToo() throws {
        var r = JobReceipts()
        let events = try jobEvents()
        let acks = r.received(events)
        #expect(acks == [.init(id: "job_k3m9xq", rev: 2), .init(id: "job_k3m9xq", rev: 3), .init(id: "job_k3m9xq", rev: 4),
                         .init(id: "job_k3m9xq", rev: 5), .init(id: "job_t7v8w9", rev: 4)])
        // The Mac resends what it didn't hear back about: acknowledged again.
        #expect(r.received([events[1]]) == [.init(id: "job_k3m9xq", rev: 3)])
        // Anything else in a batch isn't.
        #expect(r.received([PhoneEvent(["type": "host", "text": "Hi."])]).isEmpty)
    }

    @Test func heardOnceTheJobsLineHasPlayedToTheEnd() throws {
        var r = JobReceipts()
        let events = try jobEvents()
        _ = r.received(Array(events.prefix(3))) // working, ready, saying
        let line = try #require(jobs(events)[2].line)
        // Another of Claude's lines finishing isn't it.
        #expect(r.finished("Something else entirely.") == nil)
        #expect(r.finished("  " + line + "\n") == "job_k3m9xq")
        // Once only.
        #expect(r.finished(line) == nil)
    }

    @Test func aLineNoLongerBeingSaidIsntListenedFor() throws {
        var r = JobReceipts()
        let events = try jobEvents()
        _ = r.received(Array(events.prefix(4))) // … saying, said
        #expect(r.finished(try #require(jobs(events)[2].line)) == nil)
        // An older revision arriving late doesn't bring it back.
        var late = JobReceipts()
        _ = late.received([events[3], events[2]])
        #expect(late.finished(try #require(jobs(events)[2].line)) == nil)
    }

    // MARK: Played to the end, or cut off

    private func onPhone() -> CallVoice {
        var v = CallVoice()
        v.permission = .granted
        reduce(&v, .meetingOnPhone(true))
        return v
    }

    @Test func aReplyCountsAsDeliveredWhenItsLastSentencePlays() {
        var v = onPhone()
        reduce(&v, .hostSaid("First one. Second one."))
        reduce(&v, .hostSaid("Next reply."))
        reduce(&v, .sentenceDone)
        #expect(v.delivered == 0)
        reduce(&v, .sentenceDone)
        #expect(v.delivered == 1 && v.lastDelivered == "First one. Second one.")
        reduce(&v, .sentenceDone)
        #expect(v.delivered == 2 && v.lastDelivered == "Next reply.")
    }

    @Test func aReplyCutOffIsntDelivered() {
        var v = onPhone()
        reduce(&v, .hostSaid("First one. Second one."))
        reduce(&v, .sentenceDone)
        reduce(&v, .interrupt)
        reduce(&v, .sentenceDone)
        #expect(v.delivered == 0)
    }

    @Test func aBridgeLineIsntAReply() {
        var v = onPhone()
        reduce(&v, .typed("Hello?"))
        reduce(&v, .bridgeSaid("One moment."))
        reduce(&v, .sentenceDone)
        #expect(v.delivered == 0)
    }

    @Test func withClaudesVoiceOffTheCaptionDeliversIt() {
        var v = onPhone()
        reduce(&v, .speakerTapped)
        reduce(&v, .hostSaid("Read, not heard."))
        #expect(v.delivered == 1 && v.lastDelivered == "Read, not heard.")
        // A meeting voiced on the Mac: the phone never says it's heard.
        var mac = CallVoice()
        reduce(&mac, .hostSaid("On the Mac."))
        #expect(mac.delivered == 0)
    }

    // MARK: The fixture Mac (screenshots, UI tests)

    @Test func theFixtureMacTellsHearsAndCancels() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(replay: .fixtureOnly, demo: false))
        await mac.inject([
            ["type": "job", "job": ["id": "job_k3m9xq", "question": "What does a customer cost?", "state": "ready",
                                    "since": .number(1_793_640_000_000), "topic": "cost per customer", "rev": 3]],
            ["type": "job", "job": ["id": "job_t7v8w9", "question": "A cheaper supplier?", "state": "working",
                                    "since": .number(1_793_640_100_000), "rev": 1]],
        ])
        func act(_ id: String, _ action: String) async throws -> PhoneJob? {
            let r = try await mac.call(.call(PhoneMethod.meetingJob, [["id": .string(id), "action": .string(action)]]))
            #expect(r.ok)
            return r.result?["job"].flatMap(PhoneJob.init)
        }
        let told = try #require(try await act("job_k3m9xq", "tell"))
        #expect(told.state == .saying && told.rev == 4 && told.line?.contains("cost per customer") == true)
        let said = try #require(try await act("job_k3m9xq", "heard"))
        #expect(said.state == .said && said.detail != nil && said.sources.count == 1)
        #expect(try await act("job_t7v8w9", "cancel")?.state == .cancelled)
        let list = try await mac.call(.call(PhoneMethod.meetingJobs, []))
        #expect(PhoneJob.list(list.result)?.map(\.state) == [.said, .cancelled])
        let floor = try await mac.call(.call(PhoneMethod.meetingFloor, [["floor": "hearing"]]))
        #expect(floor.ok)
    }
}
