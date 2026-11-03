import InLoopKit
import SwiftUI

/// The Charter segment: track B's charter (`CharterSection` in CharterView.swift), with Edit.
struct LoopCharterSection: View {
    let name: String
    let charter: PhoneCharter?

    var body: some View {
        CharterSection(project: name)
    }
}
