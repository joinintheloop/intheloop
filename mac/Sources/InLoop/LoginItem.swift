import Foundation
import ServiceManagement

/// Open at login (B9): Settings › About's switch, off until the person turns it on. With it on,
/// macOS opens the app when they log in, so builds carry on after a restart without opening it
/// by hand. macOS keeps the setting (System Settings › General › Login Items), not the app.
enum LoginItem {
  /// `on`: it opens at login. `approval`: it's registered, but macOS wants it allowed in Login
  /// Items first (an admin turned background items off, or the person did there).
  static func state() -> [String: Any] {
    let s = SMAppService.mainApp.status
    return ["on": s == .enabled, "approval": s == .requiresApproval]
  }

  /// Turns it on or off and answers the state that results; a failure says what to do instead.
  static func set(_ on: Bool) throws -> [String: Any] {
    do {
      if on {
        try SMAppService.mainApp.register()
      } else if SMAppService.mainApp.status != .notRegistered {
        try SMAppService.mainApp.unregister()
      }
    } catch {
      Log.write("[login-item] \(on ? "register" : "unregister") failed: \(error.localizedDescription)")
      throw Service.Failure(
        message: on
          ? "Couldn't turn on Open at login. Add In the Loop in System Settings › General › Login Items."
          : "Couldn't turn off Open at login. Remove In the Loop in System Settings › General › Login Items."
      )
    }
    Log.write("[login-item] \(on ? "on" : "off")")
    return state()
  }

  static func openSettings() {
    SMAppService.openSystemSettingsLoginItems()
  }
}
