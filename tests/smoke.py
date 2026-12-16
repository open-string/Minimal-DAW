#!/usr/bin/env python3
"""End-to-end DAW tests with real audio, MIDI, per-track stems and native parity."""
import json, pathlib, shutil, struct, subprocess, sys, tempfile, time
ROOT=pathlib.Path(__file__).resolve().parents[1]
ENGINE=pathlib.Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT/'core/target/release/soundframes'
(ROOT/'.runtime').mkdir(exist_ok=True)
WORK=pathlib.Path(tempfile.mkdtemp(prefix='daw-test-',dir=ROOT/'.runtime'))
FFMPEG=shutil.which('ffmpeg') or '/opt/homebrew/bin/ffmpeg'
checks=[];started=time.monotonic()
def check(name,ok=True):
    assert ok,name
    checks.append(name);print('PASS',name,flush=True)
def cli(*args,project=None,code=0):
    cmd=[str(ENGINE),*map(str,args),'--json']
    if project:cmd+=['--project',str(project)]
    r=subprocess.run(cmd,capture_output=True,timeout=180)
    assert r.returncode==code,(args,r.returncode,r.stderr.decode()[-3000:],r.stdout.decode()[-1000:])
    return json.loads(r.stdout)
def ff(*args):subprocess.run([FFMPEG,'-v','error','-y',*map(str,args)],check=True,capture_output=True,timeout=90)
def samples(path):
    out=path.with_suffix('.raw-test')
    ff('-i',path,'-c:a','pcm_f32le','-f','f32le',out)
    return [v[0] for v in struct.iter_unpack('<f',out.read_bytes())]
def read(p):return json.loads(p.read_text())
try:
    project=WORK/'Session/soundframes.json'
    dry=WORK/'Dry/soundframes.json'
    cli('init','--bars','2','--dry-run',project=dry)
    check('blank project dry-run has no filesystem effects',not dry.parent.exists())
    p=cli('init','--bars','2',project=project)['state']
    check('blank DAW project needs no video',p['kind']=='minimal-daw' and 'video' not in p and p['bars']==2)
    check('a blank project starts with one audio and one MIDI lane',{r['type'] for r in p['lanes']}=={'audio','midi'})
    cli('lane','add','film',project=project,code=2)
    check('unknown lane type rejected')
    before=project.read_bytes()
    cli('lane','set','a1','gain','999',project=project,code=2)
    check('invalid mutation leaves saved project intact',before==project.read_bytes())
    audio=WORK/'Source audio.wav'
    ff('-f','lavfi','-i','sine=frequency=180:sample_rate=48000:duration=1','-af','volume=0.9','-ac','2',audio)
    video=WORK/'reject.mp4'
    ff('-f','lavfi','-i','color=s=32x32:d=0.2','-f','lavfi','-i','sine=duration=0.2','-c:v','libx264','-c:a','aac','-shortest',video)
    cli('audio','add',video,project=project,code=2)
    check('video files cannot enter an audio lane')
    vproject=WORK/'Picture/soundframes.json'
    cli('init','--bars','2',project=vproject)
    vl=cli('lane','add','video','--name','Picture',project=vproject)['state']['lanes'][-1]
    check('video lane added with its own id prefix',vl['type']=='video' and vl['id'].startswith('v'))
    cli('video','add',audio,'--lane',vl['id'],project=vproject,code=2)
    check('audio files cannot enter a video lane')
    vr=cli('video','add',video,'--lane',vl['id'],'--at','0.5',project=vproject)['state']['regions'][-1]
    check('video import keeps the picture in assets and demuxes its sound beside it',vr['type']=='video' and vr['video'].startswith('assets/') and vr['src'].endswith('.sound.wav') and vr['poster'].endswith('.poster.jpg') and all((vproject.parent/vr[k]).is_file() for k in ('video','src','poster')) and abs(vr['dur']-0.2)<0.06)
    vplan=cli('prepare',project=vproject)
    check('a video clip prepares like audio so it plays and exports in sync',len(vplan['clips'])==1 and vplan['clips'][0]['id']==vr['id'] and max(vplan['clips'][0]['peaks'])>0)
    before_files=list(project.parent.rglob('*'))
    cli('audio','add',audio,'--dry-run',project=project)
    check('import dry-run creates no asset or cache',before_files==list(project.parent.rglob('*')))
    cli('audio','add',audio,'--lane','a1','--at','.125','--dur','3',project=project)
    cli('region','set','r1','loop','true',project=project)
    cli('region','set','r1','fade_in','.05',project=project)
    cli('region','set','r1','fade_out','.1',project=project)
    midi=WORK/'notes.mid'
    events=b'\x00\xff\x51\x03\x07\xa1\x20\x00\x90\x3c\x64\x83\x60\x80\x3c\x00\x00\xff\x51\x03\x03\xd0\x90\x00\x90\x40\x60\x83\x60\x80\x40\x00\x00\xff\x2f\x00'
    midi.write_bytes(b'MThd'+struct.pack('>IHHH',6,0,1,480)+b'MTrk'+struct.pack('>I',len(events))+events)
    parsed=cli('midi','inspect',midi)
    check('MIDI tempo map parsed',[n['dur'] for n in parsed['notes']]==[.5,.25])
    cli('midi','add',midi,'--lane','m1','--at','.25',project=project)
    cli('region','set','r2','dur','3',project=project)
    cli('region','set','r2','loop','true',project=project)
    cli('lane','set','a1','pan','-.4',project=project)
    cli('lane','set','m1','pan','.25',project=project)
    cli('lane','set','a1','gain','-3',project=project)
    cli('midi','new','--dur','1','--at','3',project=project)
    cli('note','add','r3','--key','67','--at','0','--dur','.4',project=project)
    cli('note','set','r3','0','velocity','82',project=project)
    check('blank MIDI region can be edited',read(project)['regions'][-1]['notes'][0]['velocity']==82)
    before=project.read_bytes();cli('note','set','r3','0','key','180',project=project,code=2)
    check('invalid notes rejected atomically',before==project.read_bytes())
    cli('region','set','r3','lane','a1',project=project,code=2)
    check('region must stay on compatible lane')
    plan=cli('prepare',project=project)
    plan_path=WORK/'plan.json';plan_path.write_text(json.dumps(plan))
    check('each region has real stereo PCM and waveform',len(plan['clips'])==3 and all(pathlib.Path(c['file']).is_file() and max(c['peaks'])>0 for c in plan['clips']))
    output=WORK/'mix.wav'
    result=cli('render','--output',output,'--stems',project=project)
    reference=project.parent/'.soundframes/mixes'/result['hash']/'mix-float.wav'
    check('24-bit stereo export has exact project sample count',result['frames']==192000 and result['bits']==24 and result['sample_rate']==48000 and result['channels']==2)
    check('one stem per lane',len(result['stems'])==2 and {s['lane'] for s in result['stems']}=={'a1','m1'})
    audio_samples=samples(pathlib.Path(result['stems'][0]['file']))
    check('looping audio continues beyond the source',max(abs(v) for v in audio_samples[2*48000*2:])>0.01)
    check('fade-in and delayed clip start are honored',all(v==0 for v in audio_samples[:round(.125*48000)*2]))
    check('analysis checks match current export',cli('check','--output',output,project=project)['passed'])
    repeated=cli('render','--output',WORK/'repeat.wav',project=project)
    check('repeat export is byte-identical',output.read_bytes()==(WORK/'repeat.wav').read_bytes())
    native=ROOT/'.runtime/native-audio-tests'
    native_result=subprocess.run([str(native),str(project),str(plan_path),str(reference),'--live'],capture_output=True,text=True,timeout=45)
    assert native_result.returncode==0,native_result.stderr[-5000:]
    native_json=json.loads(native_result.stdout)
    check('native playback matches Rust mixdown sample by sample',native_json['native_rust_max_error']<.000002)
    check('native seeking, exact loop, mute, metronome and hardware playback',native_json['passed'])
    cli('lane','set','a1','muted','true',project=project)
    muted=cli('render','--output',WORK/'muted.wav','--stems',project=project)
    check('lane mute exports actual silence',max(abs(v) for v in samples(pathlib.Path(muted['stems'][0]['file'])))==0)
    stale=cli('check','--output',output,project=project,code=1)
    check('stale exports cannot pass checks',not stale['current_project'])
    cli('lane','set','a1','muted','false',project=project)
    cli('lane','set','m1','solo','true',project=project)
    solo=cli('render','--output',WORK/'solo.wav','--stems',project=project)
    check('solo excludes other tracks from mix and stems',max(abs(v) for v in samples(pathlib.Path(solo['stems'][0]['file'])))==0)
    cli('lane','set','m1','solo','false',project=project)
    cli('region','set','r1','loop','false',project=project)
    cli('region','set','r1','dur','.8',project=project)
    cli('region','split','r1','--at','.5',project=project)
    state=read(project);split=state['regions'][-1]
    check('audio split preserves source offsets',abs(split['offset']-.375)<1e-9 and abs(split['dur']-.425)<1e-9)
    cli('region','duplicate','r3',project=project)
    check('duplicate extends project length when needed',read(project)['bars']==3)
    old=read(project);old_note=old['regions'][2]['notes'][0]['dur']
    cli('project','set','bpm','60',project=project)
    check('tempo change stretches MIDI notes with musical grid',read(project)['regions'][2]['notes'][0]['dur']==old_note*2)
    cli('project','set','master.normalize','true',project=project)
    normalized=cli('render','--output',WORK/'normalized.wav',project=project)
    check('normalization measures actual output near target',abs(normalized['analysis']['lufs']+14)<1)
    source=project.parent/read(project)['regions'][0]['src'];before=source.read_bytes()
    cli('render','--output',source,project=project,code=2)
    check('source files cannot be overwritten',before==source.read_bytes())
    silent=WORK/'Silent/soundframes.json';cli('init','--bars','2',project=silent)
    silence=cli('render','--output',WORK/'silence.wav',project=silent)
    check('empty project exports silence with honest unavailable LUFS',silence['analysis']['lufs'] is None)
    bad=read(silent);bad['lanes'][0]['id']='../overwrite';silent.write_text(json.dumps(bad))
    cli('state',project=silent,code=2)
    check('malformed lane IDs cannot write outside stem folder')
    requests=[{'jsonrpc':'2.0','id':1,'method':'initialize'},{'jsonrpc':'2.0','id':2,'method':'tools/list'},{'jsonrpc':'2.0','id':3,'method':'tools/call','params':{'name':'state','arguments':{'args':[]}}}]
    server=subprocess.run([str(ENGINE),'mcp','--project',str(project)],input='\n'.join(map(json.dumps,requests))+'\n',text=True,capture_output=True,timeout=20)
    replies=[json.loads(l) for l in server.stdout.splitlines()]
    check('MCP exposes only DAW operations (video clips included, no packs or captions)',len(replies)==3 and all('result'in r for r in replies) and all(t['name'] not in ['pack','captions'] for t in replies[1]['result']['tools']) and any(t['name']=='video' for t in replies[1]['result']['tools']))
    report=dict(passed=True,count=len(checks),checks=checks,workspace=str(WORK),seconds=round(time.monotonic()-started,2),native=native_json,lufs=normalized['analysis']['lufs'])
    (ROOT/'.runtime/daw-test-results.json').write_text(json.dumps(report,indent=2)+'\n')
    print(f'{len(checks)} DAW checks passed.')
    shutil.rmtree(WORK,ignore_errors=True)
except Exception:
    print('FAILED fixture:',WORK,file=sys.stderr)
    raise
