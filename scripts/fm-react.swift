// Apple's on-device model as a scoped instant reaction (ADR-078's option B, tried again with
// guided generation): it can't write a sentence, only fill a form. It picks a kind of
// reaction and copies at most four of the person's own words naming the subject; code builds
// the line and checks it (scripts/host-lab-react.ts). Measured, not shipped.
//
//   swiftc -O scripts/fm-react.swift -o scratch/fm-react && scratch/fm-react < turns.jsonl
//
// Reads {"id", "turn"} per line; writes {"id", "kind", "topic", "firstMs", "totalMs"} per line,
// after a first line {"ready": ms, "available": bool}.
import Foundation
import FoundationModels

struct In: Decodable { let id: String; let turn: String }

@Generable
enum Kind {
  /// The person asked about something that needs looking up or checking.
  case look
  /// The person asked for an opinion, a choice or a plan that needs thought.
  case think
  /// The person told something, answered, or gave an instruction.
  case heard
}

@Generable
struct Reaction {
  @Guide(description: "What kind of turn this is.")
  let kind: Kind
  @Guide(
    description:
      "One to four words copied exactly from the person's words naming the thing they're talking about, like \"the pricing page\" or \"Friday's launch\". Empty if there's no clear subject."
  )
  let topic: String
}

func emit(_ obj: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: obj)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

let instructions = """
  Classify what a person just said in a work meeting, and copy the words naming its subject. \
  You never answer them; someone else does.
  """

let t0 = Date()
let model = SystemLanguageModel.default
guard case .available = model.availability else {
  emit(["ready": 0, "available": false, "reason": "\(model.availability)"])
  exit(0)
}
LanguageModelSession(model: model, instructions: instructions).prewarm()
emit(["ready": Int(Date().timeIntervalSince(t0) * 1000), "available": true])

let options = GenerationOptions(temperature: 0.2, maximumResponseTokens: 40)
while let line = readLine() {
  guard let data = line.data(using: .utf8), let item = try? JSONDecoder().decode(In.self, from: data)
  else { continue }
  // A fresh session per turn: the reaction sees only the person's last words.
  let session = LanguageModelSession(model: model, instructions: instructions)
  let start = Date()
  do {
    let r = try await session.respond(
      to: "The person said: \"\(item.turn)\"", generating: Reaction.self, options: options)
    let kind: String
    switch r.content.kind {
    case .look: kind = "look"
    case .think: kind = "think"
    case .heard: kind = "heard"
    }
    let ms = Int(Date().timeIntervalSince(start) * 1000)
    emit(["id": item.id, "kind": kind, "topic": r.content.topic, "firstMs": ms, "totalMs": ms])
  } catch {
    emit(["id": item.id, "error": "\(error)", "totalMs": Int(Date().timeIntervalSince(start) * 1000)])
  }
}
