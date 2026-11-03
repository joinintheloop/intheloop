import Foundation
import InLoopKit
import SwiftUI

/// The loop page's words and lookups (phase C, ADR-067), kept out of AppModel.
extension AppModel {
    /// The last view of each piece of work opened, for when the Mac sleeps. Fixture runs keep
    /// theirs in Caches, apart from a real pairing's.
    var workViewCache: WorkViewCache {
        if launch.fixtures {
            let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "fixture-work-views")
            return WorkViewCache(store: FileStore(directory: dir))
        }
        return WorkViewCache()
    }

    /// This Mac can picture the work outside a meeting (`work-view` in Today's capabilities).
    /// Unknown (no Today yet) counts as yes: the Mac's answer says otherwise.
    var macShowsWork: Bool {
        guard let caps = state.home?.value.mac.capabilities else { return true }
        return caps.contains("work-view")
    }

    /// A meeting on this loop is running now.
    func liveMeeting(on name: String) -> Bool {
        if let m = state.meeting, !m.ended, m.project == name { return true }
        return state.home?.value.live?.project == name
    }
}

/// How Claude works with you, in the Mac's words (src/core/project/role-info.ts).
enum RoleWords {
    static func chip(_ role: String?) -> String? {
        switch role {
        case "ceo": "Reporting to you"
        case "board": "Your advisory panel"
        case "manager": "Managing you"
        case "collaborator": "Working alongside you"
        case "employee": "Working for you"
        case "intern": "Your intern"
        default: nil
        }
    }

    static func name(_ role: String) -> String {
        switch role {
        case "ceo": "You\u{2019}re the board"
        case "board": "Advisory panel"
        case "manager": "Manager"
        case "collaborator": "Coworker"
        case "employee": "Employee"
        case "intern": "Intern"
        default: role.capitalized
        }
    }

    static func line(_ role: String) -> String {
        switch role {
        case "ceo": "Claude takes big chunks, decides the small things and reports back with receipts."
        case "board": "You present and decide; an advisory panel asks the hard questions."
        case "manager": "Claude sets goals, checks in and holds you to them."
        case "collaborator": "Side by side: you shape it together, often."
        case "employee": "Claude does the work and reports back with proof."
        case "intern": "Small, clear steps; Claude checks before each one."
        default: ""
        }
    }

    static func step(_ step: String) -> String {
        switch step {
        case "small": "A small step"
        case "day": "A day’s work"
        case "v1": "A finished first version"
        default: step.capitalized
        }
    }

    static func involve(_ involve: String) -> String {
        switch involve {
        case "taste": "Taste and the big calls"
        case "approve": "Approve each piece"
        case "everything": "Everything"
        default: involve.capitalized
        }
    }
}

/// A piece of work's kind, as the shelf and the viewer say it.
enum WorkKindWords {
    static func symbol(_ kind: String) -> String {
        switch kind {
        case "page": "macwindow"
        case "slides", "deck": "rectangle.stack"
        case "sheet": "tablecells"
        case "doc": "doc.text"
        case "image": "photo"
        case "pdf": "doc.richtext"
        default: "shippingbox"
        }
    }

    static func name(_ kind: String) -> String {
        switch kind {
        case "page": "Page"
        case "slides", "deck": "Deck"
        case "sheet": "Sheet"
        case "doc": "Document"
        case "image": "Picture"
        case "pdf": "PDF"
        default: kind.capitalized
        }
    }

    /// The colour field a piece without a picture sits on.
    static func field(_ kind: String) -> (Color, Color) {
        switch kind {
        case "slides", "deck": (Color(light: .rgb(0xf6e7c4), dark: .rgb(0x3a3020)), Theme.amberInk)
        case "sheet": (Color(light: .rgb(0xdbe6ee), dark: .rgb(0x1f2c36)), Color(light: .rgb(0x2f5a78), dark: .rgb(0x9cc2de)))
        case "doc": (Color(light: .rgb(0xebe6dc), dark: .rgb(0x2a2722)), Theme.ink2)
        default: (Theme.pineSoft, Theme.pine)
        }
    }

    /// "6 slides", "10 rows", "Page", with how long ago.
    static func caption(_ p: WorkPiece, now: Date) -> String {
        let kind: String = switch p.kind {
        case "slides", "deck": p.count.map { Words.plural($0, "slide") } ?? "Deck"
        case "sheet": p.count.map { Words.plural($0, "row") } ?? "Sheet"
        default: name(p.kind)
        }
        let updated = ISODate.parse(p.updatedAt).map { " · " + Words.ago($0, now: now) } ?? ""
        return kind + updated
    }
}

/// Screenshot knobs for the loop page (fixture runs only), like Launch's: env or `-NAME value`.
///     INLOOP_SEGMENT=work|plan|minutes|charter   open on that segment
///     INLOOP_WORK=<path>                         open that piece in the viewer
///     INLOOP_WORK_PAGE=<n>                       on that page (a deck's slide)
///     INLOOP_WORK_POINT=<x>,<y>                  pointing there (CSS points), with a note
enum LoopShot {
    static func value(_ name: String) -> String? {
        guard Launch.current.fixtures else { return nil }
        return ProcessInfo.processInfo.environment[name] ?? UserDefaults.standard.string(forKey: name)
    }
}
