import Foundation

/// Which Firebase project, and where: the real one, or the local emulators for tests.
public struct FirebaseProject: Sendable, Equatable {
    public var projectId: String
    /// A public identifier (it names the project; the security rules decide what anyone may do).
    public var apiKey: String
    /// Sent with every request: the iOS API key may be restricted to this app.
    public var bundleId: String
    /// `host:port` of the Auth and Firestore emulators, or nil for production.
    public var authEmulator: String?
    public var firestoreEmulator: String?

    public init(projectId: String, apiKey: String, bundleId: String = "com.intheloop.ios",
                authEmulator: String? = nil, firestoreEmulator: String? = nil) {
        self.projectId = projectId; self.apiKey = apiKey; self.bundleId = bundleId
        self.authEmulator = authEmulator; self.firestoreEmulator = firestoreEmulator
    }

    /// From a `GoogleService-Info.plist`.
    public init?(plist url: URL) {
        guard let data = try? Data(contentsOf: url),
              let d = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let project = d["PROJECT_ID"] as? String, let key = d["API_KEY"] as? String
        else { return nil }
        self.init(projectId: project, apiKey: key, bundleId: d["BUNDLE_ID"] as? String ?? "com.intheloop.ios")
    }

    /// The real project's id. The emulators are addressed with it too: the Mac's JS SDK keeps its
    /// configured project id when pointed at them, and both sides must share one namespace.
    public static let projectId = "in-the-loop-513121"

    /// The emulators `firebase emulators:exec` started (FIRESTORE_EMULATOR_HOST and
    /// FIREBASE_AUTH_EMULATOR_HOST).
    public static func emulators(_ env: [String: String] = ProcessInfo.processInfo.environment) -> FirebaseProject? {
        guard let fs = env["FIRESTORE_EMULATOR_HOST"], let auth = env["FIREBASE_AUTH_EMULATOR_HOST"] else { return nil }
        return .emulators(firestore: fs, auth: auth)
    }

    public static func emulators(firestore: String, auth: String) -> FirebaseProject {
        FirebaseProject(projectId: projectId, apiKey: "emulator-key", authEmulator: auth, firestoreEmulator: firestore)
    }

    var documentsName: String { "projects/\(projectId)/databases/(default)/documents" }
    var firestoreBase: String {
        firestoreEmulator.map { "http://\($0)/v1/" } ?? "https://firestore.googleapis.com/v1/"
    }
    func authURL(_ path: String) -> URL {
        let host = authEmulator.map { "http://\($0)/identitytoolkit.googleapis.com" } ?? "https://identitytoolkit.googleapis.com"
        return URL(string: "\(host)/v1/\(path)?key=\(apiKey)")!
    }
    var tokenURL: URL {
        let host = authEmulator.map { "http://\($0)/securetoken.googleapis.com" } ?? "https://securetoken.googleapis.com"
        return URL(string: "\(host)/v1/token?key=\(apiKey)")!
    }
}

/// This phone's anonymous Firebase identity: its uid and the refresh token that keeps it.
public struct FirebaseIdentity: Codable, Sendable, Equatable {
    public var uid: String
    public var refreshToken: String
}

public enum FirebaseError: Error, Sendable, Equatable, LocalizedError {
    /// The rules said no: not a member, revoked, or the document belongs to someone else.
    case permissionDenied
    case notFound
    /// The document is already there (a create that was retried).
    case alreadyExists
    /// No network, or Firebase didn't answer.
    case unavailable(String)
    /// The identity is gone (deleted, or its refresh token revoked).
    case signedOut
    case other(Int, String)

    public var errorDescription: String? {
        switch self {
        case .permissionDenied: "Connect said no."
        case .notFound: "Not there."
        case .alreadyExists: "Already there."
        case let .unavailable(m): m
        case .signedOut: "This iPhone isn't signed in to Connect."
        case let .other(code, m): "Connect answered \(code): \(m)"
        }
    }
}

/// The two Firebase services Connect uses, over their REST APIs: anonymous Auth (Identity
/// Toolkit and Secure Token) and Firestore (get, create, query). ADR-048 says why REST rather
/// than the Firebase SDK. Every request runs as this phone's own anonymous user, so the
/// security rules (`firebase/firestore.rules`) bind it exactly as they bind the Mac.
public actor FirebaseClient {
    public let project: FirebaseProject
    public private(set) var identity: FirebaseIdentity?
    private var idToken: String?
    private var expires = Date.distantPast
    private let session: URLSession
    /// Called whenever the identity changes (a new account, a rotated refresh token), to persist it.
    private let saved: @Sendable (FirebaseIdentity?) -> Void
    /// Operations, for the cost model and the tests.
    public private(set) var reads = 0
    public private(set) var writes = 0

    public init(project: FirebaseProject, identity: FirebaseIdentity?, saved: @escaping @Sendable (FirebaseIdentity?) -> Void = { _ in }) {
        self.project = project
        self.identity = identity
        self.saved = saved
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 15
        c.waitsForConnectivity = false
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: c)
    }

    public var uid: String? { identity?.uid }

    // MARK: Auth

    /// Signs in anonymously if this phone has no identity yet. Returns the uid.
    @discardableResult
    public func signIn() async throws -> String {
        if let identity { return identity.uid }
        let json = try await post(project.authURL("accounts:signUp"), json: ["returnSecureToken": true])
        guard let uid = json["localId"] as? String, let token = json["idToken"] as? String,
              let refresh = json["refreshToken"] as? String
        else { throw FirebaseError.other(0, "No identity in the sign-up answer.") }
        let id = FirebaseIdentity(uid: uid, refreshToken: refresh)
        identity = id
        idToken = token
        expires = Date().addingTimeInterval(Double(json["expiresIn"] as? String ?? "3600").map { $0 - 120 } ?? 3000)
        saved(id)
        return uid
    }

    /// A valid ID token, refreshed when it's within two minutes of expiring.
    func token() async throws -> String {
        if let idToken, Date() < expires { return idToken }
        guard let identity else { throw FirebaseError.signedOut }
        var r = URLRequest(url: project.tokenURL)
        r.httpMethod = "POST"
        r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        let refresh = identity.refreshToken.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        r.httpBody = Data("grant_type=refresh_token&refresh_token=\(refresh)".utf8)
        let (json, code) = try await send(r)
        if code == 400 || code == 401 || code == 403 {
            // TOKEN_EXPIRED, USER_DISABLED, USER_NOT_FOUND: this identity is over.
            throw FirebaseError.signedOut
        }
        guard code == 200, let token = json["id_token"] as? String else { throw Self.error(code, json) }
        if let rotated = json["refresh_token"] as? String, rotated != identity.refreshToken {
            self.identity?.refreshToken = rotated
            saved(self.identity)
        }
        idToken = token
        expires = Date().addingTimeInterval(Double(json["expires_in"] as? String ?? "3600").map { $0 - 120 } ?? 3000)
        return token
    }

    /// Deletes this anonymous account: whatever it could read, nobody can read as it again.
    public func deleteAccount() async throws {
        guard identity != nil else { return }
        let t = try await token()
        _ = try await post(project.authURL("accounts:delete"), json: ["idToken": t])
        forget()
    }

    /// Drops the identity locally (it was deleted, or the phone is unpairing).
    public func forget() {
        identity = nil
        idToken = nil
        expires = .distantPast
        saved(nil)
    }

    // MARK: Firestore

    /// One document, or nil when it isn't there. `mask` reads only those fields (a revision
    /// check shouldn't download a whole snapshot).
    public func get(_ path: String, mask: [String]? = nil) async throws -> FirestoreDocument? {
        var url = try docURL(path)
        if let mask { url.append(queryItems: mask.map { URLQueryItem(name: "mask.fieldPaths", value: $0) }) }
        let (json, code) = try await authorized(URLRequest(url: url))
        reads += 1
        if code == 404 { return nil }
        guard code == 200 else { throw Self.error(code, json) }
        return FirestoreDocument(path: path, fields: FirestoreValue.fields(json["fields"]))
    }

    /// Creates a document that must not exist yet. `serverTime` fields get the server's request
    /// time (what the rules compare with `request.time`).
    public func create(_ path: String, fields: [String: FirestoreValue], serverTime: [String] = []) async throws {
        var write: [String: Any] = [
            "update": ["name": "\(project.documentsName)/\(path)", "fields": fields.mapValues(\.json)],
            "currentDocument": ["exists": false],
        ]
        if !serverTime.isEmpty {
            write["updateTransforms"] = serverTime.map { ["fieldPath": $0, "setToServerValue": "REQUEST_TIME"] }
        }
        let url = try url("\(project.documentsName):commit")
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: ["writes": [write]])
        let (json, code) = try await authorized(r)
        writes += 1
        guard code == 200 else { throw Self.error(code, json) }
    }

    public struct Filter: Sendable {
        public var field: String
        public var op: String
        public var value: FirestoreValue
        public static func equal(_ f: String, _ v: FirestoreValue) -> Filter { Filter(field: f, op: "EQUAL", value: v) }
        public static func greater(_ f: String, _ v: FirestoreValue) -> Filter { Filter(field: f, op: "GREATER_THAN", value: v) }
    }

    /// A bounded query over one collection (`parent/collection`). The rules refuse an unbounded one.
    public func query(_ collection: String, where filter: Filter? = nil, orderBy: String? = nil, limit: Int) async throws -> [FirestoreDocument] {
        let parts = collection.split(separator: "/")
        guard let id = parts.last else { return [] }
        let parent = parts.dropLast().joined(separator: "/")
        var q: [String: Any] = ["from": [["collectionId": String(id)]], "limit": limit]
        if let filter {
            q["where"] = ["fieldFilter": ["field": ["fieldPath": filter.field], "op": filter.op, "value": filter.value.json]]
        }
        if let orderBy { q["orderBy"] = [["field": ["fieldPath": orderBy], "direction": "ASCENDING"]] }
        let url = try url("\(project.documentsName)/\(parent):runQuery")
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: ["structuredQuery": q])
        let (data, code) = try await authorizedData(r)
        reads += 1
        guard code == 200 else {
            throw Self.error(code, (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? Self.firstOfArray(data))
        }
        let rows = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] ?? []
        let prefix = project.documentsName + "/"
        return rows.compactMap { row in
            guard let d = row["document"] as? [String: Any], let name = d["name"] as? String else { return nil }
            reads += 1
            return FirestoreDocument(path: name.hasPrefix(prefix) ? String(name.dropFirst(prefix.count)) : name,
                                     fields: FirestoreValue.fields(d["fields"]))
        }
    }

    // MARK: Plumbing

    private func docURL(_ path: String) throws -> URL { try url("\(project.documentsName)/\(path)") }

    private func url(_ resource: String) throws -> URL {
        guard let u = URL(string: project.firestoreBase + resource) else { throw FirebaseError.other(0, "bad path") }
        return u
    }

    private func authorized(_ request: URLRequest) async throws -> ([String: Any], Int) {
        let (data, code) = try await authorizedData(request)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? Self.firstOfArray(data)
        return (json, code)
    }

    private func authorizedData(_ request: URLRequest) async throws -> (Data, Int) {
        var r = request
        r.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
        var (data, code) = try await raw(r)
        if code == 401 {
            // An ID token the server no longer takes: refresh once.
            idToken = nil
            r.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
            (data, code) = try await raw(r)
        }
        return (data, code)
    }

    private func post(_ url: URL, json body: [String: Any]) async throws -> [String: Any] {
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (json, code) = try await send(r)
        guard code == 200 else { throw Self.error(code, json) }
        return json
    }

    private func send(_ r: URLRequest) async throws -> ([String: Any], Int) {
        let (data, code) = try await raw(r)
        return ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:], code)
    }

    private func raw(_ request: URLRequest) async throws -> (Data, Int) {
        var r = request
        r.setValue(project.bundleId, forHTTPHeaderField: "X-Ios-Bundle-Identifier")
        do {
            let (data, res) = try await session.data(for: r)
            return (data, (res as? HTTPURLResponse)?.statusCode ?? 0)
        } catch {
            throw FirebaseError.unavailable("Can't reach Connect.")
        }
    }

    private static func firstOfArray(_ data: Data) -> [String: Any] {
        ((try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]])?.first ?? [:]
    }

    static func error(_ code: Int, _ json: [String: Any]) -> FirebaseError {
        let err = json["error"] as? [String: Any]
        let status = err?["status"] as? String ?? ""
        let message = err?["message"] as? String ?? "HTTP \(code)"
        switch (code, status) {
        case (403, _), (_, "PERMISSION_DENIED"): return .permissionDenied
        case (404, _), (_, "NOT_FOUND"): return .notFound
        case (409, _), (_, "ALREADY_EXISTS"), (_, "FAILED_PRECONDITION"): return .alreadyExists
        case (0, _), (500..., _): return .unavailable("Connect didn't answer (\(code)).")
        default: return .other(code, message)
        }
    }
}
