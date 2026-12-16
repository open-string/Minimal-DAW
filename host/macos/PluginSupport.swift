import Foundation
import VSTBridge

func pluginError(_ message: String) -> NSError { NSError(domain:"SoundFrames.VST3",code:1,userInfo:[NSLocalizedDescriptionKey:message]) }
func pluginJSON(_ pointer: UnsafeMutablePointer<CChar>?) throws -> Any {
    guard let pointer else { throw pluginError(String(cString:sfvst_error())) }
    defer { sfvst_free(pointer) }
    return try JSONSerialization.jsonObject(with:Data(String(cString:pointer).utf8))
}
struct PluginDescriptor: Codable, Identifiable {
    let path: String
    let cid: String
    let name: String
    let vendor: String
    let category: String
    let instrument: Bool
    var id: String { path + ":" + cid }
    var configuration: [String:Any] { ["id":"p" + UUID().uuidString.replacingOccurrences(of:"-",with:""),"path":path,"cid":cid,"name":name,"instrument":instrument,"bypass":false,"state":[:]] }
}
final class VSTPlugin: @unchecked Sendable {
    let handle: UnsafeMutableRawPointer
    let id: String
    let path: String
    let cid: String
    let name: String
    let instrument: Bool
    var savedState: [String:Any]
    init(_ config:[String:Any], offline:Bool = false) throws {
        id=config["id"] as? String ?? UUID().uuidString
        path=config["path"] as? String ?? ""; cid=config["cid"] as? String ?? ""
        name=config["name"] as? String ?? "VST3"; instrument=config["instrument"] as? Bool == true
        savedState=config["state"] as? [String:Any] ?? [:]
        guard FileManager.default.fileExists(atPath:path) else { throw pluginError(L("找不到插件 \(name)。请重新定位 .vst3，或旁通此插件。", "Plugin \(name) was not found. Relocate the .vst3 bundle or bypass this plugin.")) }
        let state=String(data:try JSONSerialization.data(withJSONObject:savedState,options:[.sortedKeys]),encoding:.utf8)!
        guard let instance=sfvst_create(path,cid,48000,offline ? 1:0,state) else { throw pluginError("\(name)：\(String(cString:sfvst_error()))") }
        handle=instance
    }
    deinit { sfvst_destroy(handle) }
    func matches(_ config:[String:Any]) -> Bool { path == config["path"] as? String && cid == config["cid"] as? String && NSDictionary(dictionary:savedState).isEqual(to:config["state"] as? [String:Any] ?? [:]) }
    var dirty: Bool { sfvst_dirty(handle) != 0 }
    var latency: Int { Int(sfvst_latency(handle)) }
    func state() throws -> [String:Any] { savedState=try pluginJSON(sfvst_state(handle)) as? [String:Any] ?? [:]; return savedState }
    func parameters() throws -> [[String:Any]] { try pluginJSON(sfvst_parameters(handle)) as? [[String:Any]] ?? [] }
    func describe() throws -> [[String:Any]] { try pluginJSON(sfvst_describe(handle)) as? [[String:Any]] ?? [] }
    func editParameters(_ edits:[[String:Any]]) throws -> [[String:Any]] {
        let text=String(data:try JSONSerialization.data(withJSONObject:edits),encoding:.utf8)!
        return try pluginJSON(sfvst_edit_parameters(handle,text)) as? [[String:Any]] ?? []
    }
    func parameterDisplay(_ id:UInt32,value:Double)->String {guard let text=sfvst_format_parameter(handle,id,value) else{return ""};defer{sfvst_free(text)};return String(cString:text)}
    func setParameter(_ id:UInt32,value:Double) { sfvst_set_parameter(handle,id,value) }
    func openEditor() -> Bool { sfvst_open_editor(handle) != 0 }
    func reset() { sfvst_reset(handle) }
}

enum PluginScanner {
    static var helper: URL {
        if let p=ProcessInfo.processInfo.environment["SOUNDFRAMES_HOST"] { return URL(fileURLWithPath:p) }
        return Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/soundframes-host")
    }
    static func scan(_ path:String) throws -> [PluginDescriptor] {
        let result=FileManager.default.temporaryDirectory.appendingPathComponent("sf-scan-\(UUID().uuidString).json")
        let log=result.appendingPathExtension("log")
        FileManager.default.createFile(atPath:log.path,contents:nil)
        let handle=try FileHandle(forWritingTo:log)
        defer { try? handle.close(); try? FileManager.default.removeItem(at:result); try? FileManager.default.removeItem(at:log) }
        let task=Process(); task.executableURL=helper; task.arguments=["--scan",path,"--result",result.path]; task.standardOutput=handle; task.standardError=handle
        try task.run()
        let limit=Date().addingTimeInterval(20)
        while task.isRunning && Date()<limit { Thread.sleep(forTimeInterval:0.05) }
        if task.isRunning { task.terminate(); for _ in 0..<20 { if !task.isRunning { break }; Thread.sleep(forTimeInterval:0.05) }; if task.isRunning { kill(task.processIdentifier,SIGKILL) }; task.waitUntilExit(); throw pluginError(L("\(URL(fileURLWithPath:path).lastPathComponent)：扫描超时，已跳过。", "\(URL(fileURLWithPath:path).lastPathComponent): scan timed out and was skipped.")) }
        task.waitUntilExit()
        guard task.terminationStatus==0, let data=try? Data(contentsOf:result) else { throw pluginError(L("\(URL(fileURLWithPath:path).lastPathComponent)：无法扫描（插件可能不兼容此 Mac）。", "\(URL(fileURLWithPath:path).lastPathComponent): could not scan (the plugin may be incompatible with this Mac).")) }
        return try JSONDecoder().decode([PluginDescriptor].self,from:data)
    }
    static func installedPaths() -> [String] {
        let roots=["/Library/Audio/Plug-Ins/VST3",NSHomeDirectory()+"/Library/Audio/Plug-Ins/VST3"]
        var paths:[String]=[]
        for root in roots {
            guard let e=FileManager.default.enumerator(at:URL(fileURLWithPath:root),includingPropertiesForKeys:nil,options:[.skipsHiddenFiles]) else { continue }
            for case let url as URL in e where url.pathExtension.lowercased()=="vst3" { paths.append(url.path); e.skipDescendants() }
        }
        return paths.sorted()
    }
}
