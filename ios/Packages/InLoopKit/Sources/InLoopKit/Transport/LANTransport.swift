import Foundation
#if canImport(Network)
import Network
#endif

/// The Mac's phone bridge on this Wi-Fi (src/phone/bridge.ts, v2):
///
///     GET  /v2/hello                    a hello envelope
///     POST /v2/call                     a call envelope in, a result envelope out
///     GET  /v2/events                   Server-Sent Events, one envelope per `data:` line
///     GET  /v2/snapshot/home            a snapshot envelope
///     GET  /v2/snapshot/loop/<project>  a snapshot envelope
///     GET  /v2/stage?key=<k>&part=<p>    a picture of the stage (JPEG), from a `stage-image` event
///     GET  /v2/speech?text=<sentence>    one sentence in the Mac's voice (WAV), ADR-070
///
/// Every request carries the pairing secret as a bearer token, and the phone's own name
/// (percent-encoded, headers are Latin-1) as `X-InLoop-Device`, so the Mac's list says "Jack's
/// iPhone". The Mac is found by Bonjour (`_inloop._tcp`) first, then at the addresses the
/// pairing link gave.
public actor LANTransport: MacTransport {
    public let pairing: Pairing
    private let secret: String
    private let useBonjour: Bool
    private var base: URL?
    private let session: URLSession
    private let device: String?
    /// The last look on this network found iOS saying no (Local Network off for the app, ADR-074).
    public private(set) var localNetworkDenied = false

    public init(pairing: Pairing, secret: String, bonjour: Bool = true, deviceName: String? = nil) {
        self.pairing = pairing
        self.secret = secret
        self.useBonjour = bonjour
        self.device = deviceName.flatMap(Self.headerValue)
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 8
        c.waitsForConnectivity = false
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: c)
    }

    public func hello() async throws -> Hello {
        // Bonjour looks while the saved addresses are tried, each briefly: a Mac that moved is
        // found by Bonjour, one that's where it was answers at once, and neither waits on the
        // other (Codex review: Session gives the Wi-Fi only a few seconds before Connect).
        let browse = useBonjour ? Task { await Bonjour.resolve(timeout: 2.5) } : nil
        var direct = pairing.hosts.map { $0.contains(":") && !$0.hasPrefix("[") ? "[\($0)]:\(pairing.port)" : "\($0):\(pairing.port)" }
        #if targetEnvironment(simulator)
        direct.append("localhost:\(pairing.port)") // the simulator shares the Mac's network
        #endif
        var unpaired = false
        for hostPort in direct {
            switch await attempt(hostPort) {
            case let .hello(h): browse?.cancel(); localNetworkDenied = false; return h
            case .unpaired: unpaired = true
            case .none: break
            }
        }
        let looked = await browse?.value
        if let looked { localNetworkDenied = looked.denied }
        if let found = looked?.found, !direct.contains(found) {
            switch await attempt(found) {
            case let .hello(h): return h
            case .unpaired: unpaired = true
            case .none: break
            }
        }
        if unpaired { throw TransportError.unpaired }
        base = nil
        throw TransportError.unreachable("Can't reach \(pairing.mac).")
    }

    private enum Attempt { case hello(Hello), unpaired, none }

    private func attempt(_ hostPort: String) async -> Attempt {
        guard let url = URL(string: "http://\(hostPort)") else { return .none }
        do {
            let h = try await hello(at: url)
            base = url
            return .hello(h)
        } catch TransportError.unpaired {
            return .unpaired
        } catch {
            return .none
        }
    }

    private func hello(at url: URL) async throws -> Hello {
        var probe = request(url.appending(path: "v2/hello"))
        probe.timeoutInterval = 1.5
        let (data, code) = try await send(probe)
        if code == 401 { throw TransportError.unpaired }
        if code == 200, let hello = Wire.envelope(data)?.hello { return hello }
        // A Mac from before protocol 2 answers only /v1/hello; it can't serve this app, but saying
        // so beats "can't reach it".
        if code == 404 {
            let (old, oldCode) = try await send(request(url.appending(path: "v1/hello")))
            if oldCode == 200, (try? JSONSerialization.jsonObject(with: old)) is [String: Any] {
                throw TransportError.badResponse("Your Mac needs the newest In the Loop to talk to this app.")
            }
        }
        throw TransportError.unreachable("No In the Loop at \(url.host() ?? "that address").")
    }

    public func call(_ envelope: PhoneEnvelope) async throws -> CallResult {
        let base = try await connectedBase()
        let body = try Wire.encoder().encode(envelope)
        var r = request(base.appending(path: "v2/call"), method: "POST", body: body)
        // A starting point's review or a Google copy takes a while on the Mac (ADR-067).
        if let m = envelope.call?.method, PhoneMethod.slow.contains(m) { r.timeoutInterval = PhoneMethod.slowWait }
        let (data, code) = try await send(r)
        if code == 401 { throw TransportError.unpaired }
        if let result = Wire.envelope(data)?.result { return result }
        // Refused before it reached the hub (too big, not allowed): still an answer, so not "unknown".
        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let err = json["error"] as? [String: Any], let message = err["message"] as? String {
            return CallResult(for: envelope.id, ok: false, error: message)
        }
        throw TransportError.badResponse("The Mac answered \(code).")
    }

    public func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope {
        let base = try await connectedBase()
        let url = base.appending(path: "v2/snapshot/\(request.bridgePath)")
        let (data, code) = try await send(self.request(url))
        if code == 401 { throw TransportError.unpaired }
        guard code == 200, let env = Wire.envelope(data), env.snapshot != nil else {
            throw TransportError.badResponse("The Mac's \(request.key) didn't come through (\(code)).")
        }
        return env
    }

    public func stageImage(key: String, part: String) async throws -> Data {
        let base = try await connectedBase()
        var c = URLComponents(url: base.appending(path: "v2/stage"), resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "key", value: key), URLQueryItem(name: "part", value: part)]
        guard let url = c?.url else { throw TransportError.badResponse("Not a stage picture.") }
        let (data, code) = try await send(request(url))
        if code == 401 { throw TransportError.unpaired }
        // JPEG starts FF D8; anything else (a 404's JSON) isn't a picture.
        guard code == 200, data.count > 2, data[data.startIndex] == 0xFF, data[data.startIndex + 1] == 0xD8 else {
            throw TransportError.badResponse("The stage picture didn't come through (\(code)).")
        }
        return data
    }

    public func speech(_ sentence: String) async throws -> Data {
        let base = try await connectedBase()
        var c = URLComponents(url: base.appending(path: "v2/speech"), resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "text", value: sentence)]
        guard let url = c?.url else { throw TransportError.badResponse("Not a sentence.") }
        // Never a reason to drop the Wi-Fi: a sentence the Mac can't make is a 404, not a lost Mac.
        let (data, res) = try await session.data(for: request(url))
        let code = (res as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw TransportError.unpaired }
        guard code == 200, SpeechAudio.isWAV(data) else {
            throw TransportError.badResponse("Claude's voice didn't come through (\(code)).")
        }
        return data
    }

    public func labSpeech(_ line: String, voice: String) async throws -> Data {
        let base = try await connectedBase()
        var c = URLComponents(url: base.appending(path: "v2/speech"), resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "text", value: line), URLQueryItem(name: "voice", value: voice)]
        guard let url = c?.url else { throw TransportError.badResponse("Not a sentence.") }
        var r = request(url)
        // A Mac that hasn't spoken since it started loads its voice first (up to ~25 s).
        r.timeoutInterval = 40
        let (data, res) = try await session.data(for: r)
        let code = (res as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw TransportError.unpaired }
        guard code == 200, SpeechAudio.isWAV(data) else {
            // The Mac's own words when it gave some (a meeting is running; no such voice).
            let said = (try? JSONDecoder().decode(SpeechRefusal.self, from: data))?.error.message
            throw TransportError.badResponse(said ?? "That voice didn't come through (\(code)).")
        }
        return data
    }

    private struct SpeechRefusal: Decodable {
        struct Message: Decodable { let message: String }
        let error: Message
    }

    public nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let base = try await self.connectedBase()
                    var r = await self.request(base.appending(path: "v2/events"))
                    r.timeoutInterval = 3600
                    r.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    let (bytes, response) = try await URLSession.shared.bytes(for: r)
                    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                    if code == 401 { throw TransportError.unpaired }
                    guard code == 200 else { throw TransportError.unreachable("The Mac's events stopped (\(code)).") }
                    for try await line in bytes.lines {
                        guard let payload = SSE.data(line), let env = Wire.envelope(Data(payload.utf8)) else { continue }
                        continuation.yield(env)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// The device name for `X-InLoop-Device`: trimmed, at most 40 characters, percent-encoded.
    public static func headerValue(_ name: String) -> String? {
        let t = String(name.trimmingCharacters(in: .whitespacesAndNewlines).filter { !$0.isASCII || !$0.isNewline }.prefix(40))
        guard !t.isEmpty else { return nil }
        var allowed = CharacterSet.alphanumerics.intersection(CharacterSet(charactersIn: Unicode.Scalar(0)..<Unicode.Scalar(128)))
        allowed.insert(charactersIn: "-._~")
        return t.addingPercentEncoding(withAllowedCharacters: allowed)
    }

    private func connectedBase() async throws -> URL {
        if let base { return base }
        _ = try await hello()
        guard let base else { throw TransportError.unreachable("Can't reach \(pairing.mac).") }
        return base
    }

    private func request(_ url: URL, method: String = "GET", body: Data? = nil) -> URLRequest {
        var r = URLRequest(url: url)
        r.httpMethod = method
        r.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization")
        if let device { r.setValue(device, forHTTPHeaderField: "X-InLoop-Device") }
        if let body {
            r.httpBody = body
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return r
    }

    private func send(_ r: URLRequest) async throws -> (Data, Int) {
        do {
            let (data, res) = try await session.data(for: r)
            return (data, (res as? HTTPURLResponse)?.statusCode ?? 0)
        } catch {
            base = nil
            throw TransportError.unreachable("Can't reach \(pairing.mac).")
        }
    }
}

/// Server-Sent Events, the one part this app reads: a `data:` line.
public enum SSE {
    public static func data(_ line: String) -> String? {
        if line.hasPrefix("data: ") { return String(line.dropFirst(6)) }
        if line.hasPrefix("data:") { return String(line.dropFirst(5)) }
        return nil
    }
}

#if canImport(Network)
/// Finds `_inloop._tcp` on this network and returns "host:port". `denied` is iOS refusing to let
/// the app look at all (Local Network off for it, ADR-074): the browser waits with
/// kDNSServiceErr_PolicyDenied, so there's no point waiting out the timeout.
enum Bonjour {
    struct Result: Sendable { var found: String?; var denied = false }

    /// kDNSServiceErr_PolicyDenied, from dns_sd.h.
    static let policyDenied: Int32 = -65570

    static func resolve(timeout: TimeInterval) async -> Result {
        await withCheckedContinuation { (done: CheckedContinuation<Result, Never>) in
            let box = Once(done)
            let browser = NWBrowser(for: .bonjour(type: "_inloop._tcp", domain: nil), using: .tcp)
            browser.stateUpdateHandler = { state in
                switch state {
                case let .waiting(.dns(code)), let .failed(.dns(code)):
                    if code == policyDenied {
                        box.finish(Result(found: nil, denied: true))
                        browser.cancel()
                    }
                default: break
                }
            }
            browser.browseResultsChangedHandler = { results, _ in
                guard let first = results.first else { return }
                let conn = NWConnection(to: first.endpoint, using: .tcp)
                conn.stateUpdateHandler = { state in
                    if case .ready = state, case let .hostPort(host, port)? = conn.currentPath?.remoteEndpoint {
                        var h = "\(host)"
                        if let pct = h.firstIndex(of: "%") { h = String(h[..<pct]) }
                        if h.contains(":") { h = "[\(h)]" }
                        box.finish(Result(found: "\(h):\(port.rawValue)"))
                        conn.cancel()
                        browser.cancel()
                    }
                }
                conn.start(queue: .global())
            }
            browser.start(queue: .global())
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                browser.cancel()
                box.finish(Result(found: nil))
            }
        }
    }

    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var c: CheckedContinuation<Result, Never>?
        init(_ c: CheckedContinuation<Result, Never>) { self.c = c }
        func finish(_ v: Result) {
            lock.lock()
            let c = self.c
            self.c = nil
            lock.unlock()
            c?.resume(returning: v)
        }
    }
}
#endif
