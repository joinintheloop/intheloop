import Foundation

/// What each of the You tab's writes does to Settings (ADR-067), in one place: the phone shows an
/// edit that's waiting for its Mac by applying it to the last snapshot, and the fixture Mac
/// applies it for real. The Mac's own rules (`src/phone/parity.ts`) are the truth; this mirrors
/// them closely enough to show.
extension SettingsSnapshot {
    /// Applies `brain:set`, `brain:change` or `voice:set`. Nil when it applied, else why not, in
    /// the Mac's words. About me's revision isn't checked here (the Mac checks it).
    public mutating func apply(_ call: Call) -> String? {
        let a = call.args
        switch call.method {
        case PhoneMethod.aboutMeSet:
            guard let text = a.first?.string else { return "About me needs its text." }
            aboutMe = text
            return nil
        case PhoneMethod.memoryChange:
            guard let change = a.first, let op = change["op"]?.string else { return "Nothing to change." }
            switch op {
            case "edit":
                guard let i = memories.firstIndex(where: { $0.id == change["id"]?.string }),
                      let text = change["text"]?.string else { return "That memory isn't there any more." }
                memories[i].text = text
            case "forget":
                guard let i = memories.firstIndex(where: { $0.id == change["id"]?.string }) else {
                    return "That memory isn't there any more."
                }
                memories.remove(at: i)
            case "restore":
                guard let raw = change["memory"], let m = try? raw.decode(Memory.self) else { return "Nothing to put back." }
                guard !memories.contains(where: { $0.id == m.id }) else { return nil }
                // `position` is its place among memories of its kind (the Mac's Undo puts it there).
                let same = memories.indices.filter { memories[$0].kind == m.kind }
                let at = raw["position"]?.number.map(Int.init) ?? same.count
                let index = at < same.count ? same[max(0, at)] : (same.last.map { $0 + 1 } ?? memories.count)
                memories.insert(m, at: index)
            case "leave-out":
                guard let i = loops.firstIndex(where: { $0.name == change["name"]?.string }),
                      let out = change["leftOut"]?.bool else { return "That loop isn't there any more." }
                loops[i].leftOut = out
            default:
                return "Your Mac doesn't know how to \(op) a memory."
            }
            return nil
        case PhoneMethod.voiceSet:
            guard let p = a.first else { return "Nothing to change." }
            if let v = p["claude"]?.string, !voice.voices.contains(where: { $0.id == v }) {
                return "Your Mac doesn't have that voice."
            }
            if let h = p["host"]?.string, !(voice.hosts ?? []).contains(where: { $0.id == h }) {
                return "Your Mac can't host meetings with that model."
            }
            if let v = p["listening"]?.string { voice.listening = v }
            if let v = p["speak"]?.bool { voice.speak = v }
            if let v = p["talk"]?.bool { voice.talk = v }
            if let v = p["claude"]?.string { voice.claude = v }
            if let h = p["host"]?.string { voice.host = h }
            return nil
        default:
            return "That isn't a change to Settings."
        }
    }

    /// The `memory` a `brain:change` restore sends back: the memory, with its place among its kind.
    public func restoreArgument(_ m: Memory, position: Int?) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string(m.id), "kind": .string(m.kind), "text": .string(m.text), "from": .string(m.from)]
        if let key = m.key { o["key"] = .string(key) }
        if let value = m.value { o["value"] = .string(value) }
        if let position { o["position"] = .number(Double(position)) }
        return .object(o)
    }
}
