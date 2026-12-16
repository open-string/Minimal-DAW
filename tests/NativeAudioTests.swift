import Foundation
import AVFoundation

@main struct NativeAudioTests {
    @MainActor static func main() throws {
        let args = CommandLine.arguments
        let p = try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:args[1]))) as! [String:Any]
        let plan = try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:args[2]))) as! [String:Any]
        let reference = try AVAudioFile(forReading:URL(fileURLWithPath:args[3]))
        let buffer = AVAudioPCMBuffer(pcmFormat:reference.processingFormat,frameCapacity:AVAudioFrameCount(reference.length))!
        try reference.read(into:buffer)
        let expected = buffer.floatChannelData!
        let kernel = AudioKernel()
        try kernel.load(plan["clips"] as! [[String:Any]],project:p)
        kernel.play(at:0)
        var left = [Float](repeating:0,count:256)
        var right = left
        var maximum:Float = 0
        var peak:Float = 0
        for base in stride(from:0,to:Int(reference.length),by:256) {
            let count = min(256,Int(reference.length)-base)
            left.withUnsafeMutableBufferPointer { l in right.withUnsafeMutableBufferPointer { r in kernel.render(frames:count,left:l.baseAddress!,right:r.baseAddress!) } }
            for i in 0..<count { maximum = max(maximum,max(abs(left[i]-expected[0][base+i]),abs(right[i]-expected[1][base+i]))); peak = max(peak,max(abs(left[i]),abs(right[i]))) }
        }
        precondition(maximum < 0.000002 && peak>0.01,"Native/Rust mix mismatch: \(maximum)")
        kernel.play(at:0.21)
        left.withUnsafeMutableBufferPointer { l in right.withUnsafeMutableBufferPointer { r in kernel.render(frames:256,left:l.baseAddress!,right:r.baseAddress!) } }
        for i in 0..<256 {precondition(abs(left[i]-expected[0][10080+i])<0.000002,"Seek drift")}
        var loop = p
        loop["loop"] = ["enabled":true,"start":0,"end":2]
        kernel.update(loop)
        let bpm = (p["bpm"] as! NSNumber).doubleValue
        let end = Int((2*60/bpm*48000).rounded())
        kernel.play(at:Double(end-100)/48000)
        left.withUnsafeMutableBufferPointer { l in right.withUnsafeMutableBufferPointer { r in kernel.render(frames:256,left:l.baseAddress!,right:r.baseAddress!) } }
        for i in 0..<256 {let source = (end-100+i)%end;precondition(abs(left[i]-expected[0][source])<0.000002,"Loop discontinuity at \(i)")}
        var muted = p
        muted["lanes"] = (p["lanes"] as! [[String:Any]]).map { item in var row=item;row["muted"]=true;return row }
        kernel.update(muted);kernel.play(at:0)
        left.withUnsafeMutableBufferPointer { l in right.withUnsafeMutableBufferPointer { r in kernel.render(frames:256,left:l.baseAddress!,right:r.baseAddress!) } }
        precondition(left.allSatisfy{$0==0} && right.allSatisfy{$0==0},"Mute leaked audio")
        kernel.update(muted,metronome:true);kernel.play(at:0)
        left.withUnsafeMutableBufferPointer { l in right.withUnsafeMutableBufferPointer { r in kernel.render(frames:256,left:l.baseAddress!,right:r.baseAddress!) } }
        precondition(left.contains{abs($0)>0.001},"Metronome silent")
        kernel.stop();precondition(!kernel.snapshot().playing)
        if args.contains("--live") {
            let live = NativeAudio();try live.kernel.load(plan["clips"] as! [[String:Any]],project:p);try live.start(at:0)
            Thread.sleep(forTimeInterval:0.3)
            let snapshot = live.kernel.snapshot()
            precondition(snapshot.playing && snapshot.time>0.1 && max(snapshot.left,snapshot.right)>0.001,"Native audio device did not advance")
            live.stop()
        }
        print("{\"passed\":true,\"native_rust_max_error\":\(maximum),\"checks\":[\"sample parity\",\"seek\",\"sample accurate loop\",\"mute\",\"metronome\",\"stop\"]}")
    }
}
