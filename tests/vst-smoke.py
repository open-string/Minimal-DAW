#!/usr/bin/env python3
"""Real installed VST3 acceptance: synth, effect, state, export, stems, missing-plugin refusal."""
import json,os,pathlib,subprocess,struct,tempfile,time
import shutil
ROOT=pathlib.Path(__file__).resolve().parents[1]
WORK=pathlib.Path(tempfile.mkdtemp(prefix='vst-test-',dir=ROOT/'.runtime'))
ENGINE=pathlib.Path(os.environ.get('SOUNDFRAMES_ENGINE', ROOT/'core/target/release/soundframes'))
HOST=pathlib.Path(os.environ.get('SOUNDFRAMES_HOST', ROOT/'.runtime/soundframes-host'))
os.environ['SOUNDFRAMES_HOST']=str(HOST)
FFMPEG='/opt/homebrew/bin/ffmpeg'
SYNTH='/Library/Audio/Plug-Ins/VST3/Surge XT.vst3'
EFFECT='/Library/Audio/Plug-Ins/VST3/Surge XT Effects.vst3'
checks=[]
def check(name,ok=True):
 assert ok,name
 checks.append(name);print('PASS',name,flush=True)
def run(*args,expected=0):
 r=subprocess.run(list(map(str,args)),capture_output=True,text=True,timeout=120)
 assert r.returncode==expected,(args,r.returncode,r.stdout[-500:],r.stderr[-3000:])
 return r
def scan(path,name):
 output=WORK/(name+'.json');run(HOST,'--scan',path,'--result',output)
 row=json.loads(output.read_text())[0];row.update(id='p'+name,bypass=False,state={});return row,output
def cli(*args,expected=0):return json.loads(run(ENGINE,*args,'--project',project,'--json',expected=expected).stdout)
def load():return json.loads(project.read_text())
def save(p):project.write_text(json.dumps(p))
def samples(path):
 r=subprocess.run([FFMPEG,'-v','error','-i',str(path),'-f','f32le','-c:a','pcm_f32le','-'],capture_output=True,check=True)
 return [x[0] for x in struct.iter_unpack('<f',r.stdout)]
def energy(values):return sum(v*v for v in values)/max(1,len(values))
try:
 synth,synthscan=scan(SYNTH,'synth');effect,effectscan=scan(EFFECT,'effect')
 check('factory scan distinguishes VST3 synth and effect',synth['instrument'] and not effect['instrument'])
 for name,path in [('synth',synthscan),('effect',effectscan)]:
  result=run(ROOT/'.runtime/plugin-host-tests',path,WORK/(name+'-state.json'))
  check(name+' processor/controller state round-trip and audible processing',json.loads(result.stdout)['passed'])
 project=WORK/'Session/soundframes.json';cli('init','--bars','2')
 tone=WORK/'tone.wav';run(FFMPEG,'-v','error','-y','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=0.5','-ac','2',tone)
 cli('audio','add',tone,'--lane','a1');cli('midi','new','--lane','m1','--dur','4');cli('note','add','r2','--at','.25','--dur','.5','--key','60');cli('note','add','r2','--at','2','--dur','.5','--key','67')
 dry=cli('render','--output',WORK/'dry.wav','--stems')
 p=load();p['lanes'][1]['plugins']=[synth];p['lanes'][0]['plugins']=[effect];save(p)
 wet=cli('render','--output',WORK/'wet.wav','--stems')
 check('VST3 mixdown preserves exact WAV format and frame count',wet['frames']==192000 and wet['bits']==24 and wet['channels']==2)
 a=samples(WORK/'wet.stems/a1.wav');drya=samples(WORK/'dry.stems/a1.wav')
 check('audio effect modifies input and produces a real delay tail',max(abs(x-y) for x,y in zip(a,drya))>.01 and energy(a[48000:96000])>1e-8)
 m=samples(WORK/'wet.stems/m1.wav');drym=samples(WORK/'dry.stems/m1.wav')
 check('MIDI drives the VST3 instrument instead of the built-in synth',max(abs(x-y) for x,y in zip(m,drym))>.01 and energy(m[24000:48000])>1e-5)
 check('VST3 note timing is honored',max(map(abs,m[:23998]))==0)
 check('plugin export passes provenance and loudness checks',cli('check','--output',WORK/'wet.wav')['passed'])
 # Exercise effects after an instrument as well as on raw audio.
 chain=dict(effect);chain['id']='pChain';p['lanes'][1]['plugins'].append(chain);save(p)
 chained=cli('render','--output',WORK/'chain.wav','--stems');chainm=samples(WORK/'chain.stems/m1.wav')
 check('instrument and effect run in a serial MIDI lane chain',energy(chainm[90000:140000])>energy(m[90000:140000])*2+1e-9)
 p['lanes'][1]['plugins']=[];p['lanes'][0]['plugins'][0]['bypass']=True;save(p)
 bypass=cli('render','--output',WORK/'bypass.wav')
 check('bypass returns to the unprocessed mix', (WORK/'bypass.wav').read_bytes()==(WORK/'dry.wav').read_bytes())
 p['lanes'][0]['plugins'][0]['bypass']=False;p['lanes'][0]['plugins'][0]['path']='/missing/Test.vst3';save(p)
 failed=cli('render','--output',WORK/'missing.wav',expected=2)
 check('missing enabled plugin fails export without silently substituting audio','Missing' in failed['error'] and not (WORK/'missing.wav').exists())
 p['lanes'][0]['plugins'][0]['bypass']=True;save(p);cli('render','--output',WORK/'missing-bypassed.wav')
 check('explicitly bypassed missing plugin permits recovery')
 p['lanes'][0]['plugins']=[synth];p['lanes'][1]['plugins']=[];save(p);cli('state',expected=2)
 check('instrument cannot be assigned to an audio lane')
 # Master inserts process the summed bus while stems remain before the master chain.
 effect.update(path=EFFECT,bypass=False)
 p['lanes'][0]['plugins']=[];p['lanes'][1]['plugins']=[]
 masterfx=dict(effect);masterfx['id']='pMaster'
 p['master']['plugins']=[masterfx];save(p)
 master=cli('render','--output',WORK/'master.wav','--stems')
 masteraudio=samples(WORK/'master.wav');dryaudio=samples(WORK/'dry.wav')
 check('master-only VST3 chain processes the mix',master['frames']==192000 and max(abs(x-y) for x,y in zip(masteraudio,dryaudio))>.01)
 check('master inserts do not enter individual stems',samples(WORK/'master.stems/a1.wav')==drya and samples(WORK/'master.stems/m1.wav')==drym)
 check('master plugin export has valid provenance',cli('check','--output',WORK/'master.wav')['passed'])
 second=dict(effect);second['id']='pMasterSecond';p['master']['plugins'].append(second);save(p)
 cli('render','--output',WORK/'master-chain.wav')
 check('multiple master effects run in series',max(abs(x-y) for x,y in zip(samples(WORK/'master-chain.wav'),masteraudio))>.005)
 p['lanes'][0]['plugins']=[effect];save(p);cli('render','--output',WORK/'both-buses.wav','--stems')
 check('track and master effects remain independent',samples(WORK/'both-buses.stems/a1.wav')==a and max(abs(x-y) for x,y in zip(samples(WORK/'both-buses.wav'),samples(WORK/'master-chain.wav')))>.005)
 p['lanes'][0]['plugins']=[]
 for fx in p['master']['plugins']:fx['bypass']=True
 save(p);cli('render','--output',WORK/'master-bypass.wav')
 check('bypassing the master chain restores the exact dry export',(WORK/'master-bypass.wav').read_bytes()==(WORK/'dry.wav').read_bytes())
 p['master']['plugins'][0]['bypass']=False;p['master']['plugins'][0]['path']='/missing/Master.vst3';save(p)
 failed=cli('render','--output',WORK/'missing-master.wav',expected=2)
 check('missing master effect blocks export','Missing' in failed['error'] and not (WORK/'missing-master.wav').exists())
 p['master']['plugins'][0]['bypass']=True;save(p);cli('render','--output',WORK/'missing-master-bypassed.wav')
 check('missing master effect can be explicitly bypassed')
 p['master']['plugins']=[synth];save(p);cli('state',expected=2)
 check('master rejects VST3 instruments')
 p['master']['plugins']=[effect];p['lanes'][0]['plugins']=[effect];save(p);cli('state',expected=2)
 check('plugin IDs remain unique across track and master chains')
 report={'passed':True,'checks':checks,'workspace':str(WORK),'plugins':[SYNTH,EFFECT]}
 (ROOT/'.runtime/vst-test-results.json').write_text(json.dumps(report,indent=2))
 print(len(checks),'VST3 checks passed.')
 shutil.rmtree(WORK,ignore_errors=True)
except Exception:
 (ROOT/'.runtime/vst-test-results.json').write_text(json.dumps({'passed':False,'checks':checks,'workspace':str(WORK)},indent=2));raise
