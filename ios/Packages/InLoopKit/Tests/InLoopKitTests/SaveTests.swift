import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import InLoopKit

/// A Mac reached through Connect or the Wi-Fi: over Connect, anything too big to seal into one
/// command is refused before it's sent, exactly as `CloudTransport` does.
actor RouteMac: MacTransport {
    var wifi: Bool
    var got: [PhoneEnvelope] = []
    var answer: JSONValue? = nil
    init(wifi: Bool) { self.wifi = wifi }
    func setWifi(_ v: Bool) { wifi = v }
    func setAnswer(_ v: JSONValue?) { answer = v }

    func hello() async throws -> Hello { Hello(mac: "Fake") }
    func call(_ envelope: PhoneEnvelope) async throws -> CallResult {
        let bytes = try Wire.encoder().encode(envelope).count
        if !wifi, !CloudTransport.fitsCommand(bytes) { throw TransportError.tooLarge }
        got.append(envelope)
        return CallResult(for: envelope.id, ok: true, result: answer)
    }
    nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> { AsyncThrowingStream { $0.finish() } }
    func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope { throw TransportError.unreachable("no") }
}

/// A picture of noise (which JPEG can't squeeze much), `w`×`h`, as PNG.
func noisePNG(_ w: Int, _ h: Int) -> Data {
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    let buf = ctx.data!.bindMemory(to: UInt32.self, capacity: w * h)
    var x: UInt32 = 2463534242
    for i in 0..<(w * h) { x ^= x << 13; x ^= x >> 17; x ^= x << 5; buf[i] = x }
    let image = ctx.makeImage()!
    let out = NSMutableData()
    let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, image, nil)
    CGImageDestinationFinalize(dest)
    return out as Data
}

func tempDir(_ name: String = #function) -> URL {
    FileManager.default.temporaryDirectory.appending(path: "inloopkit-save-\(name.filter(\.isLetter))-\(UUID().uuidString)")
}

@Suite("Saving to a moodboard")
struct SaveTests {
    // MARK: The model

    @Test func targetsEncodeAsTheContractSays() throws {
        func json(_ t: MoodboardSave.Target) throws -> [String: Any] {
            let data = try Wire.encoder().encode(MoodboardSave(from: .share, target: t, kind: .link, url: "https://a.b"))
            return try JSONSerialization.jsonObject(with: data) as! [String: Any]
        }
        // "Sort it for me" is an explicit null.
        #expect(try json(.sort)["target"] is NSNull)
        #expect(try json(.account)["target"] as? [String: Bool] == ["account": true])
        #expect(try json(.loop("crumb"))["target"] as? [String: String] == ["project": "crumb"])
        #expect(try json(.loop("crumb", sub: "menu"))["target"] as? [String: String] == ["project": "crumb", "sub": "menu"])
        let link = try json(.sort)
        #expect(link["from"] as? String == "share")
        #expect(link["kind"] as? String == "link")
        #expect(link["image"] == nil && link["note"] == nil)
    }

    @Test func roundTrips() throws {
        for t in [MoodboardSave.Target.sort, .account, .loop("crumb", sub: "menu")] {
            let s = MoodboardSave(from: .phone, target: t, kind: .text, text: "Warm, not twee", note: "the tone")
            let back = try Wire.decoder.decode(MoodboardSave.self, from: Wire.encoder().encode(s))
            #expect(back == s)
        }
        // A missing target reads as "sort it for me".
        let bare = try Wire.decoder.decode(MoodboardSave.self, from: Data(#"{"from":"phone","kind":"text","text":"x"}"#.utf8))
        #expect(bare.target == .sort)
    }

    @Test func travelsAsOneQueueableCall() throws {
        let s = MoodboardSave(from: .phone, target: .loop("crumb"), kind: .link, url: "https://example.com", title: "Example")
        let env = try s.envelope(id: "0000abc-01")
        #expect(env.call?.method == "moodboard:save")
        #expect(env.call?.args.count == 1)
        #expect(PhoneMethod.queueable.contains(PhoneMethod.moodboardSave))
        #expect(PhoneMethod.durable.contains(PhoneMethod.moodboardSave))
        #expect(MoodboardSave.from(env) == s)
    }

    @Test func cleansAndClips() {
        let long = String(repeating: "a", count: 900)
        let s = MoodboardSave(from: .phone, kind: .text, text: "  hello  ", note: long).cleaned()
        #expect(s?.text == "hello")
        #expect(s?.note?.count == SaveLimits.note)
        #expect(MoodboardSave(from: .phone, kind: .text, text: "   ").cleaned() == nil)
        #expect(MoodboardSave(from: .phone, kind: .link, url: "not a link").cleaned() == nil)
        #expect(MoodboardSave(from: .phone, kind: .link, url: "https://a.b/c").cleaned()?.url == "https://a.b/c")
        #expect(MoodboardSave(from: .phone, kind: .text, text: "x", note: "  ").cleaned()?.note == nil)
    }

    @Test func aLinkOrNoteFitsOneConnectCommand() throws {
        // The biggest text save there can be still seals into one relay command.
        let s = MoodboardSave(from: .share, target: .loop(String(repeating: "p", count: 80)), kind: .text,
                              url: "https://" + String(repeating: "u", count: SaveLimits.url - 8),
                              title: String(repeating: "t", count: SaveLimits.title),
                              text: String(repeating: "x", count: SaveLimits.text),
                              note: String(repeating: "n", count: SaveLimits.note))
        let bytes = try Wire.encoder().encode(try s.envelope()).count
        #expect(CloudTransport.fitsCommand(bytes))
    }

    @Test func connectsCommandLimitIsExact() {
        // 49,136 bytes + the 16-byte tag = 49,152 → 65,536 base64 characters, the rules' limit.
        #expect(CloudTransport.fitsCommand(49_136))
        #expect(!CloudTransport.fitsCommand(49_137))
    }

    @Test func readsTheMacsFiling() {
        let sorted: JSONValue = ["filed": ["project": "crumb", "title": "Crumb and Co", "by": "claude", "reason": "It's a bakery"]]
        #expect(SaveFiling.from(result: sorted) == SaveFiling(board: "Crumb and Co", byClaude: true, reason: "It's a bakery"))
        let byName: JSONValue = ["filed": ["project": "crumb", "by": "you"]]
        #expect(SaveFiling.from(result: byName, titles: ["crumb": "Crumb and Co"])?.board == "Crumb and Co")
        #expect(SaveFiling.from(result: ["filed": ["account": true]])?.board == "Everything")
        // Not filed yet (it's in the inbox): nothing, and the phone says "On its way".
        #expect(SaveFiling.from(result: ["inbox": "abc.json"]) == nil)
        #expect(SaveFiling.from(result: nil) == nil)
    }

    // MARK: Pictures

    @Test func aBigPictureComesOutUnderTheLimit() throws {
        let png = noisePNG(4032, 3024)
        #expect(png.count > SaveLimits.imageBytes)
        let jpeg = try #require(SaveImage.jpeg(from: png))
        #expect(jpeg.count <= SaveLimits.imageBytes)
        #expect(jpeg.prefix(2) == Data([0xFF, 0xD8]))
        let (w, h) = try #require(SaveImage.pixelSize(of: jpeg))
        #expect(max(w, h) <= SaveLimits.imagePixels)
        #expect(Double(w) / Double(h) > 1.3 && Double(w) / Double(h) < 1.35) // the shape is kept
    }

    @Test func aTightLimitShrinksFurther() throws {
        let jpeg = try #require(SaveImage.jpeg(from: noisePNG(2000, 2000), maxBytes: 200_000))
        #expect(jpeg.count <= 200_000)
    }

    @Test func aSmallPictureIsNotBlownUp() throws {
        let jpeg = try #require(SaveImage.jpeg(from: noisePNG(300, 200)))
        let (w, h) = try #require(SaveImage.pixelSize(of: jpeg))
        #expect(w == 300 && h == 200)
    }

    @Test func notAPicture() {
        #expect(SaveImage.jpeg(from: Data("hello".utf8)) == nil)
    }

    // MARK: The outbox

    func imageSave(_ target: MoodboardSave.Target = .sort) throws -> PhoneEnvelope {
        try MoodboardSave(from: .phone, target: target, kind: .image, note: "this light").envelope()
    }

    @Test func aPictureWaitsBesideTheOutboxNotInIt() async throws {
        let store = scratchStore()
        defer { store.removeAll() }
        let picture = Data(repeating: 0xAB, count: 200_000)
        let box = Outbox(store: store)
        let env = try imageSave()
        try await box.enqueue(env, attachment: picture)
        // The outbox's JSON stays small: the bytes are a file of their own.
        let json = try Data(contentsOf: store.url("outbox"))
        #expect(json.count < 4_000)
        #expect(FileManager.default.fileExists(atPath: store.dataURL(Outbox.attachmentName(env.id)).path))

        let mac = RouteMac(wifi: true)
        #expect(await box.drain(via: mac) == 1)
        let sent = try #require(await mac.got.first)
        #expect(sent.id == env.id)
        #expect(sent.call?.args.first?["image"]?.string == picture.base64EncodedString())
        #expect(sent.call?.args.first?["note"]?.string == "this light")
        // Delivered: the file has done its job.
        #expect(!FileManager.default.fileExists(atPath: store.dataURL(Outbox.attachmentName(env.id)).path))
        #expect(await box.items.first?.state == .sent)
    }

    @Test func survivesARestartWithItsPicture() async throws {
        let store = scratchStore()
        defer { store.removeAll() }
        let env = try imageSave()
        do {
            let box = Outbox(store: store)
            try await box.enqueue(env, attachment: Data([1, 2, 3]))
        }
        let again = Outbox(store: store)
        #expect(await again.attachment(of: env.id) == Data([1, 2, 3]))
        let mac = RouteMac(wifi: true)
        await again.drain(via: mac)
        #expect(await mac.got.first?.call?.args.first?["image"]?.string == Data([1, 2, 3]).base64EncodedString())
    }

    @Test func overConnectAPictureWaitsForTheWifiAndLetsOthersPass() async throws {
        let box = Outbox(store: nil)
        let photo = try imageSave()
        try await box.enqueue(photo, attachment: Data(repeating: 7, count: 300_000))
        let link = try MoodboardSave(from: .share, kind: .link, url: "https://a.b").envelope()
        try await box.enqueue(link)

        let mac = RouteMac(wifi: false)
        #expect(await box.drain(via: mac, ignoreBackoff: true) == 1)
        #expect(await mac.got.map(\.id) == [link.id]) // the link went; the photo didn't block it
        let held = try #require(await box.items.first { $0.id == photo.id })
        #expect(held.state == .queued && held.held == true && held.attempts == 0)
        // Nothing to retry on a timer: it goes on the next connection.
        #expect(await box.nextAttemptDate() == nil)
        #expect(await box.nextDue() == nil)
        // Still on Connect, a fresh connection tries it again, and it waits again.
        #expect(await box.drain(via: mac, ignoreBackoff: true) == 0)

        await mac.setWifi(true)
        #expect(await box.drain(via: mac, ignoreBackoff: true) == 1)
        #expect(await mac.got.map(\.id) == [link.id, photo.id])
        let done = try #require(await box.items.first { $0.id == photo.id })
        #expect(done.state == .sent && done.held == nil)
    }

    @Test func aHeldPictureDoesntHoldUpANote() async throws {
        let box = Outbox(store: nil)
        let photo = try imageSave()
        try await box.enqueue(photo, attachment: Data(repeating: 7, count: 300_000))
        let mac = RouteMac(wifi: false)
        await box.drain(via: mac, ignoreBackoff: true)
        let note = PhoneEnvelope.call(PhoneMethod.workNote, ["crumb", "Bigger logo"])
        try await box.enqueue(note)
        // An ordinary, unforced drain: the note goes, the photo is left alone.
        #expect(await box.drain(via: mac) == 1)
        #expect(await mac.got.map(\.id) == [note.id])
    }

    @Test func aSaveIsDeliveredOnceAcrossRetries() async throws {
        let box = Outbox(store: nil)
        let mac = FakeMac()
        await mac.dropNext(1) // the Mac writes it, the answer is lost
        let env = try MoodboardSave(from: .phone, kind: .text, text: "Calm").envelope()
        try await box.enqueue(env)
        await box.drain(via: mac)
        await box.drain(via: mac, ignoreBackoff: true)
        #expect(await mac.received == [env.id, env.id]) // the same command id both times
        #expect(await mac.applied.count == 1)
        #expect(await box.items.first?.state == .sent)
    }

    @Test func removingAndClearingDropThePictures() async throws {
        let store = scratchStore()
        defer { store.removeAll() }
        let box = Outbox(store: store)
        let a = try imageSave(), b = try imageSave()
        try await box.enqueue(a, attachment: Data([1]))
        try await box.enqueue(b, attachment: Data([2]))
        await box.remove(a.id)
        #expect(store.readData(Outbox.attachmentName(a.id)) == nil)
        #expect(store.readData(Outbox.attachmentName(b.id)) == Data([2]))
        await box.clear()
        #expect(store.readData(Outbox.attachmentName(b.id)) == nil)
    }

    @Test func aMissingPictureIsSaidNotSent() async throws {
        let store = scratchStore()
        defer { store.removeAll() }
        let box = Outbox(store: store)
        let env = try imageSave()
        try await box.enqueue(env, attachment: Data([1]))
        store.removeData(Outbox.attachmentName(env.id))
        let mac = RouteMac(wifi: true)
        await box.drain(via: mac)
        #expect(await mac.got.isEmpty)
        #expect(await box.items.first?.state == .rejected)
    }

    @Test func aPictureThatWaitedADayGoesThroughConnectSmaller() async throws {
        let box = Outbox(store: nil)
        await box.relayHeldPictures(after: 24 * 3600) { data, max in SaveImage.jpeg(from: data, maxBytes: max) }
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let photo = try MoodboardSave(from: .share, kind: .image, note: "this light").envelope(at: t0)
        let big = try #require(SaveImage.jpeg(from: noisePNG(1600, 1200)))
        #expect(big.count > 100_000)
        try await box.enqueue(photo, attachment: big, at: t0)
        let mac = RouteMac(wifi: false)
        // An hour later, still away: it waits.
        #expect(await box.drain(via: mac, at: { t0.addingTimeInterval(3600) }, ignoreBackoff: true) == 0)
        #expect(await box.items.first?.held == true)
        // A day later: a smaller copy goes through Connect, and fits one command.
        #expect(await box.drain(via: mac, at: { t0.addingTimeInterval(25 * 3600) }, ignoreBackoff: true) == 1)
        let sent = try #require(await mac.got.first)
        #expect(CloudTransport.fitsCommand(try Wire.encoder().encode(sent).count))
        let image = try #require(sent.call?.args.first?["image"]?.string.flatMap { Data(base64Encoded: $0) })
        #expect(image.prefix(2) == Data([0xFF, 0xD8]) && image.count < big.count)
        let item = try #require(await box.items.first)
        #expect(item.state == .sent && item.shrunk == true)
    }

    @Test func aHeldPicturesDayComesUpOnItsOwnTimer() async throws {
        // Still on Connect, no reconnection: the timer says when, and an ordinary drain sends it.
        let box = Outbox(store: nil)
        await box.relayHeldPictures(after: 24 * 3600) { data, max in SaveImage.jpeg(from: data, maxBytes: max) }
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        try await box.enqueue(try imageSave(), attachment: try #require(SaveImage.jpeg(from: noisePNG(1200, 900))), at: t0)
        let mac = RouteMac(wifi: false)
        await box.drain(via: mac, at: { t0 }, ignoreBackoff: true)
        #expect(await box.nextAttemptDate() == t0.addingTimeInterval(24 * 3600))
        #expect(await box.drain(via: mac, at: { t0.addingTimeInterval(12 * 3600) }) == 0)
        #expect(await box.drain(via: mac, at: { t0.addingTimeInterval(24 * 3600 + 1) }) == 1)
        #expect(await box.nextAttemptDate() == nil)
    }

    @Test func aSaveThatCantBeKeptIsRefusedNotLost() async throws {
        // The outbox's folder is a file: nothing can be written there.
        let blocker = tempDir()
        defer { try? FileManager.default.removeItem(at: blocker) }
        try Data("x".utf8).write(to: blocker)
        let box = Outbox(store: FileStore(directory: blocker))
        await #expect(throws: Outbox.EnqueueError.self) {
            try await box.enqueue(try MoodboardSave(from: .phone, kind: .text, text: "x").envelope())
        }
        #expect(await box.items.isEmpty)
    }

    @Test func clipsAsTheMacCounts() {
        // JavaScript counts an emoji as two; 251 of them would be 502 and refused.
        let s = MoodboardSave(from: .phone, kind: .text, text: "x", note: String(repeating: "\u{1F35E}", count: 251)).cleaned()
        #expect(s?.note?.utf16.count == 500)
        #expect(s?.note?.count == 250)
    }

    @Test func withoutAShrinkerAPictureOnlyEverGoesOverWifi() async throws {
        let box = Outbox(store: nil)
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        try await box.enqueue(try imageSave(), attachment: Data(repeating: 1, count: 100_000), at: t0)
        let mac = RouteMac(wifi: false)
        #expect(await box.drain(via: mac, at: { t0.addingTimeInterval(30 * 24 * 3600) }, ignoreBackoff: true) == 0)
        #expect(await box.items.first?.held == true)
    }

    // MARK: The Mac's fixtures (src/phone/fixtures.ts)

    @Test func theMacsSaveFixturesRead() throws {
        let image = try #require(MoodboardSave.from(try fixture("call-moodboard-save.json")))
        #expect(image.from == .share && image.target == .sort && image.kind == .image)
        #expect(image.note == "The warm light is the feeling I want")
        #expect(image.image.flatMap { Data(base64Encoded: $0) }?.prefix(2) == Data([0xFF, 0xD8]))
        let link = try #require(MoodboardSave.from(try fixture("call-moodboard-save-link.json")))
        #expect(link.target == .loop("crumb") && link.kind == .link && link.url == "https://www.tartinebakery.com/")
        // What this phone sends reads as the Mac's own example does.
        let mine = MoodboardSave(from: .phone, target: .loop("crumb"), kind: .link, url: "https://www.tartinebakery.com/",
                                 title: "Tartine", note: "Simple, lots of white space, big photos")
        #expect(mine == link)
        let result = try #require(try fixture("result-moodboard-save.json").result)
        #expect(result.ok && result.result?["saved"]?.bool == true)
        // Not filed yet: the phone says "On its way".
        #expect(SaveFiling.from(result: result.result) == nil)
        #expect(try fixture("hello.json").hello?.capabilities.contains("moodboard") == true)
    }

    @Test func theMacSaysWhereASaveWasFiled() throws {
        // Live, over Wi-Fi: one event per save, keyed by the inbox id `moodboard:save` answered.
        let live = SaveFiling.announced(in: try fixture("events-moodboard-filed.json"))
        #expect(live["mb_01jbz8k2x9w3q4r5s6t7v8w9xy"] == SaveFiling(
            board: "Crumb and Co website", byClaude: true, reason: "it matches the warm bakery colors you pinned"))
        let account = try #require(live["mb_01jbz8m0000000000000000000"])
        #expect(account.account && !account.byClaude)
        // On Today too, for a phone on Connect or one that was away.
        let today = SaveFiling.announced(in: try fixture("snapshot-home.json"))
        #expect(today["mb_01jbz8k2x9w3q4r5s6t7v8w9xy"]?.board == "Crumb and Co website")
        #expect(SaveFiling.announced(in: try fixture("events.json")).isEmpty)
    }

    // MARK: The share extension's folder

    @Test func theShareSheetsDropIsPickedUpInOrder() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let drop = SaveDrop(directory: dir)
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let second = try drop.put(MoodboardSave(from: .share, kind: .link, url: "https://b"), at: t0.addingTimeInterval(5))
        let first = try drop.put(MoodboardSave(from: .share, kind: .image, note: "colour"), image: Data([9, 9]), at: t0)
        let pending = drop.pending()
        #expect(pending.map(\.id) == [first.id, second.id])
        #expect(drop.image(pending[0]) == Data([9, 9]))
        #expect(drop.image(pending[1]) == nil)
        drop.remove(pending[0])
        #expect(drop.pending().map(\.id) == [second.id])
        #expect(!FileManager.default.fileExists(atPath: dir.appending(path: first.imageFile!).path))
    }

    @Test func pickingUpTwiceSendsOnce() async throws {
        // The app was killed after putting a drop in its outbox but before removing it.
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let drop = SaveDrop(directory: dir)
        let p = try drop.put(MoodboardSave(from: .share, kind: .text, text: "x"))
        let box = Outbox(store: nil)
        for _ in 0..<2 {
            for pending in drop.pending() { try await box.enqueue(try pending.save.envelope(id: pending.id, at: pending.savedAt)) }
        }
        #expect(await box.items.map(\.id) == [p.id])
    }

    @Test func sharedLoopsRoundTrip() {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        #expect(SharedLoops.load(from: dir) == nil)
        let s = SharedLoops(mac: "Jack's Mac mini", loops: [.init(name: "crumb", title: "Crumb and Co")], updatedAt: Date(timeIntervalSince1970: 1))
        s.save(to: dir)
        #expect(SharedLoops.load(from: dir) == s)
        SharedLoops.remove(from: dir)
        #expect(SharedLoops.load(from: dir) == nil)
    }
}
