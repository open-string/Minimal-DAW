import Foundation
import AppKit
import VSTBridge

// Generic VST3 acceptance through the SoundFrames bridge, for every class in a scan result:
// parameters exist, the first automatable parameter round-trips through the saved processor state,
// a second instance restored from that state reports the same value, and processing is audible
// (a note for instruments, a sine for effects) without NaN/inf or overs beyond a sane ceiling.
func check(_ ok:Bool,_ message:@autoclosure ()->String) throws { if !ok { throw pluginError(message()) } }

@main struct OpenSoundHostTests {
    @MainActor static func main() throws {
        _ = NSApplication.shared
        let args=CommandLine.arguments
        let data=try Data(contentsOf:URL(fileURLWithPath:args[1]))
        let rows=try JSONSerialization.jsonObject(with:data) as! [[String:Any]]
        var results:[[String:Any]]=[]
        var failures:[String]=[]
        for var config in rows {
          do {
            config["id"]="test";config["state"]=[String:Any]();config["bypass"]=false
            let name=config["name"] as? String ?? "?"
            let plugin=try VSTPlugin(config)
            let params=try plugin.parameters()
            try check(!params.isEmpty,"\(name): no parameters exposed")
            // First float-like parameter whose default is inside (0,1) so 0.37 is a real change.
            guard let target=params.first(where:{ p in
                let d=(p["default"] as? NSNumber)?.doubleValue ?? -1
                let n=(p["name"] as? String ?? "").lowercased()
                return d>0 && d<1 && !n.contains("seed") && !n.contains("bypass")
            }) ?? params.first else { throw pluginError("\(name): no parameter") }
            let id=(target["id"] as! NSNumber).uint32Value
            let tname=target["name"] as? String ?? "?"
            let low=plugin.parameterDisplay(id,value:0.2), high=plugin.parameterDisplay(id,value:0.8)
            try check(!low.isEmpty && !high.isEmpty,"\(name): parameter \(tname) has no display text")
            // Edits reach a running processor with the next process call, which state() performs;
            // stepped parameters quantise (possibly back onto the default), so try two targets and
            // require the restored value to equal what the live instance reports.
            let defaultValue=(target["default"] as! NSNumber).doubleValue
            var expected=defaultValue
            var state:[String:Any]=[:]
            for candidate in [0.37,0.83] {
                plugin.setParameter(id,value:candidate)
                state=try plugin.state()
                expected=(try plugin.parameters().first{($0["id"] as? NSNumber)?.uint32Value==id}?["value"] as! NSNumber).doubleValue
                if abs(expected-defaultValue)>0.0005 {break}
            }
            try check(abs(expected-defaultValue)>0.0005,"\(name): parameter \(tname) ignored setParameter (still \(expected))")
            try check((state["component"] as? String)?.isEmpty==false,"\(name): missing processor state")
            config["state"]=state
            let restored=try VSTPlugin(config)
            let value=(try restored.parameters().first{($0["id"] as? NSNumber)?.uint32Value==id}?["value"] as! NSNumber).doubleValue
            try check(abs(value-expected)<0.0005,"\(name): parameter \(tname) did not round trip (\(value) vs \(expected))")
            let instrument=config["instrument"] as? Bool == true
            var left=[Float](repeating:0,count:256),right=left
            var peak:Float=0,energy:Double=0,finite=true
            let frames=96000
            for base in stride(from:0,to:frames,by:256) {
                let n=min(256,frames-base)
                for f in 0..<n {left[f]=instrument ? 0 : Float(sin(Double(base+f)*440*2 * .pi/48000)*0.2);right[f]=left[f]}
                var events:[SFVSTEvent]=[]
                if instrument && base==0 {events=[SFVSTEvent(offset:0,key:60,channel:0,on:1,noteID:1,velocity:0.8)]}
                if instrument && base==24064 {events=[SFVSTEvent(offset:0,key:60,channel:0,on:0,noteID:1,velocity:0)]}
                let status=left.withUnsafeMutableBufferPointer {l in right.withUnsafeMutableBufferPointer {r in events.withUnsafeBufferPointer {e in sfvst_process(restored.handle,l.baseAddress!,r.baseAddress!,Int32(n),Int64(base),120,1,e.baseAddress,Int32(e.count))}}}
                try check(status==0,"\(name): process failed with status \(status)")
                for f in 0..<n {
                    if !left[f].isFinite || !right[f].isFinite {finite=false}
                    peak=max(peak,abs(left[f]),abs(right[f]));energy+=Double(left[f]*left[f])
                }
            }
            try check(finite,"\(name): non-finite output")
            try check(peak>0.00001,"\(name): produced no audio")
            try check(peak<=4,"\(name): output peak \(peak) is unreasonably hot")
            results.append(["name":name,"parameter":tname,"parameters":params.count,"peak":peak,"energy":energy,"latency":restored.latency])
            print("PASS \(name): \(params.count) params, '\(tname)' state round trip, peak \(String(format:"%.3f",peak))")
          } catch {
            let name=config["name"] as? String ?? "?"
            failures.append("\(name): \(error.localizedDescription)")
            print("FAIL \(name): \(error.localizedDescription)")
          }
        }
        if args.count>2 {try JSONSerialization.data(withJSONObject:results,options:[.sortedKeys]).write(to:URL(fileURLWithPath:args[2]))}
        print("{\"passed\":\(failures.isEmpty),\"classes\":\(results.count),\"failures\":\(failures.count)}")
        if !failures.isEmpty {exit(1)}
    }
}
