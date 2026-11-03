import Foundation

/// The one transport the app talks to: the Mac's Wi-Fi bridge when it answers, Connect when it
/// doesn't and this phone has it, else nothing (the app shows its cache). Which one answered is
/// `route`, for the connection line ("Connected · same Wi-Fi" / "Connected · away").
///
/// - `hello` tries the Wi-Fi first and gives it about 3.5 seconds (saved addresses and Bonjour
///   together) when Connect is there to fall back on; then Connect. Connect saying the Mac is asleep throws `.asleep`, and the relay
///   stays readable: `snapshot` and durable `call`s go there (`relayOnly`).
/// - While on Connect, `events` also looks for the Mac on the Wi-Fi now and then and ends with
///   `.betterRoute` when it's back, so the app reconnects the fast way.
public actor Session: MacTransport {
    public let lan: (any MacTransport)?
    public private(set) var cloud: CloudTransport?
    public private(set) var route: AppState.Route?
    /// Connect answered but the Mac is asleep: the relay can still be read and written.
    public private(set) var relayOnly = false
    /// Connect is on and was tried last time: whether its relay answered at all (ADR-074). Nil
    /// when it wasn't tried (the Wi-Fi answered, or there's no Connect).
    public private(set) var relayAnswered: Bool?
    private let lanTimeout: Duration
    private let lanProbeEvery: Duration

    public init(lan: (any MacTransport)?, cloud: CloudTransport?, lanTimeout: Duration = .milliseconds(3500),
                lanProbeEvery: Duration = .seconds(45)) {
        self.lan = lan; self.cloud = cloud; self.lanTimeout = lanTimeout; self.lanProbeEvery = lanProbeEvery
    }

    public func setCloud(_ c: CloudTransport?) {
        cloud = c
        if c == nil, route == .cloud { route = nil; relayOnly = false }
    }

    public func hello() async throws -> Hello {
        var lanError: Error = TransportError.unreachable("Can't reach your Mac.")
        relayAnswered = nil
        if let lan {
            do {
                let h = try await (cloud == nil ? lan.hello() : Self.within(lanTimeout) { try await lan.hello() })
                route = .lan
                relayOnly = false
                return h
            } catch {
                lanError = error
            }
        }
        if let cloud, await cloud.isApproved {
            do {
                let h = try await cloud.hello()
                route = .cloud
                relayOnly = false
                relayAnswered = true
                return h
            } catch TransportError.asleep(let since) {
                route = nil
                relayOnly = true
                relayAnswered = true
                throw TransportError.asleep(since: since)
            } catch {
                route = nil
                relayOnly = false
                // CloudTransport turns Firebase's "unavailable" into `.unreachable`; it keeps
                // whether the relay answered, and anything that bypassed it is judged here.
                relayAnswered = await cloud.relayAnswered ?? !Self.isNetworkFailure(error)
                // The Wi-Fi's answer is the more useful one when Connect is merely unreachable.
                if case TransportError.removed = error, (lanError as? TransportError).map(Self.isUnreachable) ?? true { throw error }
                throw lanError
            }
        }
        route = nil
        relayOnly = false
        throw lanError
    }

    public func call(_ envelope: PhoneEnvelope) async throws -> CallResult {
        switch route {
        case .lan?: return try await lan!.call(envelope)
        case .cloud?: return try await cloud!.call(envelope)
        case nil:
            // Asleep: a note (or leaving) can still wait in the relay; a meeting call can't wait.
            if relayOnly, let cloud, let m = envelope.call?.method, PhoneMethod.durable.contains(m) {
                return try await cloud.call(envelope)
            }
            throw TransportError.unreachable("Can't reach your Mac.")
        }
    }

    public func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope {
        if route == .lan, let lan { return try await lan.snapshot(request) }
        if let cloud, route == .cloud || relayOnly { return try await cloud.snapshot(request) }
        throw TransportError.unreachable("Can't reach your Mac.")
    }

    /// The stage's pictures come over the Wi-Fi only (the relay doesn't carry them): without the
    /// Wi-Fi this throws, as any transport without pictures does.
    public func stageImage(key: String, part: String) async throws -> Data {
        if route == .lan, let lan { return try await lan.stageImage(key: key, part: part) }
        throw TransportError.badResponse("This connection doesn't carry pictures of the stage.")
    }

    /// The Mac's voice comes over the Wi-Fi only (ADR-070): Connect's relay is too slow and too
    /// small for it, so away from home the phone speaks with its own voice.
    public func speech(_ sentence: String) async throws -> Data {
        if route == .lan, let lan { return try await lan.speech(sentence) }
        throw TransportError.badResponse("This connection doesn't carry Claude's voice.")
    }

    /// The Voice lab's Mac voices: the Wi-Fi only, as Claude's voice in a meeting (ADR-073).
    public func labSpeech(_ line: String, voice: String) async throws -> Data {
        if route == .lan, let lan { return try await lan.labSpeech(line, voice: voice) }
        throw TransportError.badResponse("Your Mac's voices play here on its Wi-Fi.")
    }

    public nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (route, lan, cloud) = await (self.route, self.lan, self.cloud)
                    switch route {
                    case .lan?:
                        for try await env in lan!.events() { continuation.yield(env) }
                    case .cloud?:
                        try await Self.relay(cloud!, lan: lan, probeEvery: self.lanProbeEvery, timeout: self.lanTimeout) {
                            continuation.yield($0)
                        }
                    case nil:
                        throw TransportError.unreachable("Can't reach your Mac.")
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Connect's events, while looking for the Mac on the Wi-Fi now and then.
    private static func relay(_ cloud: CloudTransport, lan: (any MacTransport)?, probeEvery: Duration, timeout: Duration,
                              yield: @escaping @Sendable (PhoneEnvelope) -> Void) async throws {
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask {
                for try await env in cloud.events() { yield(env) }
            }
            if let lan {
                group.addTask {
                    while true {
                        try await Task.sleep(for: probeEvery)
                        if (try? await within(timeout) { try await lan.hello() }) != nil { throw TransportError.betterRoute }
                    }
                }
            }
            try await group.next()
            group.cancelAll()
        }
    }

    /// The phone's Local Network permission, as the last look on the Wi-Fi found it.
    public func localNetworkDenied() async -> Bool {
        guard let lan = lan as? LANTransport else { return false }
        return await lan.localNetworkDenied
    }

    /// The relay never answered (no network, Firebase down), as opposed to answering "no".
    static func isNetworkFailure(_ e: Error) -> Bool {
        if case FirebaseError.unavailable = e { return true }
        if e is URLError { return true }
        return (e as NSError).domain == NSURLErrorDomain
    }

    private static func isUnreachable(_ e: TransportError) -> Bool {
        if case .unreachable = e { return true }
        return false
    }

    /// The first of: `work` finishing, or `limit` passing (then `.unreachable`). Doesn't wait for
    /// the loser (a Bonjour browse or a request to an address that never answers).
    static func within<T: Sendable>(_ limit: Duration, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
        let once = Once<T>()
        return try await withCheckedThrowingContinuation { c in
            once.set(c)
            let worker = Task { do { once.finish(.success(try await work())) } catch { once.finish(.failure(error)) } }
            Task {
                try? await Task.sleep(for: limit)
                once.finish(.failure(TransportError.unreachable("Your Mac isn't on this Wi-Fi.")))
                worker.cancel()
            }
        }
    }

    private final class Once<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var c: CheckedContinuation<T, Error>?
        private var early: Result<T, Error>?
        func set(_ c: CheckedContinuation<T, Error>) {
            lock.lock()
            if let early { lock.unlock(); c.resume(with: early); return }
            self.c = c
            lock.unlock()
        }
        func finish(_ r: Result<T, Error>) {
            lock.lock()
            guard let c else {
                if early == nil { early = r } // set() not called yet: keep the first result
                lock.unlock()
                return
            }
            self.c = nil
            lock.unlock()
            c.resume(with: r)
        }
    }
}
