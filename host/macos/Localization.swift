import Foundation

/// Only presentation text is localized. Project data and command identifiers remain unchanged.
/// The app observes the same preference with AppStorage, so changing it refreshes the interface.
func L(_ chinese: @autoclosure () -> String, _ english: @autoclosure () -> String) -> String {
    UserDefaults.standard.string(forKey: "studioLanguage") == "zh" ? chinese() : english()
}
