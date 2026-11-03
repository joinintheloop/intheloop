import Foundation

/// The fixture Mac's Outer Loop (ADR-069): brain dumps sorted into a canned set of proposals, as
/// the Mac's cheap model would sort the demo's words, and Keep, Skip and Move applied as the Mac
/// applies them (`src/core/outer/outer-loop.ts`). A new dump is `sorting` until `sortDelay` has
/// passed, then `sorted` on the next `outer:view`, so the phone's wait can be seen.
struct FixtureOuter: Sendable {
    private(set) var dumps: [PhoneOuterDump]
    private var sortAt: [String: Date] = [:]
    var sortDelay: Duration
    /// Where Move can send things: the demo's loops (and their boards).
    var loops: [PhoneOuterView.Loop] = []

    init(sortDelay: Duration) {
        self.sortDelay = sortDelay
        dumps = [Self.earlier]
    }

    /// `outer:view`, after sorting whatever's due.
    mutating func view(now: Date) -> PhoneOuterView {
        for (id, at) in sortAt where now >= at {
            guard let i = dumps.firstIndex(where: { $0.id == id }) else { continue }
            dumps[i].status = PhoneOuterDump.sorted
            dumps[i].items = Self.sorted
            dumps[i].pending = Self.sorted.count
            sortAt[id] = nil
        }
        let boards = [PhoneOuterView.Board(key: nil, title: OuterWords.accountBoard)]
            + loops.map { PhoneOuterView.Board(key: $0.name, title: $0.title) }
        return PhoneOuterView(offers: .init(interview: true, dump: false), dumps: dumps, loops: loops, boards: boards)
    }

    enum Outcome { case ok(JSONValue), refused(String) }

    mutating func apply(_ call: Call, now: Date) -> Outcome {
        let a = call.args
        switch call.method {
        case PhoneMethod.outerView:
            return encode(view(now: now))
        case PhoneMethod.outerDump:
            guard let text = a.first?.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return .refused("There's nothing to sort.")
            }
            guard text.count <= OuterWords.dumpMax else {
                return .refused("A brain dump is limited to 12,000 characters.")
            }
            let id = Self.newId()
            let flat = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces)
            dumps.insert(PhoneOuterDump(id: id, from: "phone", at: Self.anchor, status: PhoneOuterDump.sorting,
                                        excerpt: String(flat.prefix(160)), pending: 0, items: []), at: 0)
            sortAt[id] = now.addingTimeInterval(Double(sortDelay.components.seconds) + Double(sortDelay.components.attoseconds) / 1e18)
            return .ok(["id": .string(id)])
        case PhoneMethod.outerRetry:
            guard let id = a.first?.string, let i = dumps.firstIndex(where: { $0.id == id }) else {
                return .refused("That brain dump is gone.")
            }
            dumps[i].status = PhoneOuterDump.sorting
            dumps[i].error = nil
            sortAt[id] = now.addingTimeInterval(3)
            return .ok(["id": .string(id)])
        case PhoneMethod.outerDecide:
            guard let id = a.first?.string, let d = dumps.firstIndex(where: { $0.id == id }) else {
                return .refused("That brain dump is gone.")
            }
            guard let item = a.dropFirst().first?.string, let p = dumps[d].items.firstIndex(where: { $0.id == item }) else {
                return .refused("That suggestion is gone.")
            }
            guard let raw = a.dropFirst(2).first, let decision = OuterDecision(json: raw) else {
                return .refused("Your Mac couldn't read that choice.")
            }
            var q = dumps[d].items[p]
            switch decision {
            case .skip, .undoSkip:
                if q.isKept { return .refused("That one is already kept.") }
                q.state = decision == .skip ? PhoneOuterItem.skipped : PhoneOuterItem.pending
            case let .edit(text):
                if q.isKept { return .refused("That one is already kept.") }
                let t = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
                if t.isEmpty { return .refused("It needs some words. To leave it out, press Skip.") }
                if t.count > OuterWords.limit(dest: q.dest, pinKind: q.pinKind) {
                    return .refused("That\u{2019}s too long for where it goes. Edit it shorter first.")
                }
                q.text = t
                q.state = PhoneOuterItem.pending
            case let .move(to):
                if q.isKept { return .refused("That one is already kept.") }
                retarget(&q, to)
                q.state = PhoneOuterItem.pending
            case let .keep(text):
                if !q.isKept {
                    if let text { q.text = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces) }
                    if q.text.isEmpty { return .refused("It needs some words. To leave it out, press Skip.") }
                    q.state = PhoneOuterItem.kept
                    q.result = result(q)
                }
            }
            dumps[d].items[p] = q
            dumps[d].pending = dumps[d].items.filter(\.isPending).count
            return encode(dumps[d])
        default:
            return .refused("The phone can't do \(call.method).")
        }
    }

    private func encode<T: Encodable>(_ v: T) -> Outcome {
        guard let j = try? JSONValue.from(v) else { return .refused("Your Mac's answer didn't read.") }
        return .ok(j)
    }

    private func title(_ loop: String?) -> String {
        loops.first { $0.name == loop }?.title ?? loop ?? ""
    }

    /// What keeping it did, in the Mac's words.
    private func result(_ q: PhoneOuterItem) -> String {
        switch q.destination {
        case .about: "Added to About me"
        case .memory: "Claude will remember this"
        case .pin: "Pinned on \(q.board.map(title) ?? OuterWords.accountBoard)"
        case .note: "Told Claude in \(title(q.loop))"
        case .loop: "Started \(q.title ?? q.text)"
        case nil: "Kept"
        }
    }

    /// Move, as the Mac's `retarget` does it.
    private func retarget(_ p: inout PhoneOuterItem, _ to: OuterMoveTo) {
        p.memoryKind = nil
        p.board = nil
        p.loop = nil
        let isPin = if case .pin = to { true } else { false }
        if !isPin { p.pinKind = nil; p.url = nil; p.color = nil }
        switch to {
        case .about: p.dest = "about"; p.title = nil
        case let .memory(k): p.dest = "memory"; p.memoryKind = k.rawValue; p.title = nil
        case let .pin(board): p.dest = "pin"; p.board = board; p.pinKind = p.pinKind ?? "note"
        case let .note(loop): p.dest = "note"; p.loop = loop; p.title = nil
        case .loop:
            p.dest = "loop"
            p.title = p.title ?? String((p.text.split(whereSeparator: { ".:;".contains($0) }).first.map(String.init) ?? p.text).prefix(60))
        }
    }

    /// The fixtures' moment (hello.json's): what was just said is "just now".
    static let anchor = "2026-10-30T17:00:00.000Z"

    /// A dump id in the Mac's format: `dump_` and 26 of [0-9a-z].
    static func newId() -> String {
        let chars = Array("0123456789abcdefghijklmnopqrstuvwxyz")
        return "dump_" + String((0..<26).map { _ in chars.randomElement()! })
    }

    /// What the demo's brain dump says (the screenshots type it), and what it sorts into.
    static let demoText = "The bakery site needs Saturday hours, 8 to 2. I want to start learning watercolor, maybe that's a loop. I hate long emails, so keep anything you write me short. I love sage green and old botanical prints. For Mia's party: Ana is allergic to nuts. And I'm a morning person, so meetings before noon."

    static let sorted: [PhoneOuterItem] = [
        PhoneOuterItem(id: "p1", dest: "about", text: "A morning person: meetings work best before noon.",
                       why: "You said you're a morning person."),
        PhoneOuterItem(id: "p2", dest: "memory", text: "Keep anything written for me short: a few lines, not long emails.",
                       why: "You said you hate long emails.", memoryKind: "do"),
        PhoneOuterItem(id: "p3", dest: "pin", text: "Sage green", why: "You said you love sage green.",
                       pinKind: "color", color: "#9caf88", title: "Sage green"),
        PhoneOuterItem(id: "p4", dest: "pin", text: "Old botanical prints: fine line drawings of leaves and flowers.",
                       why: "You said you love old botanical prints.", pinKind: "note", title: "Botanical prints"),
        PhoneOuterItem(id: "p5", dest: "note", text: "Add Saturday hours to the site: 8 am to 2 pm.",
                       why: "You said the bakery site needs Saturday hours.", loop: "crumb"),
        PhoneOuterItem(id: "p6", dest: "note", text: "Ana is allergic to nuts: keep the menu nut-free.",
                       why: "You said Ana is allergic to nuts, for Mia's party.", loop: "party"),
        PhoneOuterItem(id: "p7", dest: "loop", text: "Learn watercolor from scratch, a little practice each week.",
                       why: "You said you want to start learning watercolor.", title: "Learn watercolor"),
    ]

    /// One from the Mac earlier, partly gone through: it waits in You › Outer Loop.
    static let earlier = PhoneOuterDump(
        id: "dump_01jbq8m2k7x9w3t5r6y4p0n1a2", from: "mac", at: "2026-10-30T09:40:00.000Z", status: PhoneOuterDump.sorted,
        excerpt: "Never book anything on Sundays. The bakery runs with Ana on Alberta Street, and the hero photo should show a darker crust…",
        pending: 2,
        items: [
            PhoneOuterItem(id: "p1", dest: "memory", text: "Don't book meetings on Sundays.", why: "You said never on Sundays.",
                           state: PhoneOuterItem.kept, memoryKind: "dont", result: "Claude will remember this"),
            PhoneOuterItem(id: "p2", dest: "about", text: "Runs a sourdough bakery with Ana on Alberta Street.",
                           why: "You said the bakery runs with Ana."),
            PhoneOuterItem(id: "p3", dest: "note", text: "Try a darker crust photo for the hero.",
                           why: "You said the hero photo should show a darker crust.", loop: "crumb"),
        ])
}

extension FixtureTransport {
    /// The demo's brain dump, for screenshots that type it.
    public static let outerDemoText = FixtureOuter.demoText
}
