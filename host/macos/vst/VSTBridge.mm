#import <Cocoa/Cocoa.h>
#include "../VSTBridge/VSTBridge.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/common/memorystream.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "pluginterfaces/vst/vstspeaker.h"
#include "pluginterfaces/gui/iplugview.h"
#include <algorithm>
#include <iterator>
#include <mutex>
#include <atomic>
#include <map>
#include <iostream>
#include <stdexcept>
#include <cmath>
#include <set>
using namespace Steinberg;
using namespace Steinberg::Vst;
using VST3::Hosting::Module;
static thread_local std::string lastError;
static NSString *str(const std::string &s) { return [NSString stringWithUTF8String:s.c_str()] ?: @""; }
static char *json(id obj) { NSData *d = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil]; if (!d) return nullptr; return strndup((const char *)d.bytes,d.length); }
static NSDictionary *parse(const char *s) { if(!s || !*s) return @{}; id v=[NSJSONSerialization JSONObjectWithData:[[NSString stringWithUTF8String:s] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]; return [v isKindOfClass:NSDictionary.class] ? v : @{}; }
class AppHost : public HostApplication {
public:
    tresult PLUGIN_API getName(String128 name) override {
        constexpr char16_t title[] = u"Minimal-DAW";
        std::copy(std::begin(title), std::end(title), name);
        return kResultOk;
    }
};
static AppHost &host() { static AppHost value; return value; }
struct Instance;
class Handler final : public U::Implements<U::Directly<IComponentHandler,IComponentHandler2,IPlugFrame>> {
public:
    Instance *owner;
    Handler(Instance *o):owner(o){}
    tresult PLUGIN_API beginEdit(ParamID) override { return kResultOk; }
    tresult PLUGIN_API performEdit(ParamID id,ParamValue value) override;
    tresult PLUGIN_API endEdit(ParamID) override { return kResultOk; }
    tresult PLUGIN_API restartComponent(int32 flags) override;
    tresult PLUGIN_API setDirty(TBool) override;
    tresult PLUGIN_API requestOpenEditor(FIDString) override { return kNotImplemented; }
    tresult PLUGIN_API startGroupEdit() override { return kResultOk; }
    tresult PLUGIN_API finishGroupEdit() override { return kResultOk; }
    tresult PLUGIN_API resizeView(IPlugView*,ViewRect*) override;
};
struct Instance {
    Module::Ptr module;
    std::unique_ptr<PlugProvider> provider;
    IPtr<IComponent> component;
    IPtr<IEditController> controller;
    IPtr<IAudioProcessor> processor;
    IPtr<Handler> handler;
    IPtr<IPlugView> view;
    NSWindow *window = nil;
    std::recursive_mutex mutex;
    std::mutex editsMutex;
    std::map<ParamID,ParamValue> edits;
    std::atomic<bool> dirty{false};
    std::atomic<int32> restart{0};
    HostProcessData data;
    EventList events{20480}, outputEvents{20480};
    ParameterChanges changes{16384}, outputChanges{16384};
    ProcessContext context{};
    double rate=48000;
    int mode=kRealtime;
    bool active=false, processing=false;
    std::string name;
    ~Instance() {
        if(view) { view->removed(); view->setFrame(nullptr); view=nullptr; }
        if(window) { [window close]; window=nil; }
        if(processing) processor->setProcessing(false);
        if(active) component->setActive(false);
        if(controller) controller->setComponentHandler(nullptr);
        if(handler) handler->owner=nullptr;
        processor=nullptr; controller=nullptr; component=nullptr; provider.reset();
    }
    void enqueue(ParamID id,ParamValue value) { std::lock_guard<std::mutex> g(editsMutex); edits[id]=value; dirty=true; }
    void flush() {
        changes.clearQueue();
        std::lock_guard<std::mutex> g(editsMutex);
        for(auto &p:edits) { int32 index=0,point=0; if(auto q=changes.addParameterData(p.first,index)) q->addPoint(0,p.second,point); }
        edits.clear();
    }
    // Controllers are main-thread objects; transfer their changes to the processor queue here.
    void serviceController() {
        auto flags=restart.load();
        if((flags & kParamValuesChanged) && controller) {
            restart.fetch_and(~kParamValuesChanged);
            for(int p=0;p<controller->getParameterCount();++p) { ParameterInfo info{}; if(controller->getParameterInfo(p,info)==kResultOk) enqueue(info.id,controller->getParamNormalized(info.id)); }
        }
    }
    void restore(NSDictionary *state) {
        auto setStream=[&](NSString *key,auto f) {
            NSString *s=state[key]; if(![s isKindOfClass:NSString.class] || s.length==0) return;
            NSData *d=[[NSData alloc] initWithBase64EncodedString:s options:0];
            if(!d || d.length>64*1024*1024) throw std::runtime_error("Invalid VST3 state");
            MemoryStream stream((void*)d.bytes,(TSize)d.length); f(stream);
        };
        setStream(@"component",[&](MemoryStream &stream){ if(component->setState(&stream)!=kResultOk) throw std::runtime_error("VST3 rejected saved processor state"); stream.seek(0,IBStream::kIBSeekSet,nullptr); if(controller) controller->setComponentState(&stream); });
        setStream(@"controller",[&](MemoryStream &stream){ if(controller) controller->setState(&stream); });
    }
};
tresult Handler::performEdit(ParamID id,ParamValue value) { if(owner) owner->enqueue(id,value); return kResultOk; }
tresult Handler::setDirty(TBool) { if(owner) owner->dirty=true; return kResultOk; }
tresult Handler::restartComponent(int32 flags) { if(owner) { owner->restart.fetch_or(flags); owner->dirty=true; } return kResultOk; }
tresult Handler::resizeView(IPlugView *view,ViewRect *rect) {
    if(!owner || !rect || view!=owner->view.get() || !owner->window || rect->getWidth()<32 || rect->getHeight()<32) return kInvalidArgument;
    [owner->window setContentSize:NSMakeSize(rect->getWidth(),rect->getHeight())];
    return view->onSize(rect);
}
extern "C" const char *sfvst_error() { return lastError.c_str(); }
extern "C" void sfvst_free(char *s) { free(s); }
extern "C" char *sfvst_scan(const char *path) {
    @autoreleasepool { try {
        std::string error; auto module=Module::create(path,error); if(!module) throw std::runtime_error(error);
        NSMutableArray *rows=[NSMutableArray array];
        for(auto &c:module->getFactory().classInfos()) if(c.category()==kVstAudioEffectClass) {
            auto cat=c.subCategoriesString();
            [rows addObject:@{@"path":@(path),@"cid":str(c.ID().toString()),@"name":str(c.name()),@"vendor":str(c.vendor()),@"category":str(cat),@"instrument":@(cat.find("Instrument")!=std::string::npos)}];
        }
        return json(rows);
    } catch(const std::exception &e) { lastError=e.what(); return nullptr; } }
}
extern "C" void *sfvst_create(const char *path,const char *cid,double rate,int offline,const char *state) {
    @autoreleasepool { try {
        auto i=std::make_unique<Instance>();
        std::string error; i->module=Module::create(path,error); if(!i->module) throw std::runtime_error(error);
        PluginContextFactory::instance().setPluginContext(&host());
        PlugProvider::setErrorStream(&std::cerr);
        i->module->getFactory().setHostContext(&host());
        for(auto &c:i->module->getFactory().classInfos()) if(c.ID().toString()==cid && c.category()==kVstAudioEffectClass) {
            i->name=c.name(); i->provider=std::make_unique<PlugProvider>(i->module->getFactory(),c,true); break;
        }
        if(!i->provider || !i->provider->initialize()) throw std::runtime_error("Cannot initialize VST3 class");
        i->component=i->provider->getComponentPtr(); i->controller=i->provider->getControllerPtr();
        i->processor=FUnknownPtr<IAudioProcessor>(i->component);
        if(!i->processor || i->processor->canProcessSampleSize(kSample32)!=kResultOk) throw std::runtime_error("VST3 must support 32-bit floating-point audio");
        i->handler=owned(new Handler(i.get()));
        if(i->controller) i->controller->setComponentHandler(i->handler);
        MemoryStream initialState;
        if(i->controller && i->component->getState(&initialState)==kResultOk) { initialState.seek(0,IBStream::kIBSeekSet,nullptr); i->controller->setComponentState(&initialState); }
        i->restore(parse(state));
        int inputs=i->component->getBusCount(kAudio,kInput), outputs=i->component->getBusCount(kAudio,kOutput);
        std::vector<SpeakerArrangement> in(inputs,SpeakerArr::kEmpty),out(outputs,SpeakerArr::kEmpty);
        if(inputs) in[0]=SpeakerArr::kStereo; if(outputs) out[0]=SpeakerArr::kStereo;
        i->processor->setBusArrangements(in.data(),inputs,out.data(),outputs);
        for(auto media:{kAudio,kEvent}) for(auto dir:{kInput,kOutput}) for(int b=0;b<i->component->getBusCount(media,dir);++b) i->component->activateBus(media,dir,b,b==0);
        i->rate=rate; i->mode=offline?kOffline:kRealtime;
        ProcessSetup setup{i->mode,kSample32,256,rate};
        if(i->processor->setupProcessing(setup)!=kResultOk) throw std::runtime_error("VST3 rejected audio setup");
        if(!i->data.prepare(*i->component,256,kSample32) || i->data.numOutputs==0 || i->data.outputs[0].numChannels<1 || i->data.outputs[0].numChannels>2 || (i->data.numInputs && i->data.inputs[0].numChannels>2)) throw std::runtime_error("This host supports mono or stereo VST3 main buses");
        i->data.processMode=i->mode; i->data.inputEvents=&i->events; i->data.outputEvents=&i->outputEvents;
        i->data.inputParameterChanges=&i->changes; i->data.outputParameterChanges=&i->outputChanges; i->data.processContext=&i->context;
        if(i->component->setActive(true)!=kResultOk) throw std::runtime_error("Cannot activate VST3"); i->active=true;
        if(i->processor->setProcessing(true)!=kResultOk) throw std::runtime_error("Cannot start VST3 processing"); i->processing=true;
        i->dirty=false;
        return i.release();
    } catch(const std::exception &e) { lastError=e.what(); return nullptr; } }
}
extern "C" void sfvst_destroy(void *p) { delete static_cast<Instance*>(p); }
extern "C" int sfvst_process(void *p,float *l,float *r,int n,int64_t position,double bpm,int playing,const SFVSTEvent *notes,int count) {
    auto &i=*static_cast<Instance*>(p); std::lock_guard<std::recursive_mutex> g(i.mutex);
    if(n<1 || n>256) return -1;
    // IO changes require a reload, rather than processing an obsolete bus layout.
    if(i.restart.load() & kIoChanged) return -2;
    i.flush(); i.events.clear(); i.outputEvents.clear(); i.outputChanges.clearQueue();
    for(int e=0;e<count;++e) { Event v{}; v.busIndex=0; v.sampleOffset=notes[e].offset; v.ppqPosition=(double(position+v.sampleOffset)/i.rate)*bpm/60;
        if(notes[e].on) { v.type=Event::kNoteOnEvent; v.noteOn.channel=notes[e].channel; v.noteOn.pitch=notes[e].key; v.noteOn.velocity=notes[e].velocity; v.noteOn.noteId=notes[e].noteID; }
        else { v.type=Event::kNoteOffEvent; v.noteOff.channel=notes[e].channel; v.noteOff.pitch=notes[e].key; v.noteOff.noteId=notes[e].noteID; }
        i.events.addEvent(v);
    }
    for(int b=0;b<i.data.numInputs;++b) { auto &bus=i.data.inputs[b]; bus.silenceFlags=0; for(int c=0;c<bus.numChannels;++c) { auto dest=bus.channelBuffers32[c]; if(b==0) { for(int s=0;s<n;++s) dest[s]=bus.numChannels==1?(l[s]+r[s])*.5f:(c==0?l[s]:r[s]); } else std::fill_n(dest,n,0); } }
    for(int b=0;b<i.data.numOutputs;++b) { auto &bus=i.data.outputs[b]; bus.silenceFlags=0; for(int c=0;c<bus.numChannels;++c) std::fill_n(bus.channelBuffers32[c],n,0); }
    i.context={}; i.context.sampleRate=i.rate; i.context.projectTimeSamples=position; i.context.continousTimeSamples=position; i.context.projectTimeMusic=double(position)/i.rate*bpm/60; i.context.tempo=bpm; i.context.timeSigNumerator=4; i.context.timeSigDenominator=4; i.context.barPositionMusic=std::floor(i.context.projectTimeMusic/4)*4;
    i.context.state=ProcessContext::kTempoValid|ProcessContext::kTimeSigValid|ProcessContext::kProjectTimeMusicValid|ProcessContext::kBarPositionValid|ProcessContext::kContTimeValid|(playing?ProcessContext::kPlaying:0);
    i.data.numSamples=n;
    if(i.processor->process(i.data)!=kResultOk) return -3;
    auto &out=i.data.outputs[0];
    for(int s=0;s<n;++s) { l[s]=(out.silenceFlags&1)?0:out.channelBuffers32[0][s]; r[s]=(out.silenceFlags & (out.numChannels>1?2:1))?0:out.channelBuffers32[out.numChannels>1?1:0][s]; if(!std::isfinite(l[s]) || !std::isfinite(r[s])) { l[s]=r[s]=0; return -4; } }
    return 0;
}
extern "C" void sfvst_reset(void *p) {
    auto &i=*static_cast<Instance*>(p); std::lock_guard<std::recursive_mutex> g(i.mutex);
    i.processor->setProcessing(false); i.component->setActive(false); i.component->setActive(true); i.processor->setProcessing(true);
}
extern "C" char *sfvst_state(void *p) {
    @autoreleasepool { auto &i=*static_cast<Instance*>(p); std::lock_guard<std::recursive_mutex> g(i.mutex);
        i.serviceController(); i.flush(); if(i.changes.getParameterCount()>0) { i.events.clear(); i.data.numSamples=0; i.processor->process(i.data); }
        NSMutableDictionary *s=[NSMutableDictionary dictionary]; MemoryStream a,b;
        if(i.component->getState(&a)==kResultOk) s[@"component"]=[[NSData dataWithBytes:a.getData() length:a.getSize()] base64EncodedStringWithOptions:0];
        if(i.controller && i.controller->getState(&b)==kResultOk) s[@"controller"]=[[NSData dataWithBytes:b.getData() length:b.getSize()] base64EncodedStringWithOptions:0];
        i.dirty=false; return json(s);
    }
}
extern "C" int sfvst_dirty(void *p) { auto &i=*static_cast<Instance*>(p); i.serviceController(); return i.dirty?1:0; }
extern "C" int sfvst_latency(void *p) { return static_cast<Instance*>(p)->processor->getLatencySamples(); }
extern "C" char *sfvst_parameters(void *p) {
    @autoreleasepool { auto &i=*static_cast<Instance*>(p); std::lock_guard<std::recursive_mutex> g(i.mutex); NSMutableArray *rows=[NSMutableArray array];
        if(i.controller) for(int p=0;p<i.controller->getParameterCount();++p) { ParameterInfo info{}; if(i.controller->getParameterInfo(p,info)!=kResultOk || (info.flags & ParameterInfo::kIsReadOnly)) continue; int len=0; while(len<128 && info.title[len]) len++; NSString *name=[[NSString alloc] initWithCharacters:(const unichar*)info.title length:len]; [rows addObject:@{@"id":@(info.id),@"name":name?:@"",@"value":@(i.controller->getParamNormalized(info.id)),@"default":@(info.defaultNormalizedValue)}]; }
        return json(rows);
    }
}
extern "C" char *sfvst_format_parameter(void *p,uint32_t id,double value) {
    @autoreleasepool { auto &i=*static_cast<Instance*>(p); String128 result{};
        if(!i.controller || i.controller->getParamStringByValue(id,value,result)!=kResultOk) return strdup("");
        int len=0; while(len<128 && result[len]) ++len;
        NSString *text=[[NSString alloc] initWithCharacters:(const unichar*)result length:len];return strdup(text.UTF8String ?: "");
    }
}
static NSString *paramText(const TChar *s) { int n=0; while(n<128 && s[n]) ++n; return [[NSString alloc] initWithCharacters:(const unichar*)s length:n] ?: @""; }
static id finiteNumber(double v) { return std::isfinite(v) ? (id)@(v) : (id)[NSNull null]; }
static NSDictionary *paramValue(IEditController *c,ParamID id,double v) {
    String128 text{}; c->getParamStringByValue(id,v,text);
    return @{@"normalized":finiteNumber(v),@"plain":finiteNumber(c->normalizedParamToPlain(id,v)),@"text":paramText(text)};
}
extern "C" char *sfvst_describe(void *p) {
    @autoreleasepool { auto &i=*static_cast<Instance*>(p); std::lock_guard<std::recursive_mutex> g(i.mutex);
        NSMutableArray *rows=[NSMutableArray array]; auto c=i.controller;
        if(c) for(int index=0;index<c->getParameterCount();++index) {
            ParameterInfo a{}; if(c->getParameterInfo(index,a)!=kResultOk) continue;
            NSMutableDictionary *r=[@{@"id":@(a.id),@"name":paramText(a.title),@"unit":paramText(a.units),@"unit_id":@(a.unitId),
                @"current":paramValue(c,a.id,c->getParamNormalized(a.id)),@"default":paramValue(c,a.id,a.defaultNormalizedValue),
                @"min":finiteNumber(c->normalizedParamToPlain(a.id,0)),@"max":finiteNumber(c->normalizedParamToPlain(a.id,1)),@"step_count":@(a.stepCount),
                @"flags":@(a.flags),@"read_only":@((a.flags & ParameterInfo::kIsReadOnly)!=0),@"hidden":@((a.flags & ParameterInfo::kIsHidden)!=0),
                @"automatable":@((a.flags & ParameterInfo::kCanAutomate)!=0),@"is_list":@((a.flags & ParameterInfo::kIsList)!=0)} mutableCopy];
            if(a.stepCount>0 && a.stepCount<=128) { NSMutableArray *options=[NSMutableArray array]; for(int k=0;k<=a.stepCount;++k) [options addObject:paramValue(c,a.id,double(k)/a.stepCount)]; r[@"options"]=options; }
            // Sample the plugin's conversion curve; never assume a normalized knob is linear.
            NSMutableArray *curve=[NSMutableArray array]; for(double v:{0.,0.25,0.5,0.75,1.}) [curve addObject:paramValue(c,a.id,v)]; r[@"conversion_samples"]=curve;
            [rows addObject:r];
        }
        return json(rows);
    }
}
extern "C" char *sfvst_edit_parameters(void *p,const char *editsJSON) {
    @autoreleasepool { auto &i=*static_cast<Instance*>(p); std::lock_guard<std::recursive_mutex> g(i.mutex);
        try {
            if(!i.controller) throw std::runtime_error("Plugin has no edit controller");
            NSData *data=[[NSString stringWithUTF8String:editsJSON ?: ""] dataUsingEncoding:NSUTF8StringEncoding];
            id edits=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if(![edits isKindOfClass:NSArray.class] || [edits count]<1 || [edits count]>256) throw std::runtime_error("Expected 1-256 parameter edits");
            std::map<ParamID,ParameterInfo> infos; for(int k=0;k<i.controller->getParameterCount();++k) {ParameterInfo a{}; if(i.controller->getParameterInfo(k,a)==kResultOk) infos[a.id]=a;}
            std::vector<std::pair<ParamID,double>> values; std::set<ParamID> seen; NSMutableArray *changes=[NSMutableArray array];
            for(id e in edits) {
                if(![e isKindOfClass:NSDictionary.class] || ![e[@"id"] isKindOfClass:NSNumber.class]) throw std::runtime_error("Missing numeric parameter id");
                double raw=[e[@"id"] doubleValue]; if(!std::isfinite(raw) || raw<0 || raw>UINT32_MAX || raw!=std::floor(raw)) throw std::runtime_error("Invalid parameter id");
                ParamID id=raw; if(!infos.count(id)) throw std::runtime_error("Unknown parameter id"); if(!seen.insert(id).second) throw std::runtime_error("Duplicate parameter id");
                auto &a=infos[id]; if(a.flags & ParameterInfo::kIsReadOnly) throw std::runtime_error("Read-only parameter");
                int count=(e[@"plain"]?1:0)+(e[@"normalized"]?1:0)+(e[@"text"]?1:0); if(count!=1 || [e count]!=2) throw std::runtime_error("Choose exactly one of plain, normalized or text");
                double v=0;
                if(e[@"text"]) {
                    if(![e[@"text"] isKindOfClass:NSString.class] || [e[@"text"] length]>127) throw std::runtime_error("Invalid parameter text");
                    String128 s{}; [e[@"text"] getCharacters:(unichar*)s range:NSMakeRange(0,[e[@"text"] length])];
                    if(i.controller->getParamValueByString(id,s,v)!=kResultOk) throw std::runtime_error("Plugin rejected parameter text");
                } else {
                    NSNumber *number=e[@"plain"] ?: e[@"normalized"]; if(![number isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)number)==CFBooleanGetTypeID()) throw std::runtime_error("Parameter value must be numeric");
                    v=[number doubleValue]; if(!std::isfinite(v)) throw std::runtime_error("Non-finite parameter value");
                    if(e[@"plain"]) {double lo=i.controller->normalizedParamToPlain(id,0),hi=i.controller->normalizedParamToPlain(id,1); if(!std::isfinite(lo)||!std::isfinite(hi)||v<std::min(lo,hi)||v>std::max(lo,hi)) throw std::runtime_error("Plain value outside plugin range"); v=i.controller->plainParamToNormalized(id,v);}
                }
                if(!std::isfinite(v) || v<0 || v>1) throw std::runtime_error("Normalized value outside 0-1");
                [changes addObject:[@{@"id":@(id),@"before":paramValue(i.controller,id,i.controller->getParamNormalized(id)),@"requested":e} mutableCopy]]; values.emplace_back(id,v);
            }
            // Caller uses an isolated plugin instance: failed setters can never alter a project.
            for(auto [id,v]:values) { if(i.controller->setParamNormalized(id,v)!=kResultOk) throw std::runtime_error("Plugin rejected parameter setter"); i.enqueue(id,v); }
            // Active processors (including NIH-plug) acknowledge controller setters but
            // consume values only through process parameter queues. Flush before readback.
            i.flush(); i.events.clear(); i.data.numSamples=0;
            if(i.processor->process(i.data)!=kResultOk) throw std::runtime_error("Plugin rejected parameter flush");
            i.changes.clearQueue();
            for(auto [id,v]:values) {double expected=i.controller->plainParamToNormalized(id,i.controller->normalizedParamToPlain(id,v)); if(std::abs(i.controller->getParamNormalized(id)-expected)>1e-5) throw std::runtime_error("Plugin did not apply parameter value");}
            for(NSMutableDictionary *r in changes) r[@"after"]=paramValue(i.controller,[r[@"id"] unsignedIntValue],i.controller->getParamNormalized([r[@"id"] unsignedIntValue]));
            return json(changes);
        } catch(const std::exception &e) {lastError=e.what();return nullptr;}
    }
}
extern "C" void sfvst_set_parameter(void *p,uint32_t id,double value) { auto &i=*static_cast<Instance*>(p); std::lock_guard<std::recursive_mutex> g(i.mutex); value=std::clamp(value,0.,1.); if(i.controller) i.controller->setParamNormalized(id,value); i.enqueue(id,value); }
extern "C" int sfvst_open_editor(void *p) {
    @autoreleasepool { auto &i=*static_cast<Instance*>(p);
        if(![NSThread isMainThread]) return 0;
        if(i.window) { [i.window makeKeyAndOrderFront:nil]; return 1; }
        if(!i.controller) return 0;
        i.view=owned(i.controller->createView(ViewType::kEditor));
        if(!i.view || i.view->isPlatformTypeSupported(kPlatformTypeNSView)!=kResultOk) { i.view=nullptr; return 0; }
        ViewRect rect{}; i.view->getSize(&rect); if(rect.getWidth()<32 || rect.getHeight()<32) rect=ViewRect(0,0,800,600);
        i.window=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,rect.getWidth(),rect.getHeight()) styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO];
        i.window.releasedWhenClosed=NO; i.window.title=[str(i.name) stringByAppendingString:@" · Minimal-DAW"];
        i.view->setFrame(i.handler);
        if(i.view->attached((__bridge void*)i.window.contentView,kPlatformTypeNSView)!=kResultOk) { i.view->setFrame(nullptr); i.view=nullptr; i.window=nil; return 0; }
        i.view->onSize(&rect); [i.window center]; [i.window makeKeyAndOrderFront:nil]; return 1;
    }
}
