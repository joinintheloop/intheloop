import Foundation
import InLoopKit
import Observation

/// The role cards' words (role-info.ts's `ROLE_INFO`, ADR-055's Oct 31 addendum). The Mac sends
/// each role's id, label and line; the card's four lines and its rhythm aren't in the protocol
/// yet, so they're kept here in the Mac's words. A role a newer Mac adds still shows, from its line.
enum RoleCards {
    struct Card {
        let name: String
        let chip: String
        let claude: String
        let you: String
        let checks: String
        let goodFor: String
        /// How often it checks in, 1 (rarely) to 5 (before every step).
        let rhythm: Int
    }

    /// The order the Mac's kickoff shows them in (the suggestion goes first).
    static let order = ["ceo", "collaborator", "board", "manager", "employee", "intern"]

    static let all: [String: Card] = [
        "ceo": Card(name: "You\u{2019}re the board", chip: "Reporting to you", claude: "Takes big chunks, decides the small things.",
                    you: "Set direction, read the report.", checks: "When a big piece is done",
                    goodFor: "a project you want off your plate", rhythm: 1),
        "board": Card(name: "Advisory panel", chip: "Your advisory panel", claude: "Asks the hard questions.", you: "Run it, present it, decide.",
                      checks: "When you present", goodFor: "a pitch you want torn apart", rhythm: 1),
        "manager": Card(name: "Manager", chip: "Managing you", claude: "Sets goals, keeps you on track.", you: "Do the work, step by step.",
                        checks: "After every small step", goodFor: "a goal you keep putting off", rhythm: 4),
        "collaborator": Card(name: "Coworker", chip: "Working alongside you", claude: "Makes things beside you.",
                             you: "Shape it together, often.", checks: "As each piece takes shape",
                             goodFor: "a logo you want to shape together", rhythm: 3),
        "employee": Card(name: "Employee", chip: "Working for you", claude: "Does the work, shows the proof.",
                         you: "Make the big calls.", checks: "After a good chunk of work", goodFor: "a website you want built for you", rhythm: 2),
        "intern": Card(name: "Intern", chip: "Your intern", claude: "Takes small, clear steps.", you: "Say yes, or change it.",
                       checks: "Before every step", goodFor: "trying something new, carefully", rhythm: 5),
    ]

    static func name(_ id: String, fallback: String? = nil) -> String {
        all[id]?.name ?? fallback ?? id.capitalized
    }

    /// The chip on a loop: "Working for you". `modeChip` from the Mac wins when it sends one.
    static func chip(_ loop: LoopSummary) -> String? {
        if let c = loop.modeChip, !c.isEmpty { return c }
        return loop.role.flatMap { all[$0]?.chip }
    }

    /// The roles, the suggestion first, then the kickoff's order; any the phone doesn't know last.
    static func ordered(_ roles: [PhoneChoice], suggested: String?) -> [PhoneChoice] {
        roles.sorted { a, b in
            if a.id == suggested { return b.id != suggested }
            if b.id == suggested { return false }
            return (order.firstIndex(of: a.id) ?? 99) < (order.firstIndex(of: b.id) ?? 99)
        }
    }

    /// What you decide, as dots: taste 1, approve 2, everything 3.
    static func say(_ involve: String) -> Int {
        switch involve {
        case "everything": 3
        case "approve": 2
        default: 1
        }
    }
}

/// A new loop's name, as the Mac makes it (start.ts): a short title from what the person wrote,
/// and a folder name nobody else has. Kept the same so the phone never sends a name the Mac's
/// `projects:create` refuses (`^[a-z0-9][a-z0-9-]{0,62}$`).
enum LoopNaming {
    nonisolated(unsafe) private static let lead = try! Regex(#"^(?:(?:i|we)(?:'d| would)? (?:want|like|need|have|hope|plan)(?: to)?|i'm (?:trying|hoping|planning) to|(?:can you |could you |please )?help (?:me|us)(?: to)?|let's|lets|let us|my goal is to|i'm|im|we're)\s+"#).ignoresCase()
    nonisolated(unsafe) private static let verb = try! Regex(#"^(?:build|make|create|plan|start|launch|design|organi[sz]e|set up|put together)\s+"#).ignoresCase()
    nonisolated(unsafe) private static let article = try! Regex(#"^(?:a|an|the|some)\s+"#).ignoresCase()
    private static let trailing: Set<String> = ["a", "an", "and", "at", "by", "for", "from", "in", "my", "of", "on", "or", "our", "the", "to", "with"]

    /// "A website for my bakery, Crumb & Co" → "Website for my bakery".
    static func suggest(_ description: String) -> String {
        let first = description.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(omittingEmptySubsequences: false, whereSeparator: { ".,;:!?\n()–—".contains($0) }).first.map(String.init) ?? ""
        var t = first.replacing(" - ", with: "\u{1}").split(separator: "\u{1}").first.map(String.init) ?? ""
        t = t.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        for re in [lead, verb, article] { t = t.replacing(re, with: "", maxReplacements: 1) }
        var words = Array(t.split(separator: " ").prefix(4).map(String.init))
        while words.count > 1, let last = words.last, trailing.contains(last.lowercased()) { words.removeLast() }
        let name = String(words.joined(separator: " ").prefix(40)).trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? "" : name.prefix(1).uppercased() + name.dropFirst()
    }

    /// Lowercase words joined by dashes; accents fold to their letter.
    static func slug(_ t: String) -> String {
        var s = t.trimmingCharacters(in: .whitespacesAndNewlines)
            .folding(options: [.diacriticInsensitive, .widthInsensitive], locale: Locale(identifier: "en"))
            .lowercased()
            .replacingOccurrences(of: "ß", with: "ss").replacingOccurrences(of: "æ", with: "ae").replacingOccurrences(of: "ø", with: "o")
            .replacingOccurrences(of: "'", with: "").replacingOccurrences(of: "’", with: "")
        s = String(s.map { ("a"..."z").contains($0) || ("0"..."9").contains($0) ? $0 : "-" })
        while s.contains("--") { s = s.replacingOccurrences(of: "--", with: "-") }
        s = s.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        s = String(s.prefix(63))
        while s.hasSuffix("-") { s.removeLast() }
        return s
    }

    /// `name` as a folder name no other loop has: "bakery-site", then "bakery-site-2".
    static func unique(_ name: String, taken: [String]) -> String {
        guard !name.trimmingCharacters(in: .whitespaces).isEmpty else { return "" }
        let base = slug(name).isEmpty ? "project" : slug(name)
        let used = Set(taken + ["brain", "moodboard"])
        if !used.contains(base) { return base }
        var n = 2
        while true {
            var stem = String(base.prefix(60))
            while stem.hasSuffix("-") { stem.removeLast() }
            let candidate = "\(stem)-\(n)"
            if !used.contains(candidate) { return candidate }
            n += 1
        }
    }

    /// A GitHub link pasted where the description goes (ADR-065): it can be a starting point.
    static func looksLikeRepo(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.contains(" "), let url = URL(string: t.hasPrefix("http") ? t : "https://\(t)") else { return false }
        return url.host()?.lowercased() == "github.com" && url.pathComponents.filter { $0 != "/" }.count >= 2
    }

    /// The link as the Mac takes it: https://github.com/owner/repo…
    static func repoLink(_ text: String) -> String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let full = t.hasPrefix("http://") ? "https://" + t.dropFirst(7) : (t.hasPrefix("https://") ? t : "https://\(t)")
        return String(full.prefix(300))
    }
}

/// One new loop being set up on the phone: what it's about, what it starts from, and how Claude
/// works with you. Every call it makes is live (`PhoneMethod.liveOnly`): never queued, so a loop
/// never appears on the Mac hours after the phone gave up on it.
@MainActor @Observable
final class NewLoopFlow {
    enum Page: Int, Comparable, CaseIterable {
        case start, role, step, involve
        static func < (a: Page, b: Page) -> Bool { a.rawValue < b.rawValue }
    }

    var page: Page = .start
    var description = ""
    /// The template picked; nil is From scratch.
    var starter: String?
    /// A starting point's review, once the Mac has checked it.
    var review: PhoneStartingReview?
    var reviewing = false
    var reviewError: String?
    var link = ""
    /// nil: decide in the first meeting.
    var role: String?
    var roleSkipped = false
    var step: String?
    var involve: String?
    var nameEdited: String?
    var parent = ""
    var creating = false
    var error: String?
    /// Waiting for a sleeping Mac to come back, to make the loop then.
    var waiting = false
    /// The loop being made: its name and the command's id, kept across a retry so a reply that
    /// went missing never makes a second loop (the Mac answers a repeated id with the first answer).
    private var attempt: (name: String, id: String, what: String)?

    init() {}

    func suggestedRole(_ catalog: CatalogSnapshot?) -> String? {
        if let r = review?.role?.id { return r }
        return catalog?.starters.first { $0.id == starter }?.role?.id
    }

    func picked(_ catalog: CatalogSnapshot?) -> PhoneStarter? {
        catalog?.starters.first { $0.id == starter && !$0.isFromScratch }
    }

    /// The title the loop gets: the person's own, else from what they wrote, else the template's.
    func title(_ catalog: CatalogSnapshot?) -> String {
        if let n = nameEdited?.trimmingCharacters(in: .whitespaces), !n.isEmpty { return String(n.prefix(80)) }
        if let r = review { return String(r.name.prefix(80)) }
        let s = LoopNaming.suggest(description)
        return String((s.isEmpty ? picked(catalog)?.label ?? "" : s).prefix(80))
    }

    /// There's enough to make a loop: something written, a template, or a reviewed starting point.
    func canStart(_ catalog: CatalogSnapshot?) -> Bool {
        if review != nil { return review?.refused == nil }
        return !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || picked(catalog) != nil
    }

    /// Picks a role, and with it the step size and involvement it brings (as the Mac's editor does).
    func pick(role id: String, in choices: CatalogSnapshot.Choices?) {
        role = id
        roleSkipped = false
        let r = choices?.roles.first { $0.id == id }
        step = r?.step ?? step
        involve = r?.involve ?? involve
    }

    func skipRole() {
        role = nil; step = nil; involve = nil
        roleSkipped = true
    }

    // MARK: Calls

    /// The Mac checks a featured starting point, or a pasted GitHub link (slow: it fetches and reads).
    func startReview(_ from: JSONValue, model: AppModel) async {
        reviewing = true
        reviewError = nil
        defer { reviewing = false }
        switch await model.ask(PhoneMethod.startingReview, [from], as: PhoneStartingReview.self) {
        case let .success(r):
            review = r
            // Its role is the suggestion on the role page, which brings its step and say with it.
            role = nil
        case let .failure(.refused(m)): reviewError = m
        case .failure(.notDelivered): reviewError = "That didn’t reach your Mac. It checks a starting point there, so it needs to be awake."
        }
    }

    /// Lets go of the review on the Mac (its copy is thrown away).
    func cancelReview(model: AppModel) async {
        guard let r = review else { return }
        review = nil
        role = nil
        _ = await model.ask(PhoneMethod.startingCancel, [.string(r.id)])
    }

    /// Makes the loop (`projects:create`, or `starting:start` for a starting point), then sets
    /// how Claude works with you (`charter:set`). The loop, or what went wrong in the Mac's words.
    func create(model: AppModel) async -> LoopSummary? {
        let catalog = model.state.catalog?.value
        let taken = model.state.home?.value.loops.map(\.name) ?? []
        let title = title(catalog)
        // What's being made; a change to it (another name, template or starting point) is a new loop.
        let what = [title, starter ?? "", review?.id ?? "", parent].joined(separator: "|")
        if attempt?.what != what {
            attempt = (LoopNaming.unique(title, taken: taken), PhoneEnvelope.newId(), what)
        }
        guard let attempt, !attempt.name.isEmpty else { error = "Give it a name first."; return nil }
        let name = attempt.name
        creating = true
        error = nil
        defer { creating = false }
        let made: Result<LoopSummary, AppModel.ParityError>
        if let r = review {
            made = await model.ask(PhoneMethod.startingStart, [.string(r.id), ["name": .string(name), "title": .string(title)]],
                                   id: attempt.id, as: LoopSummary.self)
        } else {
            var opts: [String: JSONValue] = ["title": .string(title)]
            if let s = picked(catalog) { opts["loop"] = .string(s.id) }
            let d = description.trimmingCharacters(in: .whitespacesAndNewlines)
            if !d.isEmpty { opts["description"] = .string(String(d.prefix(4000))) }
            if !parent.isEmpty { opts["parent"] = .string(parent) }
            made = await model.ask(PhoneMethod.createLoop, [.string(name), .object(opts)], id: attempt.id, as: LoopSummary.self)
        }
        switch made {
        case let .failure(.refused(m)):
            error = m
            return nil
        case .failure(.notDelivered):
            // It may have been made and only the answer lost: look before saying anything.
            await model.refresh(.home)
            if let loop = model.state.home?.value.loops.first(where: { $0.name == name }) {
                return await finish(loop, model: model)
            }
            error = "Your Mac didn’t answer, so it may not have made the loop. Try again: if it did, you won’t get two."
            return nil
        case let .success(loop):
            return await finish(loop, model: model)
        }
    }

    /// The loop is made: set how Claude works with you, and read it back.
    private func finish(_ loop: LoopSummary, model: AppModel) async -> LoopSummary {
        attempt = nil
        review = nil
        if let role, !roleSkipped {
            var patch: [String: JSONValue] = ["role": .string(role)]
            if let step { patch["step"] = .string(step) }
            if let involve { patch["involve"] = .string(involve) }
            // No `parts`: a starting point's drafted charter stays marked "check it".
            if case let .failure(e) = await model.ask(PhoneMethod.charterSet, [.string(loop.name), .object(patch)]) {
                let why = switch e { case let .refused(m): m; case let .notDelivered(m): m }
                CharterNotes.shared.note[loop.name] = "Your loop is made, but how Claude works didn’t save: \(why) Set it in the charter."
            }
        }
        await model.loopMade(loop)
        return loop
    }
}

/// Words a screen leaves for the next one: the new loop's page says what didn't save.
@MainActor @Observable
final class CharterNotes {
    static let shared = CharterNotes()
    var note: [String: String] = [:]
}
