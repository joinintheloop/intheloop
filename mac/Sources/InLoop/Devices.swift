import AudioToolbox
import CoreAudio
import Foundation

/// Audio devices through CoreAudio. Choices are saved by device UID, which survives reboots
/// and replugging (numeric device ids don't).
enum Devices {
  struct Device {
    let id: AudioObjectID
    let uid: String
    let name: String
  }

  static func all(input: Bool) -> [Device] {
    var addr = AudioObjectPropertyAddress(
      mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    let system = AudioObjectID(kAudioObjectSystemObject)
    guard AudioObjectGetPropertyDataSize(system, &addr, 0, nil, &size) == noErr else { return [] }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(system, &addr, 0, nil, &size, &ids) == noErr else { return [] }
    return ids.compactMap { id in
      guard channels(id, input: input) > 0 else { return nil }
      let uid = string(id, kAudioDevicePropertyDeviceUID)
      let name = string(id, kAudioObjectPropertyName)
      // Aggregate and virtual devices the system makes for itself aren't useful choices.
      guard !uid.isEmpty, !name.hasPrefix("CADefaultDevice") else { return nil }
      return Device(id: id, uid: uid, name: name)
    }
  }

  static func find(uid: String, input: Bool) -> Device? {
    all(input: input).first { $0.uid == uid }
  }

  /// The system's default input or output device's UID, so the window lists each device once
  /// and marks the default on its own row.
  static func defaultUID(input: Bool) -> String {
    var addr = AudioObjectPropertyAddress(
      mSelector: input ? kAudioHardwarePropertyDefaultInputDevice : kAudioHardwarePropertyDefaultOutputDevice,
      mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var id = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &id) == noErr,
      id != 0
    else { return "" }
    return string(id, kAudioDevicePropertyDeviceUID)
  }

  /// Calls `changed` on the main queue whenever a device is plugged in or out or the system's
  /// default input or output changes. Lives as long as the app.
  static func observe(_ changed: @escaping () -> Void) {
    let system = AudioObjectID(kAudioObjectSystemObject)
    for selector in [
      kAudioHardwarePropertyDevices, kAudioHardwarePropertyDefaultInputDevice,
      kAudioHardwarePropertyDefaultOutputDevice,
    ] {
      var addr = AudioObjectPropertyAddress(
        mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain)
      let status = AudioObjectAddPropertyListenerBlock(system, &addr, DispatchQueue.main) { _, _ in changed() }
      if status != noErr { Log.write("[voice] couldn't watch audio devices (\(status))") }
    }
  }

  private static func channels(_ id: AudioObjectID, input: Bool) -> Int {
    var addr = AudioObjectPropertyAddress(
      mSelector: kAudioDevicePropertyStreamConfiguration,
      mScope: input ? kAudioDevicePropertyScopeInput : kAudioDevicePropertyScopeOutput,
      mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr, size > 0 else { return 0 }
    let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: 16)
    defer { raw.deallocate() }
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, raw) == noErr else { return 0 }
    let list = UnsafeMutableAudioBufferListPointer(raw.assumingMemoryBound(to: AudioBufferList.self))
    return list.reduce(0) { $0 + Int($1.mNumberChannels) }
  }

  private static func string(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String {
    var addr = AudioObjectPropertyAddress(
      mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain)
    var value: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &value) == noErr else { return "" }
    return (value?.takeRetainedValue() as String?) ?? ""
  }

  /// Points an engine's input or output unit at a device.
  static func use(_ id: AudioObjectID, on unit: AudioUnit) -> Bool {
    var dev = id
    return AudioUnitSetProperty(
      unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &dev,
      UInt32(MemoryLayout<AudioObjectID>.size)) == noErr
  }
}
