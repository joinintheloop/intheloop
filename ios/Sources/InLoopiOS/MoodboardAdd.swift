import InLoopKit
import SwiftUI

/// What can be pinned straight onto a board (`moodboard:add`). Pictures go through the Save
/// sheet, aimed at the board.
enum AddPinKind: String, Identifiable, CaseIterable {
    case link, note, quote, color
    var id: String { rawValue }
    var label: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
}

/// Pin a link, a note, a quote or a color, with a line on why you like it.
struct AddPinSheet: View {
    @State var kind: AddPinKind
    let boardTitle: String
    /// Pins it; nil once it's on the board, else why not (the sheet stays, with what was typed).
    let pin: ([String: JSONValue]) async -> String?
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var url = ""
    @State private var title = ""
    @State private var why = ""
    @State private var color = Color.rgb(0xa34a24)
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var focus: Field?

    enum Field { case text, url, title, why }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Picker("Kind", selection: $kind) {
                        ForEach(AddPinKind.allCases) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    preview
                    fields
                    field("Why you like it", text: $why, prompt: "Optional. Claude reads this too.", focus: .why)
                    if let problem { MoodBanner(text: problem, symbol: "exclamationmark.circle.fill", tint: Theme.red) }
                    Button { Task { await save() } } label: {
                        if busy { ProgressView().tint(Theme.onPine) } else { Text("Pin it") }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(!ready || busy)
                    .accessibilityIdentifier("pin-it")
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.paper.ignoresSafeArea())
            .navigationTitle("Pin to \(boardTitle)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Cancel") { dismiss() } }
            }
            .onAppear { focus = kind == .link ? .url : kind == .color ? nil : .text }
        }
        .presentationDetents([.large])
    }

    @ViewBuilder private var fields: some View {
        switch kind {
        case .link:
            field("Link", text: $url, prompt: "https://", focus: .url, keyboard: .URL)
            field("What it is", text: $title, prompt: "Optional", focus: .title)
        case .note:
            editor("Note", prompt: "Something Claude should know or keep in mind")
        case .quote:
            editor("Quote", prompt: "The words, as they were said")
            field("Who said it", text: $title, prompt: "Optional", focus: .title)
        case .color:
            ColorPicker(selection: $color, supportsOpacity: false) {
                Text("Color").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            }
            .padding(14)
            .background(Theme.card, in: .rect(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
            field("Its name", text: $title, prompt: "Crust, Shop green\u{2026}", focus: .title)
        }
    }

    /// What it will look like on the board, small.
    @ViewBuilder private var preview: some View {
        if kind == .color {
            HStack {
                Spacer()
                VStack(alignment: .leading, spacing: 0) {
                    Rectangle().fill(color).frame(width: 150, height: 96)
                    Text(title.isEmpty ? color.hexString : title).font(.footnote.weight(.semibold))
                        .foregroundStyle(Cork.paperInk).padding(9)
                }
                .background(Cork.paper, in: .rect(cornerRadius: 5))
                .clipShape(.rect(cornerRadius: 5))
                .shadow(color: Cork.shadow, radius: 6, y: 4)
                .rotationEffect(.degrees(-2))
                Spacer()
            }
            .padding(.vertical, 8)
            .accessibilityHidden(true)
        }
    }

    private func editor(_ label: String, prompt: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            TextField(prompt, text: $text, axis: .vertical)
                .lineLimit(4...10)
                .focused($focus, equals: .text)
                .padding(12)
                .background(kind == .quote || kind == .note ? Theme.amberSoft.opacity(0.6) : Theme.card, in: .rect(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                .font(kind == .quote ? Theme.serif(.body) : .body)
        }
    }

    private func field(_ label: String, text: Binding<String>, prompt: String, focus f: Field, keyboard: UIKeyboardType = .default) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            TextField(prompt, text: text)
                .keyboardType(keyboard)
                .textInputAutocapitalization(keyboard == .URL ? .never : .sentences)
                .autocorrectionDisabled(keyboard == .URL)
                .focused($focus, equals: f)
                .padding(12)
                .background(Theme.card, in: .rect(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        }
    }

    private var cleanURL: String? {
        var u = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !u.isEmpty else { return nil }
        if !u.contains("://") { u = "https://" + u }
        guard let parsed = URL(string: u), let s = parsed.scheme, ["http", "https"].contains(s), parsed.host() != nil else { return nil }
        return u
    }

    private var ready: Bool {
        switch kind {
        case .link: cleanURL != nil
        case .note, .quote: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .color: true
        }
    }

    private func save() async {
        var add: [String: JSONValue] = ["kind": .string(kind.rawValue)]
        // The Mac's limits (PinAdd in src/phone/parity.ts).
        func put(_ k: String, _ v: String, max: Int) {
            let t = v.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { add[k] = .string(String(t.prefix(max))) }
        }
        put("why", why, max: 500)
        put("title", title, max: 300)
        switch kind {
        case .link: if let u = cleanURL { add["url"] = .string(u) }
        case .note, .quote: put("text", text, max: 5000)
        case .color: add["color"] = .string(color.hexString)
        }
        busy = true
        problem = nil
        let failed = await pin(add)
        busy = false
        if let failed { withAnimation { problem = failed } } else { dismiss() }
    }
}

/// A pin's words: its caption, why you like it, and a note's or quote's text.
struct EditPinSheet: View {
    let pin: PhonePin
    let save: ([String: JSONValue]) async -> String?
    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var why: String
    @State private var text: String
    @State private var busy = false
    @State private var problem: String?

    init(pin: PhonePin, save: @escaping ([String: JSONValue]) async -> String?) {
        self.pin = pin
        self.save = save
        _title = State(initialValue: pin.title ?? "")
        _why = State(initialValue: pin.why ?? "")
        _text = State(initialValue: pin.text ?? "")
    }

    private var hasText: Bool { pin.kind == "note" || pin.kind == "quote" }
    /// The phone gets a pin's text clipped to 2,000 characters (`pinOf` in src/phone/parity.ts):
    /// one that long may be longer on the Mac, so its words are edited there.
    private var textClipped: Bool { (pin.text?.count ?? 0) >= 2000 }

    var body: some View {
        NavigationStack {
            Form {
                if hasText {
                    Section {
                        TextField("Text", text: $text, axis: .vertical).lineLimit(3...10)
                            .disabled(textClipped)
                            .foregroundStyle(textClipped ? Theme.ink3 : Theme.ink)
                    } header: {
                        Text(pin.kind == "quote" ? "Quote" : "Note")
                    } footer: {
                        if textClipped { Text("This one\u{2019}s long, so its words are edited on your Mac.") }
                    }
                }
                Section(pin.kind == "quote" ? "Who said it" : "Caption") {
                    TextField("Optional", text: $title)
                }
                Section {
                    TextField("Optional", text: $why, axis: .vertical).lineLimit(2...6)
                } header: {
                    Text("Why you like it")
                } footer: {
                    Text("Claude reads this when it looks at the board.")
                }
                if let problem {
                    Section { Text(problem).foregroundStyle(Theme.red) }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.paper.ignoresSafeArea())
            .navigationTitle("Edit pin")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    if busy { ProgressView() } else {
                        Button("Save") { Task { await commit() } }.fontWeight(.semibold)
                            .disabled(hasText && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
        }
    }

    private func commit() async {
        var change: [String: JSONValue] = ["op": "edit", "id": .string(pin.id)]
        func clean(_ s: String, _ max: Int) -> JSONValue { .string(String(s.trimmingCharacters(in: .whitespacesAndNewlines).prefix(max))) }
        // Only what changed, so an edit never writes back anything the phone only saw part of.
        if title != (pin.title ?? "") { change["title"] = clean(title, 300) }
        if why != (pin.why ?? "") { change["why"] = clean(why, 500) }
        if hasText, !textClipped, text != (pin.text ?? "") { change["text"] = clean(text, 5000) }
        guard change.count > 2 else { dismiss(); return }
        busy = true
        problem = nil
        let failed = await save(change)
        busy = false
        if let failed { problem = failed } else { dismiss() }
    }
}
