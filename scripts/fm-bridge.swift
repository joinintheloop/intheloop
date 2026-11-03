// Apple's on-device model (Foundation Models, macOS 26) as the meeting's "bridge": the few
// words said while Claude writes the real reply (ADR-078). Measured, not shipped: the app uses
// fixed phrases (src/core/meeting/bridge.ts), and scripts/host-bench.ts compares the two.
//
//   swiftc -O scripts/fm-bridge.swift -o scratch/fm-bridge && scratch/fm-bridge < turns.jsonl
//
// Reads one JSON object per line, {"id": "...", "turn": "what the person said"}, and writes one
// per line: {"id", "text", "firstMs", "totalMs"} (first streamed words, whole answer), after a
// first line {"ready": ms, "available": bool, "contextSize": n} for the session's own start.
import Foundation
import FoundationModels

struct In: Decodable { let id: String; let turn: String }

func emit(_ obj: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: obj)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

let instructions = """
  You are a meeting host's voice while a colleague prepares the real answer. Reply with ONE \
  short spoken acknowledgement of 2 to 6 words that shows you heard the person, like \
  "Mm, one moment." or "Let me look at that." Never answer, agree, refuse, decide, promise, \
  or mention any fact, number, name or part of the work. No questions. Vary the wording.
  """

let t0 = Date()
let model = SystemLanguageModel.default
guard case .available = model.availability else {
  emit(["ready": 0, "available": false, "reason": "\(model.availability)"])
  exit(0)
}
let warm = LanguageModelSession(model: model, instructions: instructions)
warm.prewarm()
emit([
  "ready": Int(Date().timeIntervalSince(t0) * 1000), "available": true,
  "contextSize": model.contextSize,
])

let options = GenerationOptions(temperature: 0.7, maximumResponseTokens: 20)
while let line = readLine() {
  guard let data = line.data(using: .utf8), let item = try? JSONDecoder().decode(In.self, from: data)
  else { continue }
  // A fresh session per turn: the bridge sees only the person's last words, never the meeting.
  let session = LanguageModelSession(model: model, instructions: instructions)
  let start = Date()
  var first: Double?
  var text = ""
  do {
    for try await snap in session.streamResponse(to: "The person said: \"\(item.turn)\"", options: options) {
      if first == nil, !snap.content.isEmpty { first = Date().timeIntervalSince(start) * 1000 }
      text = snap.content
    }
    emit([
      "id": item.id, "text": text.trimmingCharacters(in: .whitespacesAndNewlines),
      "firstMs": Int(first ?? 0), "totalMs": Int(Date().timeIntervalSince(start) * 1000),
    ])
  } catch {
    emit(["id": item.id, "error": "\(error)", "totalMs": Int(Date().timeIntervalSince(start) * 1000)])
  }
}
