import Foundation
import AppKit
import AVFoundation
import VSTBridge

// soundframes-host: isolated VST3 scanning, offline rendering with the shared AudioKernel,
// and (for the web app) a standalone plugin editor window that returns the edited state.
let args=CommandLine.arguments
func option(_ key:String)->String? { guard let i=args.firstIndex(of:key),i+1<args.count else{return nil}; return args[i+1] }
func read(_ path:String) throws -> [String:Any] { try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:path))) as? [String:Any] ?? [:] }
func write(_ value:Any,to path:String) throws { try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]).write(to:URL(fileURLWithPath:path),options:.atomic) }
if args.contains("--capabilities") {
    print("{\"scan\":true,\"render\":true,\"editor\":true,\"editorReady\":true,\"live\":true,\"chain\":true,\"state\":true,\"play\":true,\"parameters\":true,\"probe\":true,\"version\":\"0.9.0\"}")
    exit(0)
}

/// `--live <plugin.json>`: keep one VST3 instrument (or effect) running on the default output device
/// and feed it note events read as JSON lines from stdin, so the web studio can audition a track's
/// plugin while the browser plays through frozen stems. Protocol (one JSON object per line):
///   {"note":60,"on":true,"velocity":0.8,"channel":0}   note on/off (velocity 0..1)
///   {"panic":true}                                       release every held note
///   {"quit":true}                                        stop (EOF does the same)
/// Prints `soundframes-live-ready` once audio is running. `--capture <file.wav>` also records the
/// rendered audio (float32 stereo) until quit, which is how the tests verify this path.
/// The engine's three built-in voices (core/src/midi.rs `freeze_notes`), mirrored natively so a track
/// without a VST3 instrument can still be auditioned through its effect chain.
final class BuiltinVoice {
    private struct Note { var key: Int32; var velocity: Double; var age: Double; var released: Double? }
    private var notes: [Note] = []
    private let instrument: String
    private let sr = 48000.0
    init(instrument: String) { self.instrument = instrument }
    func noteOn(_ key: Int32, velocity: Float) {
        for i in notes.indices where notes[i].key == key && notes[i].released == nil { notes[i].released = 0 }
        if notes.count < 64 { notes.append(Note(key: key, velocity: Double(max(0.01, min(1, velocity))), age: 0, released: nil)) }
    }
    func noteOff(_ key: Int32) { for i in notes.indices where notes[i].key == key && notes[i].released == nil { notes[i].released = 0 } }
    func allOff() { for i in notes.indices where notes[i].released == nil { notes[i].released = 0 } }
    func render(frames: Int, left: UnsafeMutablePointer<Float>, right: UnsafeMutablePointer<Float>) {
        if notes.isEmpty { return }
        let attack = instrument == "warm-pad" ? 0.12 : 0.008
        let decay = instrument == "warm-pad" ? 0.22 : instrument == "round-bass" ? 0.9 : 1.8
        for f in 0..<frames {
            var l = 0.0, r = 0.0
            let step = Double(f) / sr
            for n in notes {
                let dt = n.age + step
                let freq = 440 * pow(2, (Double(n.key) - 69) / 12)
                var release = 1.0
                if let off = n.released { let t = off + step; release = max(0, (0.2 - t) / 0.2); release *= release }
                let env = min(dt / attack, 1) * exp(-dt * decay) * release * pow(n.velocity, 1.5) * 0.18
                let phase = 2 * Double.pi * freq * dt
                let value: Double
                switch instrument {
                case "round-bass": value = sin(phase) + 0.12 * sin(phase * 2)
                case "warm-pad": value = sin(phase) * 0.7 + sin(phase * 1.003) * 0.3 + sin(phase * 2) * 0.15
                default: value = sin(phase) + 0.28 * sin(phase * 2) + 0.10 * sin(phase * 3)
                }
                let pan = (Double(n.key) - 60) / 80
                l += value * env * min(1.4, max(0.6, 1 - pan)); r += value * env * min(1.4, max(0.6, 1 + pan))
            }
            left[f] += Float(tanh(l)); right[f] += Float(tanh(r))
        }
        let advance = Double(frames) / sr
        for i in notes.indices { notes[i].age += advance; if let off = notes[i].released { notes[i].released = off + advance } }
        notes.removeAll { ($0.released ?? -1) > 0.2 }
    }
}

/// Runs a track's chain — a VST3 instrument or the built-in voice, then the effects in order — on the
/// default output device with note events from stdin. Used by `--live` and by the audible editor window.
final class LiveHost: @unchecked Sendable {
    private let plugins: [VSTPlugin]
    private let voice: BuiltinVoice?
    private let engine = AVAudioEngine()
    private var source: AVAudioSourceNode?
    private let lock = NSLock()
    private var pending: [SFVSTEvent] = []
    private var held: Set<Int32> = []
    private var position: Int64 = 0
    private let bpm: Double
    private var failure: String?
    private var capture: [Float]?
    init(plugins: [VSTPlugin], builtin: String?, bpm: Double, capture: Bool) {
        self.plugins = plugins; self.bpm = bpm; self.capture = capture ? [] : nil; pending.reserveCapacity(1024)
        voice = plugins.contains { $0.instrument } ? nil : builtin.map { BuiltinVoice(instrument: $0) }
    }
    convenience init(plugin: VSTPlugin, bpm: Double, capture: Bool) { self.init(plugins: [plugin], builtin: nil, bpm: bpm, capture: capture) }
    var hasSource: Bool { voice != nil || plugins.contains { $0.instrument } }
    func note(_ key: Int32, on: Bool, velocity: Float, channel: Int32) {
        lock.lock(); defer { lock.unlock() }
        let k = max(0, min(127, key))
        if on { held.insert(k) } else { held.remove(k) }
        if pending.count < 4096 { pending.append(SFVSTEvent(offset: 0, key: k, channel: max(0, min(15, channel)), on: on ? 1 : 0, noteID: k, velocity: on ? max(0.01, min(1, velocity)) : 0)) }
    }
    func panic() {
        lock.lock(); defer { lock.unlock() }
        for k in held { pending.append(SFVSTEvent(offset: 0, key: k, channel: 0, on: 0, noteID: k, velocity: 0)) }
        held.removeAll()
    }
    func failureMessage() -> String? { lock.lock(); defer { lock.unlock() }; return failure }
    func start() throws {
        let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
        let node = AVAudioSourceNode(format: format) { [self] _, _, count, buffers in
            let list = UnsafeMutableAudioBufferListPointer(buffers)
            guard list.count >= 2, let left = list[0].mData?.assumingMemoryBound(to: Float.self), let right = list[1].mData?.assumingMemoryBound(to: Float.self) else { return -1 }
            render(frames: Int(count), left: left, right: right)
            return noErr
        }
        engine.attach(node); engine.connect(node, to: engine.mainMixerNode, format: format); source = node
        engine.prepare(); try engine.start()
    }
    private func render(frames: Int, left: UnsafeMutablePointer<Float>, right: UnsafeMutablePointer<Float>) {
        lock.lock(); defer { lock.unlock() }
        var events = pending; pending.removeAll(keepingCapacity: true)
        var base = 0
        while base < frames {
            let count = min(256, frames - base)
            for f in 0..<count { left[base + f] = 0; right[base + f] = 0 }
            if let voice {
                for e in events { if e.on != 0 { voice.noteOn(e.key, velocity: e.velocity) } else { voice.noteOff(e.key) } }
                voice.render(frames: count, left: left.advanced(by: base), right: right.advanced(by: base))
            }
            for plugin in plugins {
                // Note events go to instruments; effects just process what is already in the buffers.
                let notes: [SFVSTEvent] = plugin.instrument ? events : []
                let status = notes.withUnsafeBufferPointer { sfvst_process(plugin.handle, left.advanced(by: base), right.advanced(by: base), Int32(count), position, bpm, 0, $0.baseAddress, Int32($0.count)) }
                if status != 0 { failure = L("\(plugin.name)：插件处理失败（\(status)）", "\(plugin.name): plugin processing failed (\(status))"); for f in 0..<count { left[base + f] = 0; right[base + f] = 0 } }
            }
            events.removeAll(keepingCapacity: true)
            position += Int64(count); base += count
        }
        if capture != nil { for f in 0..<frames { capture!.append(left[f]); capture!.append(right[f]) } }
    }
    func stop() { engine.stop() }
    func writeCapture(to path: String) throws {
        lock.lock(); let samples = capture ?? []; lock.unlock()
        let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
        let file = try AVAudioFile(forWriting: URL(fileURLWithPath: path), settings: format.settings)
        let frames = samples.count / 2
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(max(1, frames)))!
        buffer.frameLength = AVAudioFrameCount(frames)
        for f in 0..<frames { buffer.floatChannelData![0][f] = samples[f * 2]; buffer.floatChannelData![1][f] = samples[f * 2 + 1] }
        try file.write(from: buffer)
    }
}

/// A config is either one plugin ({path,cid,state,…}) or a track chain ({plugins:[…], builtin:"soft-keys",
/// id:<plugin to open>}). Instruments come first in the chain; `builtin` names the engine voice to use
/// when the chain has no VST3 instrument.
func chainConfig(_ config:[String:Any]) throws -> (plugins:[VSTPlugin], builtin:String?) {
    let list=(config["plugins"] as? [[String:Any]]) ?? (config["path"] != nil ? [config] : [])
    guard !list.isEmpty else { throw pluginError(L("配置里没有插件", "The configuration contains no plugins")) }
    let plugins=try list.map { try VSTPlugin($0,offline:false) }
    return (plugins, plugins.contains { $0.instrument } ? nil : config["builtin"] as? String)
}
let application=NSApplication.shared
application.setActivationPolicy(.prohibited)

/// `--play <config.json>`: the timeline itself, in real time, on the default output device — the same
/// AudioKernel the export uses, so plugins, delay compensation, loop and mix behave exactly as offline.
/// Commands arrive as JSON lines on stdin, events leave as JSON lines on stdout:
///   {"cmd":"load","project":<file>,"plan":<file>}   (re)load lanes; unchanged plugins are kept, playback continues
///   {"cmd":"play","at":1.5} · {"cmd":"pause"} · {"cmd":"stop"} · {"cmd":"seek","at":0}
///   {"cmd":"update","project":{lanes:[{id,gain,pan,muted,solo}],master:{gain},loop,bpm,bars}}   live mix
///   {"cmd":"bypass","plugin":"p…","value":true} · {"cmd":"metronome","on":true}
///   {"cmd":"note","lane":"m1","key":60,"on":true,"velocity":0.8,"channel":0} · {"cmd":"panic","lane":"m1"}
///   {"cmd":"quit"}
/// Events: ready · loaded · position (seconds, playing, peaks, cpu) · ended · error · bypass.
/// `--capture <file.wav>` also records everything rendered (tests).
final class PlayerHost: @unchecked Sendable {
    let kernel=AudioKernel()
    private let engine=AVAudioEngine()
    private var source:AVAudioSourceNode?
    private let lock=NSLock()
    private var capture:[Float]?
    private var load=0.0
    init(capture:Bool) { self.capture=capture ? [] : nil }
    func start() throws {
        let format=AVAudioFormat(standardFormatWithSampleRate:48000,channels:2)!
        let node=AVAudioSourceNode(format:format) { [self] _,_,count,buffers in
            let list=UnsafeMutableAudioBufferListPointer(buffers)
            guard list.count>=2, let left=list[0].mData?.assumingMemoryBound(to:Float.self), let right=list[1].mData?.assumingMemoryBound(to:Float.self) else { return -1 }
            let began=DispatchTime.now().uptimeNanoseconds
            kernel.render(frames:Int(count),left:left,right:right)
            let spent=Double(DispatchTime.now().uptimeNanoseconds-began)/1e9, budget=Double(count)/48000
            lock.lock()
            load=load*0.9+min(4,spent/budget)*0.1
            if capture != nil { for f in 0..<Int(count) { capture!.append(left[f]); capture!.append(right[f]) } }
            lock.unlock()
            return noErr
        }
        engine.attach(node); engine.connect(node,to:engine.mainMixerNode,format:format); source=node
        engine.prepare(); try engine.start()
    }
    var cpu:Double { lock.lock(); defer{lock.unlock()}; return load }
    func stop() { engine.stop() }
    func writeCapture(to path:String) throws {
        lock.lock(); let samples=capture ?? []; lock.unlock()
        let format=AVAudioFormat(standardFormatWithSampleRate:48000,channels:2)!
        let file=try AVAudioFile(forWriting:URL(fileURLWithPath:path),settings:format.settings)
        let frames=samples.count/2
        let buffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(max(1,frames)))!
        buffer.frameLength=AVAudioFrameCount(frames)
        for f in 0..<frames { buffer.floatChannelData![0][f]=samples[f*2]; buffer.floatChannelData![1][f]=samples[f*2+1] }
        try file.write(from:buffer)
    }
}
if let configPath=option("--play") {
    let outLock=NSLock()
    func emit(_ value:[String:Any]) {
        guard let data=try? JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]) else { return }
        outLock.lock(); FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data("\n".utf8)); outLock.unlock()
    }
    do {
        let config=(try? read(configPath)) ?? [:]
        let capturePath=option("--capture") ?? config["capture"] as? String
        let player=PlayerHost(capture:capturePath != nil)
        let control=DispatchQueue(label:"soundframes.player.control")
        func loadFiles(_ projectPath:String,_ planPath:String) {
            let began=Date()
            do {
                let project=try read(projectPath), plan=try read(planPath)
                try player.kernel.load(plan["clips"] as? [[String:Any]] ?? [],project:project,offline:false,keepTransport:true)
                let plugins=player.kernel.plugins()
                emit(["event":"loaded","ok":true,"lanes":(project["lanes"] as? [Any])?.count ?? 0,"plugins":plugins.count,"latency":player.kernel.masterLatency(),"ms":Int(Date().timeIntervalSince(began)*1000)])
            } catch { emit(["event":"loaded","ok":false,"error":error.localizedDescription]) }
        }
        if let projectPath=config["project"] as? String, let planPath=config["plan"] as? String { loadFiles(projectPath,planPath) }
        try player.start()
        FileHandle.standardOutput.write(Data("soundframes-play-ready\n".utf8))
        emit(["event":"ready","version":"0.8.0"])
        let done=DispatchSemaphore(value:0)
        var reason="eof"
        Thread {
            while let line=readLine(strippingNewline:true) {
                guard let data=line.data(using:.utf8), let msg=try? JSONSerialization.jsonObject(with:data) as? [String:Any], let cmd=msg["cmd"] as? String else { continue }
                if cmd=="quit" { reason="quit"; break }
                control.async {
                    let k=player.kernel
                    func num(_ key:String,_ d:Double)->Double { (msg[key] as? NSNumber)?.doubleValue ?? d }
                    switch cmd {
                    case "load": if let p=msg["project"] as? String, let q=msg["plan"] as? String { loadFiles(p,q) }
                    case "play": k.clearFailure(); if let at=msg["at"] as? NSNumber { k.play(at:at.doubleValue) } else { k.play(at:k.snapshot().time) }
                    case "pause": k.stop()
                    case "stop": k.stop(); k.seek(0)
                    case "seek": k.seek(num("at",0))
                    case "update": if let p=msg["project"] as? [String:Any] { k.update(p) }
                    case "metronome": k.setMetronome(msg["on"] as? Bool ?? false)
                    case "bypass": let ok=k.setBypass(msg["plugin"] as? String ?? "",msg["value"] as? Bool ?? true); emit(["event":"bypass","plugin":msg["plugin"] as? String ?? "","value":msg["value"] as? Bool ?? true,"ok":ok])
                    case "note": let ok=k.liveNote(lane:msg["lane"] as? String ?? "",key:Int32(num("key",60)),on:msg["on"] as? Bool ?? true,velocity:Float(num("velocity",0.8)),channel:Int32(num("channel",0))); if !ok { emit(["event":"note","ok":false,"lane":msg["lane"] as? String ?? ""]) }
                    case "panic": k.livePanic(lane:msg["lane"] as? String)
                    default: emit(["event":"error","message":"unknown command \(cmd)"])
                    }
                }
            }
            done.signal()
        }.start()
        var wasPlaying=false, lastReport=Date.distantPast, lastTime = -1.0
        let deadline=Date().addingTimeInterval(12*60*60)
        while done.wait(timeout:.now()) != .success && Date()<deadline {
            RunLoop.main.run(until:Date().addingTimeInterval(0.02))
            let snap=player.kernel.snapshot()
            let now=Date()
            let audible=max(snap.left,snap.right)>0.0005   // live notes and tails while stopped still move the meters
            if snap.playing != wasPlaying || snap.time != lastTime || audible || now.timeIntervalSince(lastReport)>1 {
                if now.timeIntervalSince(lastReport)>=0.04 || snap.playing != wasPlaying {
                    var lanes:[String:Double]=[:]
                    for (id,peak) in snap.lanes { lanes[id]=Double(peak) }
                    emit(["event":"position","seconds":snap.time,"playing":snap.playing,"peak":[Double(snap.left),Double(snap.right)],"lanes":lanes,"cpu":(player.cpu*1000).rounded()/1000])
                    lastReport=now; lastTime=snap.time
                }
                if wasPlaying && !snap.playing && snap.ended { emit(["event":"ended","seconds":snap.time]) }
                wasPlaying=snap.playing
            }
            if let error=player.kernel.failureMessage() { emit(["event":"error","message":error]); player.kernel.clearFailure() }
        }
        player.stop()
        if let capturePath { try player.writeCapture(to:capturePath) }
        if let path=option("--result") { try? write(["ok":true,"reason":reason],to:path) }
        exit(0)
    } catch {
        emit(["event":"error","message":error.localizedDescription])
        FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8)); exit(2)
    }
}
if let configPath=option("--live") {
    do {
        let config=try read(configPath)
        let (plugins,builtin)=try chainConfig(config)
        let bpm=option("--bpm").flatMap(Double.init) ?? (config["bpm"] as? NSNumber)?.doubleValue ?? 120
        let capturePath=option("--capture")
        let live=LiveHost(plugins:plugins,builtin:builtin,bpm:bpm,capture:capturePath != nil)
        try live.start()
        FileHandle.standardOutput.write(Data("soundframes-live-ready\n".utf8))
        let done=DispatchSemaphore(value:0)
        var reason="eof"
        Thread {
            while let line=readLine(strippingNewline:true) {
                guard let data=line.data(using:.utf8), let msg=try? JSONSerialization.jsonObject(with:data) as? [String:Any] else { continue }
                if msg["quit"] as? Bool == true { reason="quit"; break }
                if msg["panic"] as? Bool == true { live.panic(); continue }
                if let note=(msg["note"] as? NSNumber)?.int32Value {
                    let on=msg["on"] as? Bool ?? true
                    let velocity=(msg["velocity"] as? NSNumber)?.floatValue ?? 0.8
                    let channel=(msg["channel"] as? NSNumber)?.int32Value ?? 0
                    live.note(note,on:on,velocity:velocity,channel:channel)
                }
            }
            done.signal()
        }.start()
        // Keep AppKit's loop alive so the engine and any plugin timers behave as in the editor mode.
        let deadline=Date().addingTimeInterval(12*60*60)
        while done.wait(timeout:.now()) != .success && Date()<deadline {
            RunLoop.main.run(until:Date().addingTimeInterval(0.05))
            if let error=live.failureMessage() { FileHandle.standardError.write(Data((error+"\n").utf8)); break }
        }
        live.stop()
        if let capturePath { try live.writeCapture(to:capturePath) }
        if let path=option("--result") { try? write(["ok":true,"reason":reason],to:path) }
        exit(0)
    } catch {
        FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8)); exit(2)
    }
}
do {
    guard let result=option("--result") else {throw pluginError("--result required")}
    if let path=option("--scan") {
        try write(pluginJSON(sfvst_scan(path)),to:result)
    } else if let configPath=option("--inspect") ?? option("--probe") {
        let config=try read(configPath), plugin=try VSTPlugin(config,offline:true)
        var changes:[[String:Any]]=[]
        if let edits=config["parameterEdits"] as? [[String:Any]], !edits.isEmpty {changes=try plugin.editParameters(edits)}
        // Capture state before playing: transient voices are not an instrument setting.
        var report:[String:Any]=["state":try plugin.state(),"parameters":try plugin.describe(),"changes":changes,"latency_samples":plugin.latency,"sample_rate":48000]
        if option("--probe") != nil {
            guard plugin.instrument else {throw pluginError("SFX probe requires a MIDI instrument")}
            let duration=(config["duration"] as? NSNumber)?.doubleValue ?? 2
            let bpm=(config["bpm"] as? NSNumber)?.doubleValue ?? 120
            guard duration.isFinite && duration>=0.05 && duration<=20 else {throw pluginError("Probe duration must be 0.05-20 seconds")}
            guard bpm.isFinite && bpm>=30 && bpm<=300 else {throw pluginError("Probe tempo must be 30-300 BPM")}
            guard let notes=config["notes"] as? [[String:Any]], notes.count>0 && notes.count<=128 else {throw pluginError("Probe requires 1-128 notes")}
            var events:[(Int,SFVSTEvent)]=[]
            for (n,note) in notes.enumerated() {
                let at=(note["at"] as? NSNumber)?.doubleValue ?? -1, dur=(note["dur"] as? NSNumber)?.doubleValue ?? -1
                let key=(note["key"] as? NSNumber)?.int32Value ?? -1, channel=(note["channel"] as? NSNumber)?.int32Value ?? 0
                let velocity=(note["velocity"] as? NSNumber)?.floatValue ?? 96
                guard at.isFinite && dur.isFinite && at>=0 && dur>0 && at+dur<=duration && key>=0 && key<=127 && channel>=0 && channel<=15 && velocity>=1 && velocity<=127 else {throw pluginError("Invalid probe note or note exceeds duration")}
                events.append((Int((at*48000).rounded()),SFVSTEvent(offset:0,key:key,channel:channel,on:1,noteID:Int32(n),velocity:velocity/127)))
                events.append((Int(((at+dur)*48000).rounded()),SFVSTEvent(offset:0,key:key,channel:channel,on:0,noteID:Int32(n),velocity:0)))
            }
            events.sort { $0.0 == $1.0 ? $0.1.on < $1.1.on : $0.0 < $1.0 }
            let frames=Int((duration*48000).rounded()), delay=plugin.latency
            guard delay>=0 && delay<=480000 else {throw pluginError("Unsupported probe latency")}
            let output=URL(fileURLWithPath:result).deletingLastPathComponent()
            let format=AVAudioFormat(standardFormatWithSampleRate:48000,channels:2)!
            let buffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:256)!
            var wav:AVAudioFile?=try AVAudioFile(forWriting:output.appendingPathComponent("probe.wav"),settings:format.settings)
            let left=buffer.floatChannelData![0], right=buffer.floatChannelData![1]
            var pcm=Data(capacity:frames*8), eventIndex=0, position=0
            while position<frames+delay {
                let count=min(256,frames+delay-position)
                left.initialize(repeating:0,count:count);right.initialize(repeating:0,count:count)
                var block:[SFVSTEvent]=[]
                while eventIndex<events.count && events[eventIndex].0<position+count {var ev=events[eventIndex].1;ev.offset=Int32(max(0,events[eventIndex].0-position));block.append(ev);eventIndex+=1}
                let ok=block.withUnsafeBufferPointer { sfvst_process(plugin.handle,left,right,Int32(count),Int64(position),bpm,1,$0.baseAddress,Int32(block.count)) }
                guard ok == 0 else {throw pluginError("Probe processing failed (\(ok))")}
                let skip=min(count,max(0,delay-position)), keep=count-skip
                if keep>0 {
                    for f in 0..<keep {left[f]=left[f+skip];right[f]=right[f+skip];var l=left[f].bitPattern.littleEndian,r=right[f].bitPattern.littleEndian;withUnsafeBytes(of:&l){pcm.append(contentsOf:$0)};withUnsafeBytes(of:&r){pcm.append(contentsOf:$0)}}
                    buffer.frameLength=AVAudioFrameCount(keep);try wav!.write(from:buffer)
                }
                position+=count
            }
            wav=nil
            try pcm.write(to:output.appendingPathComponent("probe.f32"),options:.atomic)
            report["audio"]=output.appendingPathComponent("probe.wav").path
            report["frames"]=frames
            report["latency_compensated"]=true
        }
        try write(report,to:result)
    } else if let configPath=option("--state") {
        // Instantiate a plugin with the given saved state and write back the state it reports:
        // the default state of an untouched plugin (for saving presets) and, for OpenSound plugins,
        // a chance to export their factory banks (OPENSOUND_PRESET_DIR).
        let config=try read(configPath)
        let (plugins,_)=try chainConfig(config)
        let plugin=plugins.first { $0.id == config["id"] as? String } ?? plugins[0]
        try write(plugin.state(),to:result)
    } else if let configPath=option("--editor") {
        // Open the plugin's own window; the whole track chain runs audibly behind it so notes played
        // into the window (pads, the web keyboard) pass through the effects. When the window closes
        // (or the parent asks us to stop) the processor/controller state of that plugin is written.
        let config=try read(configPath)
        application.setActivationPolicy(.regular)
        application.finishLaunching()
        let (plugins,builtin)=try chainConfig(config)
        let plugin=plugins.first { $0.id == config["id"] as? String } ?? plugins[0]
        let previousWindows=Set(application.windows.map {ObjectIdentifier($0)})
        guard plugin.openEditor() else {throw pluginError(L("\(plugin.name) 没有可用的原厂界面", "\(plugin.name) has no available factory editor"))}
        guard let window=application.windows.first(where:{!previousWindows.contains(ObjectIdentifier($0)) && $0.isVisible}) else {throw pluginError(L("\(plugin.name) 的窗口未能显示", "The \(plugin.name) window could not be shown"))}
        application.activate(ignoringOtherApps:true)
        var closed=false
        func stopEditor() {
            guard !closed else {return}
            closed=true
            application.stop(nil)
            // Wake nextEvent after stop so the state is saved even when there is no further input.
            if let event=NSEvent.otherEvent(with:.applicationDefined,location:.zero,modifierFlags:[],timestamp:0,windowNumber:0,context:nil,subtype:0,data1:0,data2:0) {application.postEvent(event,atStart:true)}
        }
        let observer=NotificationCenter.default.addObserver(forName:NSWindow.willCloseNotification,object:window,queue:.main) {_ in stopEditor()}
        // --auto-close <seconds> lets automated tests exercise the editor round trip without a person.
        let autoClose=option("--auto-close").flatMap(Double.init).map {Date().addingTimeInterval($0)}
        defer {NotificationCenter.default.removeObserver(observer)}
        // The window's plugin runs on the default output device (pads and the web keyboard are audible);
        // note events arrive as JSON lines on stdin exactly like `--live`.
        let bpm=(config["bpm"] as? NSNumber)?.doubleValue ?? 120
        let live=LiveHost(plugins:plugins,builtin:builtin,bpm:bpm,capture:false)
        try live.start()
        // `--notes-stdin` (used by the web server) feeds note events through stdin and closes the
        // window when that pipe ends; without it stdin is left alone so the tool can run standalone.
        let notesStdin=args.contains("--notes-stdin")
        if notesStdin { Thread {
            while let line=readLine(strippingNewline:true) {
                guard let data=line.data(using:.utf8), let msg=try? JSONSerialization.jsonObject(with:data) as? [String:Any] else { continue }
                if msg["quit"] as? Bool == true { DispatchQueue.main.async { window.performClose(nil) }; break }
                if msg["panic"] as? Bool == true { live.panic(); continue }
                if let note=(msg["note"] as? NSNumber)?.int32Value {
                    live.note(note,on:msg["on"] as? Bool ?? true,velocity:(msg["velocity"] as? NSNumber)?.floatValue ?? 0.8,channel:(msg["channel"] as? NSNumber)?.int32Value ?? 0)
                }
            }
            DispatchQueue.main.async { window.performClose(nil) }
        }.start() }
        let deadline=Date().addingTimeInterval(6*60*60)
        var processingError:Error?
        let timer=Timer(timeInterval:1.0/30,repeats:true) {_ in
            if Date()>=deadline || autoClose.map({Date()>$0}) == true {window.performClose(nil);return}
            if let error=live.failureMessage() { processingError=pluginError(error); stopEditor() }
        }
        RunLoop.main.add(timer,forMode:.common)
        defer {timer.invalidate(); live.stop()}
        DispatchQueue.main.async {
            FileHandle.standardOutput.write(Data("soundframes-editor-ready\n".utf8))
        }
        // --screenshot <file.png> captures the plugin window ~1.5 s after it appears (tests / previews).
        if let shot=option("--screenshot") {
            DispatchQueue.main.asyncAfter(deadline:.now()+1.5) {
                let task=Process(); task.executableURL=URL(fileURLWithPath:"/usr/sbin/screencapture")
                task.arguments=["-l",String(window.windowNumber),"-x","-o",shot]
                try? task.run(); task.waitUntilExit()
            }
        }
        // NSApplication dispatches mouse, keyboard, redraw and close events. Running only the
        // Foundation run loop leaves a window visible but unable to receive normal AppKit input.
        application.run()
        if let processingError {throw processingError}
        let state=try plugin.state()
        try write(state,to:result)
    } else if let projectPath=option("--render"),let planPath=option("--plan"),let cache=option("--cache") {
        var p=try read(projectPath)
        p["loop"]=["enabled":false,"start":0,"end":16]
        let plan=try read(planPath),kernel=AudioKernel()
        try kernel.load(plan["clips"] as? [[String:Any]] ?? [],project:p,offline:true)
        let format=AVAudioFormat(standardFormatWithSampleRate:48000,channels:2)!
        let buffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:256)!
        let left=buffer.floatChannelData![0],right=buffer.floatChannelData![1]
        var master:AVAudioFile?=try AVAudioFile(forWriting:URL(fileURLWithPath:cache+"/mix-float.wav"),settings:format.settings)
        var stems:[String:AVAudioFile]=[:]
        let stemBuffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:256)!
        var stemError:Error?
        let frames=Int(((plan["duration"] as? NSNumber)?.doubleValue ?? 0)*48000+0.5)
        var stemWritten:[String:Int]=[:]
        if args.contains("--stems") {
            for lane in p["lanes"] as? [[String:Any]] ?? [] { let id=lane["id"] as! String; stems[id]=try AVAudioFile(forWriting:URL(fileURLWithPath:cache+"/"+id+".wav"),settings:format.settings) }
            kernel.stemReceiver={ id,l,r,n in
                // lane chains are delay-compensated inside the kernel; keep stems exactly `frames` long
                let keep=min(n,max(0,frames-(stemWritten[id] ?? 0)))
                if keep<=0 {return}
                stemWritten[id]=(stemWritten[id] ?? 0)+keep
                stemBuffer.frameLength=AVAudioFrameCount(keep); stemBuffer.floatChannelData![0].update(from:l,count:keep); stemBuffer.floatChannelData![1].update(from:r,count:keep)
                do {try stems[id]?.write(from:stemBuffer)} catch {stemError=error}
            }
        }
        // The master chain's latency cannot be pre-read: render that many extra frames and drop
        // them from the front of the mix so the export starts on the downbeat.
        let masterLead=kernel.masterLatency()
        var peak:Float=0
        var skip=masterLead, written=0
        kernel.play(at:0)
        for base in stride(from:0,to:frames+masterLead,by:256) {
            let n=min(256,frames+masterLead-base); buffer.frameLength=AVAudioFrameCount(n)
            kernel.render(frames:n,left:left,right:right)
            if let error=kernel.failureMessage() {throw pluginError(error)}
            if let stemError {throw stemError}
            var offset=0
            if skip>0 { offset=min(skip,n); skip-=offset }
            let keep=min(n-offset,frames-written)
            if keep>0 {
                if offset>0 { for f in 0..<keep { left[f]=left[f+offset]; right[f]=right[f+offset] } }
                buffer.frameLength=AVAudioFrameCount(keep)
                for f in 0..<keep {peak=max(peak,max(abs(left[f]),abs(right[f])))}
                try master?.write(from:buffer)
                written+=keep
            }
            if base % (256*64)==0 {RunLoop.current.run(until:Date())}
        }
        kernel.stop(); kernel.stemReceiver=nil; stems.removeAll(); master=nil
        try write(["frames":frames,"peak":peak,"masterLatency":masterLead,"plugins":kernel.plugins().map{["name":$0.name,"latency":$0.latency]}],to:result)
    } else { throw pluginError("Use --scan, --state, --render, --live, --play or --editor") }
} catch {
    let value=["error":error.localizedDescription]
    if let path=option("--result") {try? write(value,to:path)}
    FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8)); exit(2)
}
