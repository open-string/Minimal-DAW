import Foundation
import AVFoundation
import VSTBridge

struct MeterSnapshot {
    let time: Double
    let playing: Bool
    var ended: Bool = false
    let left: Float
    let right: Float
    let lanes: [String: Float]
}

final class PCMClip: @unchecked Sendable {
    let id: String
    let lane: String
    let start: Int64
    let frames: Int64
    private let storage: NSData
    let samples: UnsafePointer<Float>
    init(_ plan: [String: Any]) throws {
        id = plan["id"] as? String ?? ""
        lane = plan["lane"] as? String ?? ""
        start = Int64((((plan["at"] as? NSNumber)?.doubleValue ?? 0) * 48000).rounded())
        let url = URL(fileURLWithPath: plan["file"] as? String ?? "")
        storage = try NSData(contentsOf: url, options: .mappedIfSafe)
        let b = storage.bytes.assumingMemoryBound(to: UInt8.self)
        func word(_ i: Int) -> Int { Int(b[i]) | Int(b[i+1]) << 8 | Int(b[i+2]) << 16 | Int(b[i+3]) << 24 }
        var at = 12
        var offset = 0
        var size = 0
        guard storage.length >= 44 else { throw Self.invalid() }
        while at + 8 <= storage.length {
            let n = word(at + 4)
            guard n >= 0, n <= storage.length - at - 8 else { throw Self.invalid() }
            if b[at] == 100 && b[at+1] == 97 && b[at+2] == 116 && b[at+3] == 97 { offset = at + 8; size = n; break }
            at += 8 + n + n % 2
        }
        guard offset > 0, size % 8 == 0, offset % 4 == 0 else { throw Self.invalid() }
        let file = try AVAudioFile(forReading: url)
        guard file.processingFormat.sampleRate == 48000, file.processingFormat.channelCount == 2, file.fileFormat.commonFormat == .pcmFormatFloat32 else { throw Self.invalid() }
        frames = Int64(size / 8)
        samples = storage.bytes.advanced(by: offset).assumingMemoryBound(to: Float.self)
    }
    private static func invalid() -> NSError { NSError(domain: "SoundFrames", code: 1, userInfo: [NSLocalizedDescriptionKey: L("音频缓存格式不正确，请重新准备声音。", "The audio cache format is invalid. Prepare the sound again.")] ) }
}

struct ScheduledMIDI: Equatable {
    let frame: Int64
    let end: Int64
    let key: Int32
    let channel: Int32
    let velocity: Float
    let id: Int32
}
final class RenderLane {
    let id: String
    /// Every plugin of the chain, bypassed ones included, so a bypass toggle never reloads a plugin.
    let plugins: [VSTPlugin]
    var bypass: Set<String>
    let left=UnsafeMutablePointer<Float>.allocate(capacity:256)
    let right=UnsafeMutablePointer<Float>.allocate(capacity:256)
    var notes: [ScheduledMIDI]=[]
    var events: [SFVSTEvent]=[]
    var active: [Int32:ScheduledMIDI]=[:]
    /// Live notes (audition while the timeline runs) and note-offs owed after a reload, played in the next block.
    var pending: [SFVSTEvent]=[]
    var liveHeld: Set<Int32>=[]
    var noteIndex=0
    var chase=true
    var gains:(Float,Float)=(1,1)
    var failure:String?
    var peak:Float=0
    /// Plugin delay compensation: the chain's reported latency in frames. Clips and MIDI are read
    /// this far ahead of the transport so the chain's delayed output lines up with the other lanes.
    var lead:Int64=0
    var activePlugins:[VSTPlugin] { plugins.filter { !bypass.contains($0.id) } }
    /// A lane whose active instrument is a plugin renders its MIDI itself; otherwise it plays the prepared clips.
    var isInstrument: Bool { activePlugins.contains { $0.instrument } }
    func refreshLead() { lead=activePlugins.reduce(0){$0+Int64(max(0,$1.latency))} }
    init(id:String,plugins:[VSTPlugin],bypass:Set<String>=[]) { self.id=id; self.plugins=plugins; self.bypass=bypass; left.initialize(repeating:0,count:256); right.initialize(repeating:0,count:256); events.reserveCapacity(20480); active.reserveCapacity(512) }
    deinit { left.deallocate(); right.deallocate() }
    func position(_ frame:Int64) {
        chase=true
        var lo=0,hi=notes.count
        while lo<hi { let mid=(lo+hi)/2; if notes[mid].frame<frame { lo=mid+1 } else { hi=mid } }; noteIndex=lo
    }
    static func liveID(_ key:Int32,_ channel:Int32)->Int32 { 1_000_000_000+channel*128+key }
    func live(key:Int32,on:Bool,velocity:Float,channel:Int32) {
        let id=RenderLane.liveID(key,channel)
        if on { if liveHeld.contains(id) { pending.append(SFVSTEvent(offset:0,key:key,channel:channel,on:0,noteID:id,velocity:0)) }; liveHeld.insert(id) } else { liveHeld.remove(id) }
        if pending.count<4096 { pending.append(SFVSTEvent(offset:0,key:key,channel:channel,on:on ? 1:0,noteID:id,velocity:on ? max(0.01,min(1,velocity)):0)) }
    }
    func livePanic() { for id in liveHeld { pending.append(SFVSTEvent(offset:0,key:(id-1_000_000_000)%128,channel:(id-1_000_000_000)/128,on:0,noteID:id,velocity:0)) }; liveHeld.removeAll() }
    /// Continue from the previous incarnation of this lane after a reload. When its notes and plugin
    /// instances are unchanged the voices simply carry on; otherwise the notes it still held are
    /// released and the new notes are chased from the transport position, so nothing sticks.
    func inherit(_ old:RenderLane,at frame:Int64) {
        liveHeld=old.liveHeld; old.liveHeld.removeAll()
        pending.append(contentsOf:old.pending); old.pending.removeAll()
        let sameChain=plugins.count==old.plugins.count && zip(plugins,old.plugins).allSatisfy { $0 === $1 }
        if sameChain && notes==old.notes {
            active=old.active; noteIndex=old.noteIndex; chase=old.chase
            return
        }
        for n in old.active.values { pending.append(SFVSTEvent(offset:0,key:n.key,channel:n.channel,on:0,noteID:n.id,velocity:0)) }
        position(frame)
    }
    func midi(_ frame:Int64,count:Int,playing:Bool) {
        events.removeAll(keepingCapacity:true)
        events.append(contentsOf:pending); pending.removeAll(keepingCapacity:true)
        func event(_ n:ScheduledMIDI,_ on:Bool,_ offset:Int64) -> SFVSTEvent { SFVSTEvent(offset:Int32(offset),key:n.key,channel:n.channel,on:on ? 1:0,noteID:n.id,velocity:n.velocity) }
        if chase || !playing {
            for n in active.values { events.append(event(n,false,0)) }; active.removeAll(keepingCapacity:true)
            if playing { for n in notes.prefix(noteIndex) where n.end>frame { events.append(event(n,true,0)); active[n.id]=n } }
            chase=false
        }
        if playing {
            while noteIndex<notes.count && notes[noteIndex].frame<frame+Int64(count) {
                let n=notes[noteIndex]; noteIndex+=1
                if n.end>frame { events.append(event(n,true,max(0,n.frame-frame))); active[n.id]=n }
            }
            for n in active.values where n.end<frame+Int64(count) { events.append(event(n,false,max(0,n.end-frame))) }
            active=active.filter{$0.value.end>=frame+Int64(count)}
        }
        events.sort { $0.offset == $1.offset ? $0.on < $1.on : $0.offset < $1.offset }
    }
    /// One block of this lane: prepared clips (unless a plugin instrument renders the MIDI), then the active chain.
    func renderBlock(clips:[PCMClip],cursor:Int64,count:Int,running:Bool,bpm:Double) {
        let at=cursor+lead
        left.update(repeating:0,count:count); right.update(repeating:0,count:count)
        if running && !isInstrument {
            for c in clips where c.lane==id {
                let from=max(0,Int(c.start-at)),to=min(count,Int(c.start+c.frames-at))
                if from>=to {continue}
                for f in from..<to {let s=Int(at+Int64(f)-c.start)*2; left[f]+=c.samples[s]; right[f]+=c.samples[s+1]}
            }
        }
        let chain=activePlugins
        if !chain.isEmpty || !pending.isEmpty || !active.isEmpty {
            midi(at,count:count,playing:running)
            if events.count>20480 { failure=L("同时发生的 MIDI 事件过多。", "Too many simultaneous MIDI events.") }
            for plugin in chain {
                let status=events.withUnsafeBufferPointer { sfvst_process(plugin.handle,left,right,Int32(count),cursor,bpm,running ? 1:0,$0.baseAddress,Int32($0.count)) }
                if status != 0 { failure=L("\(plugin.name)：插件处理失败（\(status)），请重新加载或旁通。", "\(plugin.name): plugin processing failed (\(status)). Reload or bypass it."); left.update(repeating:0,count:count); right.update(repeating:0,count:count) }
            }
        }
        // Lane output is heard whether or not the transport runs: live notes and plugin tails keep
        // sounding while stopped; only clips and scheduled notes are gated by `running`.
        var p:Float=0
        for f in 0..<count {
            left[f] *= gains.0; right[f] *= gains.1
            p=max(p,max(abs(left[f]),abs(right[f])))
        }
        peak=p
    }
}

/// A single 48 kHz sample clock and lane pipeline for live playback and offline VST3 mixdown.
final class AudioKernel: @unchecked Sendable {
    private let lock=NSRecursiveLock()
    private var clips:[PCMClip]=[]
    private var rows:[RenderLane]=[]
    private var masterPlugins:[VSTPlugin]=[]
    private var masterBypass:Set<String>=[]
    private var cursor:Int64=0
    private var end:Int64=0
    private var running=false
    private var looping=false
    private var loopStart:Int64=0
    private var loopEnd:Int64=0
    private var bpm=120.0
    private var master:Float=1
    private var clickEnabled=false
    private var leftPeak:Float=0
    private var rightPeak:Float=0
    private var peaks:[String:Float]=[:]
    private var failure:String?
    private var reachedEnd=false
    private var lastLoad:[String:Any]=[:]
    /// Lanes render on a thread pool (each plugin instance stays on one thread per block); SOUNDFRAMES_RENDER_THREADS=1 disables it.
    var parallel = (ProcessInfo.processInfo.environment["SOUNDFRAMES_RENDER_THREADS"] ?? "") != "1"
    var stemReceiver: ((String,UnsafePointer<Float>,UnsafePointer<Float>,Int)->Void)?
    /// Load clips and lanes. Plugin instances whose id, bundle, class and saved state are unchanged are
    /// reused (a bypass toggle or a note edit never reloads a synth). With `keepTransport` the cursor and
    /// play state survive, the held notes of the previous lanes are released, and playback continues.
    func load(_ plan:[[String:Any]],project:[String:Any],offline:Bool=false,keepTransport:Bool=false) throws {
        let mapped=try plan.map(PCMClip.init)
        let configs=project["lanes"] as? [[String:Any]] ?? []
        let previous=plugins()
        func makeChain(_ config:[String:Any]) throws -> ([VSTPlugin],Set<String>) {
            var bypass:Set<String>=[]
            let chain=try (config["plugins"] as? [[String:Any]] ?? []).map {p -> VSTPlugin in
                let id=p["id"] as? String ?? ""
                if p["bypass"] as? Bool == true { bypass.insert(id) }
                if let existing=previous.first(where:{$0.id == id && $0.matches(p)}) {return existing}
                return try VSTPlugin(p,offline:offline)
            }
            return (chain,bypass)
        }
        let (nextMaster,nextMasterBypass)=try makeChain(project["master"] as? [String:Any] ?? [:])
        guard !nextMaster.contains(where:{$0.instrument}) else {throw pluginError(L("主输出只能加载效果器。", "Only effects can be loaded on the master output."))}
        var next:[RenderLane]=[]
        for config in configs {
            let id=config["id"] as? String ?? ""
            let (chain,bypass)=try makeChain(config)
            let lane=RenderLane(id:id,plugins:chain,bypass:bypass)
            if !chain.isEmpty {
                var noteID:Int32=0
                func num(_ v:Any?,_ d:Double=0)->Double { (v as? NSNumber)?.doubleValue ?? d }
                for r in project["regions"] as? [[String:Any]] ?? [] where r["lane"] as? String == id && r["type"] as? String == "midi" {
                    let at=num(r["at"]), duration=num(r["dur"]), offset=num(r["offset"]), source=max(0.01,num(r["source_duration"],1)), isLoop=r["loop"] as? Bool == true
                    let repeats=isLoop ? Int(ceil((offset+duration)/source))+1 : 1
                    for cycle in 0..<repeats {
                        for n in r["notes"] as? [[String:Any]] ?? [] {
                            let start=num(n["at"])+Double(cycle)*source-offset
                            let finish=min(duration,start+num(n["dur"]))
                            if start>=duration || finish<=0 { continue }
                            let begin=max(0,start)
                            let frame=Int64(((at+begin)*48000).rounded()), stop=Int64(((at+finish)*48000).rounded())
                            if stop<=frame { continue }
                            // MIDI region level scales note velocity; lane gain remains an audio fader.
                            let velocity=min(1,max(1.0/127,num(n["velocity"],96)/127*pow(10,num(r["gain"])/20)))
                            lane.notes.append(ScheduledMIDI(frame:frame,end:stop,key:Int32(num(n["key"],60)),channel:Int32(num(n["channel"])),velocity:Float(velocity),id:noteID)); noteID+=1
                            if noteID>2_000_000 { throw pluginError(L("MIDI 循环产生的音符过多，请缩短项目。", "The MIDI loop creates too many notes. Shorten the project.")) }
                        }
                    }
                }
                lane.notes.sort{$0.frame<$1.frame}
            }
            lane.refreshLead()
            next.append(lane)
        }
        var old:[RenderLane]=[]
        lock.lock()
        old=rows
        rows=next; masterPlugins=nextMaster; masterBypass=nextMasterBypass; clips=mapped; failure=nil
        if !keepTransport { cursor=0; running=false; reachedEnd=false }
        update(project)
        lastLoad=project
        if keepTransport { for lane in next { lane.refreshLead(); if let before=old.first(where:{$0.id==lane.id}) { lane.inherit(before,at:cursor+lane.lead) } else { lane.position(cursor+lane.lead) } } }
        lock.unlock()
        old.removeAll()   // old lanes (and plugins nobody reused) are released outside the audio lock
    }
    func plugins()->[VSTPlugin] { lock.lock(); defer{lock.unlock()}; return rows.flatMap{$0.plugins}+masterPlugins }
    private var activeMaster:[VSTPlugin] { masterPlugins.filter { !masterBypass.contains($0.id) } }
    /// Latency of the master insert chain in frames (not compensated inside the kernel: offline
    /// renders drop it from the front of the mix, live playback simply hears it later).
    func masterLatency()->Int { lock.lock(); defer{lock.unlock()}; return activeMaster.reduce(0){$0+max(0,$1.latency)} }
    func failureMessage()->String? { lock.lock(); defer{lock.unlock()}; return failure }
    func clearFailure() { lock.lock(); defer{lock.unlock()}; failure=nil }
    /// Mixer values (gain, pan, mute, solo, master gain, loop, tempo, length) from a project — or a
    /// slim project carrying only those fields — applied live.
    func update(_ p:[String:Any],metronome:Bool?=nil) {
        lock.lock(); defer{lock.unlock()}
        func n(_ v:Any?,_ d:Double=0)->Double { (v as? NSNumber)?.doubleValue ?? d }
        let configs=p["lanes"] as? [[String:Any]] ?? []
        let hasSolo=configs.contains{$0["solo"] as? Bool == true}
        for row in rows {
            guard let c=configs.first(where:{$0["id"] as? String == row.id}) else { row.gains=(0,0); continue }
            let audible=c["muted"] as? Bool != true && (!hasSolo || c["solo"] as? Bool == true)
            let gain=audible ? Float(pow(10,n(c["gain"])/20)) : 0, pan=n(c["pan"])
            row.gains=(gain*Float(1-max(0,pan)),gain*Float(1+min(0,pan)))
        }
        if p["bpm"] != nil { bpm=max(1,n(p["bpm"],120)) }
        if p["bars"] != nil || p["bpm"] != nil { end=Int64((n(p["bars"],Double(end)/48000/4*bpm/60)*4*60/bpm*48000).rounded()) }
        if let range=p["loop"] as? [String:Any] {
            looping=range["enabled"] as? Bool == true
            loopStart=Int64((n(range["start"])*60/bpm*48000).rounded()); loopEnd=Int64((n(range["end"],16)*60/bpm*48000).rounded())
        }
        if let m=p["master"] as? [String:Any] { master=Float(pow(10,n(m["gain"],-3)/20)) }
        if let metronome { clickEnabled=metronome }
    }
    func setMetronome(_ on:Bool) { lock.lock(); defer{lock.unlock()}; clickEnabled=on }
    /// Bypass or re-enable one plugin in place: no reload, effective from the next block.
    @discardableResult func setBypass(_ pluginID:String,_ value:Bool)->Bool {
        lock.lock(); defer{lock.unlock()}
        if masterPlugins.contains(where:{$0.id==pluginID}) { if value { masterBypass.insert(pluginID) } else { masterBypass.remove(pluginID) }; return true }
        for row in rows where row.plugins.contains(where:{$0.id==pluginID}) {
            if value { row.bypass.insert(pluginID) } else { row.bypass.remove(pluginID) }
            row.refreshLead(); row.position(cursor+row.lead)
            return true
        }
        return false
    }
    func liveNote(lane:String,key:Int32,on:Bool,velocity:Float,channel:Int32)->Bool {
        lock.lock(); defer{lock.unlock()}
        guard let row=rows.first(where:{$0.id==lane}) else { return false }
        row.live(key:max(0,min(127,key)),on:on,velocity:velocity,channel:max(0,min(15,channel)))
        return true
    }
    func livePanic(lane:String?=nil) { lock.lock(); defer{lock.unlock()}; for row in rows where lane==nil || row.id==lane { row.livePanic() } }
    func play(at seconds:Double) { lock.lock(); defer{lock.unlock()}; reachedEnd=false; cursor=Int64((max(0,seconds)*48000).rounded()); if cursor>=end {cursor=0}; if looping && cursor>=loopEnd {cursor=loopStart}; for row in rows {row.refreshLead(); row.position(cursor+row.lead)}; running=true }
    func stop() { lock.lock(); defer{lock.unlock()}; running=false; reachedEnd=false; leftPeak=0; rightPeak=0; for row in rows { row.chase=true }; peaks=[:]; }
    func seek(_ seconds:Double) { lock.lock(); defer{lock.unlock()}; cursor=min(end,max(0,Int64((seconds*48000).rounded()))); for row in rows { row.position(cursor+row.lead) } }
    func snapshot()->MeterSnapshot { lock.lock(); defer{lock.unlock()}; return MeterSnapshot(time:Double(cursor)/48000,playing:running,ended:reachedEnd,left:leftPeak,right:rightPeak,lanes:peaks) }
    func render(frames:Int,left:UnsafeMutablePointer<Float>,right:UnsafeMutablePointer<Float>) {
        lock.lock(); defer{lock.unlock()}
        leftPeak=0; rightPeak=0; for row in rows {peaks[row.id]=0; row.refreshLead()}
        var base=0
        while base<frames {
            if looping && cursor>=loopEnd && running { cursor=loopStart; for row in rows {row.position(cursor+row.lead)} }
            if cursor>=end && running {running=false; reachedEnd=true}
            var count=min(256,frames-base)
            if running {count=min(count,Int((looping ? min(loopEnd,end):end)-cursor))}
            if count<=0 {running=false; reachedEnd=true; count=min(256,frames-base)}
            for f in 0..<count {left[base+f]=0; right[base+f]=0}
            let clips=self.clips, cursorNow=self.cursor, runningNow=self.running, tempo=self.bpm, rows=self.rows
            if parallel && rows.count>1 {
                DispatchQueue.concurrentPerform(iterations:rows.count) { i in rows[i].renderBlock(clips:clips,cursor:cursorNow,count:count,running:runningNow,bpm:tempo) }
            } else {
                for row in rows { row.renderBlock(clips:clips,cursor:cursorNow,count:count,running:runningNow,bpm:tempo) }
            }
            for row in rows {
                if let f=row.failure { failure=f; running=false; row.failure=nil }
                for f in 0..<count { left[base+f]+=row.left[f]; right[base+f]+=row.right[f] }
                peaks[row.id]=max(peaks[row.id] ?? 0,row.peak)
                stemReceiver?(row.id,UnsafePointer(row.left),UnsafePointer(row.right),count)
            }
            // Stems have already been captured. The master insert chain processes the summed bus,
            // before its output fader; the monitoring click stays outside the effects.
            for plugin in activeMaster {
                let status=sfvst_process(plugin.handle,left.advanced(by:base),right.advanced(by:base),Int32(count),cursor,bpm,running ? 1:0,nil,0)
                if status != 0 {failure=L("\(plugin.name)：主输出插件处理失败（\(status)），请重新加载或旁通。", "\(plugin.name): master plugin processing failed (\(status)). Reload or bypass it.");running=false}
            }
            for f in 0..<count {
                if running && clickEnabled {
                    let beat=Double(cursor+Int64(f))/48000*bpm/60,phase=(beat-floor(beat))*60/bpm
                    if phase<0.035 {let hz=Int(beat)%4==0 ? 1500.0:1000.0; let click=Float(sin(phase*hz*2 * .pi)*exp(-phase*110)*0.16); left[base+f]+=click; right[base+f]+=click}
                }
                left[base+f]*=master; right[base+f]*=master
                leftPeak=max(leftPeak,abs(left[base+f])); rightPeak=max(rightPeak,abs(right[base+f]))
            }
            if running {cursor+=Int64(count)}
            base+=count
        }
    }
}

@MainActor final class NativeAudio {
    let kernel = AudioKernel()
    private let engine = AVAudioEngine()
    private var source: AVAudioSourceNode?
    func prepareEngine() throws {
        if source == nil {
            let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
            let kernel = kernel
            let node = AVAudioSourceNode(format: format) { _, _, count, buffers in
                let list = UnsafeMutableAudioBufferListPointer(buffers)
                guard list.count >= 2, let left = list[0].mData?.assumingMemoryBound(to: Float.self), let right = list[1].mData?.assumingMemoryBound(to: Float.self) else { return -1 }
                kernel.render(frames: Int(count), left: left, right: right)
                return noErr
            }
            engine.attach(node); engine.connect(node, to: engine.mainMixerNode, format: format); source = node
        }
        if !engine.isRunning { engine.prepare(); try engine.start() }
    }
    func start(at seconds: Double) throws { try prepareEngine(); kernel.play(at: seconds) }
    func stop() { kernel.stop() }
}
