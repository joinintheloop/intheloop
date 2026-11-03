import InLoopKit
import SwiftUI
import UIKit

/// The work viewer's pages: asked of the Mac (`work:view`, live only) a part at a time, kept in
/// `WorkViewCache` as they come, and read from it when the Mac is asleep.
@MainActor @Observable
final class WorkViewerModel {
    let project: String
    let piece: WorkPiece

    /// How many pages, once the Mac (or the cache) has said.
    private(set) var pages: Int?
    private(set) var version: String?
    private(set) var loaded: [Int: Page] = [:]
    /// Showing the last view from the cache, saved then.
    private(set) var cachedAt: Date?
    /// Nothing to show, and why.
    private(set) var problem: String?
    private(set) var firstOnly = false
    /// The piece goes on past its last picture.
    private(set) var cut = false
    private var loading: Set<Int> = []

    struct Page: Equatable {
        /// CSS points at phone width (390 wide).
        var height: Int
        var parts: Int
        var images: [Int: UIImage] = [:]
        var tops: [Int: Int] = [:]
        var failed: String?
        var complete: Bool { images.count == parts }

        static func == (a: Page, b: Page) -> Bool {
            a.height == b.height && a.parts == b.parts && a.images.keys.sorted() == b.images.keys.sorted() && a.failed == b.failed
        }
    }

    init(project: String, piece: WorkPiece) {
        self.project = project
        self.piece = piece
    }

    var isDeck: Bool { piece.kind == "slides" || piece.kind == "deck" }

    /// The first page: live if the Mac is there, else the last view kept on the phone.
    func start(_ model: AppModel) async {
        if model.online, model.macShowsWork {
            await load(1, model)
            if loaded[1]?.complete == true || pages != nil { return }
        }
        fromCache(model)
        if pages == nil {
            problem = !model.macShowsWork ? "Your Mac needs an update to show work here."
                : model.online ? (problem ?? "Your Mac couldn't picture this one.")
                : "You haven't opened this while \(model.macName) was awake. It shows here once it's back."
        }
    }

    /// One page, every part of it, in order.
    func load(_ page: Int, _ model: AppModel) async {
        if cachedAt != nil, !model.online { return }
        guard !loading.contains(page), loaded[page]?.complete != true else { return }
        loading.insert(page)
        defer { loading.remove(page) }
        loaded[page]?.failed = nil
        var part = loaded[page].map { p in (0..<p.parts).first { p.images[$0] == nil } ?? 0 } ?? 0
        while true {
            let args: [JSONValue] = [.string(project), .string(piece.path), ["page": .number(Double(page)), "part": .number(Double(part))]]
            switch await model.ask(PhoneMethod.workView, args, as: WorkView.self) {
            case let .success(v):
                if version != nil, version != v.version {
                    // The piece changed while we looked: start again from what it is now,
                    // this page from its first part.
                    loaded = [:]
                    version = v.version
                    if v.part.index != 0 { part = 0; continue }
                }
                version = v.version
                pages = v.pages
                firstOnly = v.firstOnly == true
                if v.cut == true { cut = true }
                cachedAt = nil
                model.workViewCache.save(v, project: project, at: model.now)
                var p = loaded[v.page] ?? Page(height: v.height, parts: v.parts)
                if p.parts != v.parts || p.height != v.height { p = Page(height: v.height, parts: v.parts) }
                if let data = v.part.data, let img = UIImage(data: data) {
                    p.images[v.part.index] = img
                    p.tops[v.part.index] = v.part.top
                }
                loaded[v.page] = p
                part = v.part.index + 1
                if part >= v.parts { return }
            case let .failure(.refused(m)):
                if pages == nil { problem = m } else { loaded[page, default: Page(height: 844, parts: 1)].failed = m }
                return
            case .failure(.notDelivered):
                if pages == nil { fromCache(model) }
                else {
                    loaded[page, default: Page(height: isDeck ? 844 : 1260, parts: 1)].failed =
                        "That didn't reach \(model.macName). Tap to try again."
                }
                return
            }
        }
    }

    /// The last view kept on this phone.
    private func fromCache(_ model: AppModel) {
        guard let r = model.workViewCache.record(project: project, path: piece.path) else { return }
        version = r.version
        pages = r.pages
        firstOnly = r.firstOnly == true
        cachedAt = r.savedAt
        var out: [Int: Page] = [:]
        for (n, info) in r.pageInfo where r.complete(n) {
            var p = Page(height: info.height, parts: info.parts)
            for (i, place) in info.kept {
                if let d = model.workViewCache.part(project: project, path: piece.path, page: n, index: i), let img = UIImage(data: d) {
                    p.images[i] = img
                    p.tops[i] = place.first ?? 0
                }
            }
            out[n] = p
        }
        loaded = out
    }

    /// The anchor for a tap at CSS (x, y) on a page: the Mac's element when it's there, else
    /// the page and how far down (a note made from it may wait for the Mac).
    func point(page: Int, x: Double, y: Double, _ model: AppModel) async -> Pointed {
        let rough = { () -> Pointed in
            let h = Double(self.loaded[page]?.height ?? 844)
            let total = Double((self.pages ?? 1)) * h
            let depth = self.isDeck ? (Double(page - 1) * h + y) / max(1, total) : self.depth(page: page, y: y)
            return Pointed(page: page, x: x, y: y, box: nil, text: nil,
                           anchor: WorkPoint.roughAnchor(path: self.piece.path, deck: self.isDeck, page: page, depth: depth))
        }
        guard model.online, cachedAt == nil, let version else { return rough() }
        let args: [JSONValue] = [.string(project), .string(piece.path), .string(version), .number(Double(page)), .number(x), .number(y)]
        switch await model.ask(PhoneMethod.workPoint, args, as: WorkPoint.self) {
        case let .success(p):
            return Pointed(page: page, x: x, y: y, box: CGRect(x: p.box.x, y: p.box.y, width: p.box.w, height: p.box.h),
                           text: p.text.isEmpty ? nil : p.text, anchor: p.anchor)
        case .failure: return rough()
        }
    }

    /// How far down the whole piece a spot on a page is, 0...1.
    private func depth(page: Int, y: Double) -> Double {
        let heights = (1...(pages ?? 1)).map { Double(loaded[$0]?.height ?? 1260) }
        let above = heights.prefix(page - 1).reduce(0, +)
        return (above + y) / max(1, heights.reduce(0, +))
    }

    struct Pointed: Equatable {
        var page: Int
        /// CSS points in the page.
        var x: Double
        var y: Double
        /// The element there, CSS points in the page.
        var box: CGRect?
        var text: String?
        var anchor: String
    }
}
