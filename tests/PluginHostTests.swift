import Foundation
import AppKit
import VSTBridge

@main struct PluginHostTests {
    @MainActor static func main() throws {
        _ = NSApplication.shared
        let args=CommandLine.arguments
        let data=try Data(contentsOf:URL(fileURLWithPath:args[1]))
        var config=(try JSONSerialization.jsonObject(with:data) as! [[String:Any]])[0]
        config["id"]="test";config["state"]=[String:Any]();config["bypass"]=false
        let plugin=try VSTPlugin(config)
        let params=try plugin.parameters()
        if args.contains("--list") {print(String(data:try JSONSerialization.data(withJSONObject:params,options:[.prettyPrinted]),encoding:.utf8)!);return}
        let volume=params.first{($0["name"] as? String)=="Global Volume"} ?? params.first{($0["name"] as? String)=="Output Mix"}
        guard let volume else {throw pluginError("Expected an output parameter")}
        let id=(volume["id"] as! NSNumber).uint32Value
        let defaultValue=(volume["default"] as! NSNumber).doubleValue
        precondition((0...1).contains(defaultValue),"Invalid plugin parameter default")
        let lowDisplay=plugin.parameterDisplay(id,value:0.2)
        let highDisplay=plugin.parameterDisplay(id,value:0.8)
        precondition(!lowDisplay.isEmpty && !highDisplay.isEmpty && lowDisplay != highDisplay,"Plugin display values must describe the requested normalized value")
        plugin.setParameter(id,value:0.37)
        let state=try plugin.state()
        precondition((state["component"] as? String)?.isEmpty==false,"Missing processor state")
        config["state"]=state
        let restored=try VSTPlugin(config)
        let restoredValue=(try restored.parameters().first{($0["id"] as? NSNumber)?.uint32Value==id}?["value"] as! NSNumber).doubleValue
        precondition(abs(restoredValue-0.37)<0.00001,"VST3 parameter state did not round trip: \(restoredValue)")
        let instrument=config["instrument"] as? Bool == true
        var left=[Float](repeating:0,count:256),right=left
        var peak:Float=0,energy:Double=0
        for base in stride(from:0,to:48000,by:256) {
            let n=min(256,48000-base)
            for f in 0..<n {left[f]=instrument ? 0 : Float(sin(Double(base+f)*440*2 * .pi/48000)*0.2);right[f]=left[f]}
            var events:[SFVSTEvent]=[]
            if instrument && base==0 {events=[SFVSTEvent(offset:0,key:60,channel:0,on:1,noteID:1,velocity:0.8)]}
            if instrument && base==24064 {events=[SFVSTEvent(offset:0,key:60,channel:0,on:0,noteID:1,velocity:0)]}
            let status=left.withUnsafeMutableBufferPointer {l in right.withUnsafeMutableBufferPointer {r in events.withUnsafeBufferPointer {e in sfvst_process(restored.handle,l.baseAddress!,r.baseAddress!,Int32(n),Int64(base),120,1,e.baseAddress,Int32(e.count))}}}
            precondition(status==0,"VST process failed")
            for f in 0..<n {peak=max(peak,abs(left[f]));energy+=Double(left[f]*left[f])}
        }
        precondition(peak>0.00001,"Plugin produced no audio")
        if args.count>2 && !args[2].hasPrefix("--") {try JSONSerialization.data(withJSONObject:config,options:[.sortedKeys]).write(to:URL(fileURLWithPath:args[2]))}
        print("{\"passed\":true,\"peak\":\(peak),\"energy\":\(energy),\"parameter_count\":\(params.count),\"state_parameter\":\(restoredValue)}")
    }
}
