import Foundation

@main struct LocalizationTests {
    static func main() {
        let defaults = UserDefaults.standard
        let before = defaults.object(forKey: "studioLanguage")
        defer {
            if let before { defaults.set(before, forKey: "studioLanguage") }
            else { defaults.removeObject(forKey: "studioLanguage") }
        }
        defaults.removeObject(forKey: "studioLanguage")
        precondition(L("主输出", "Master") == "Master")
        defaults.set("zh", forKey: "studioLanguage")
        precondition(L("主输出", "Master") == "主输出")
        defaults.set("en", forKey: "studioLanguage")
        let project = "我的音乐"
        precondition(L("项目：\(project)", "Project: \(project)") == "Project: 我的音乐")
        defaults.set("invalid", forKey: "studioLanguage")
        precondition(L("保存", "Save") == "Save")
        print("PASS native default, saved language, fallback, and user text preservation")
    }
}
