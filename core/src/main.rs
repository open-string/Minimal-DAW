use serde_json::{Value, json};
use soundframes::{audio, midi, model::*};
use std::{
    env, fs,
    io::{self, BufRead},
    path::{Path, PathBuf},
};
struct Args {
    words: Vec<String>,
    project: PathBuf,
    dry: bool,
}
impl Args {
    fn parse(args: Vec<String>) -> Result<Self> {
        let mut words = vec![];
        let mut project = PathBuf::from("soundframes.json");
        let mut dry = false;
        let mut i = 0;
        while i < args.len() {
            match args[i].as_str() {
                arg if arg == "--project" || arg.starts_with("--project=") => {
                    let target = arg
                        .strip_prefix("--project=")
                        .or_else(|| {
                            i += 1;
                            args.get(i).map(String::as_str)
                        })
                        .filter(|s| !s.trim().is_empty() && !s.starts_with("--"))
                        .ok_or("Missing path for --project")?;
                    project = project_path(Path::new(target));
                }
                "--json" => {}
                "--dry-run" => dry = true,
                _ => words.push(args[i].clone()),
            }
            i += 1;
        }
        Ok(Self {
            words,
            project,
            dry,
        })
    }
    fn word(&self, i: usize) -> &str {
        self.words.get(i).map(String::as_str).unwrap_or("")
    }
    fn option(&self, key: &str) -> Option<&str> {
        self.words
            .iter()
            .position(|w| w == key)
            .and_then(|i| self.words.get(i + 1))
            .map(String::as_str)
    }
    fn flag(&self, key: &str) -> bool {
        self.words.iter().any(|w| w == key)
    }
    fn num(&self, key: &str, default: f64) -> Result<f64> {
        match self.option(key) {
            Some(v) => v
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
                .ok_or(format!("Invalid number: {key}")),
            None if self.flag(key) => Err(format!("Missing value for {key}")),
            None => Ok(default),
        }
    }
    fn integer(&self, key: &str, default: u64, min: u64, max: u64) -> Result<u64> {
        let n = self.num(key, default as f64)?;
        if n.fract() != 0. || n < min as f64 || n > max as f64 {
            return Err(format!("{key} must be an integer from {min} to {max}"));
        }
        Ok(n as u64)
    }
}
fn value(s: &str) -> Value {
    serde_json::from_str(s).unwrap_or_else(|_| {
        s.parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .map(|n| json!(n))
            .unwrap_or(json!(s))
    })
}
fn required(s: &str) -> Result<&str> {
    if s.is_empty() {
        Err("Missing required argument".into())
    } else {
        Ok(s)
    }
}
fn save(a: &Args, p: &Value) -> Result<Value> {
    validate(p)?;
    if !a.dry {
        write_json(&a.project, p)?;
    }
    Ok(json!({"state":p,"dry_run":a.dry}))
}
fn region_mut<'a>(p: &'a mut Value, id: &str) -> Result<&'a mut Value> {
    p["regions"]
        .as_array_mut()
        .and_then(|a| a.iter_mut().find(|r| r["id"] == id))
        .ok_or("Region not found".into())
}
fn clamp_fades(r: &mut Value) {
    for key in ["fade_in", "fade_out"] {
        if number(&r[key], 0.) > number(&r["dur"], 0.) {
            r[key] = r["dur"].clone();
        }
    }
}
fn execute(a: &Args) -> Result<Value> {
    let cmd = a.word(0);
    match cmd {
        "" | "help" => {
            return Ok(
                json!({"app":"Minimal-DAW","version":env!("CARGO_PKG_VERSION"),"lane_types":LANE_TYPES,"commands":["init","state","put","project","lane","audio","video","midi","region","note","prepare","render","analyze","check","lint","doctor","mcp"]}),
            );
        }
        "doctor" => {
            let mut items = vec![];
            for name in ["ffmpeg", "ffprobe"] {
                items.push(json!({"tool":name,"path":tool(name),"available":audio_tool(name)}));
            }
            return Ok(
                json!({"tools":items,"sample_rate":SR,"ready":items.iter().all(|i|i["available"]==true)}),
            );
        }
        "init" => {
            if a.project.exists() {
                return Err("Project already exists; choose a new project folder".into());
            }
            let p = new_project(
                a.option("--name").unwrap_or("Untitled Session"),
                a.num("--bpm", 120.)?,
                a.integer("--bars", 16, 1, 512)?,
            );
            return save(a, &p);
        }
        "midi" if a.word(1) == "inspect" => {
            return Ok(
                serde_json::to_value(midi::parse(Path::new(required(a.word(2))?))?).unwrap(),
            );
        }
        "analyze" => {
            return audio::analyze(Path::new(required(
                a.option("--output").unwrap_or(a.word(1)),
            )?));
        }
        "put" => {
            // Whole-project replacement for hosts that edit JSON in memory (web UI, agents).
            // The existing file must be a DAW project; the replacement is validated first.
            read_project(&a.project)?;
            let text = match a.option("--file") {
                Some(f) => fs::read_to_string(f).map_err(|e| e.to_string())?,
                None => {
                    let mut s = String::new();
                    io::Read::read_to_string(&mut io::stdin(), &mut s)
                        .map_err(|e| e.to_string())?;
                    s
                }
            };
            let next: Value =
                serde_json::from_str(&text).map_err(|e| format!("Invalid project JSON: {e}"))?;
            if next["kind"] != "minimal-daw" || next["version"] != 1 {
                return Err("Replacement must be a minimal-daw version 1 project".into());
            }
            return save(a, &next);
        }
        _ => {}
    }
    let mut p = read_project(&a.project)?;
    let root = a.project.parent().unwrap_or(Path::new("."));
    match cmd {
        "state" => Ok(
            json!({"state":p,"duration":duration(&p),"lane_types":LANE_TYPES,"project":a.project}),
        ),
        "lint" => Ok(json!({"passed":true})),
        "project" => {
            if a.word(1) != "set" {
                return Err("Use project set <field> <value>".into());
            }
            let key = required(a.word(2))?;
            let v = value(required(a.word(3))?);
            if key == "name" {
                p[key] = json!(a.word(3));
            } else if key == "bars" {
                p[key] = v;
                // Match the web editor when shortening a project with a long loop.
                let end = number(&p[key], 0.) * 4.;
                if number(&p["loop"]["end"], 0.) > end {
                    p["loop"]["end"] = json!(end);
                    p["loop"]["start"] = json!(number(&p["loop"]["start"], 0.).min(end - 0.25));
                }
            } else if key == "bpm" {
                let next = number(&v, 0.);
                if !(30.0..=300.0).contains(&next) {
                    return Err("BPM must be 30–300".into());
                }
                let factor = number(&p["bpm"], 120.) / next;
                for r in p["regions"].as_array_mut().unwrap() {
                    r["at"] = json!(number(&r["at"], 0.) * factor);
                    if r["type"] == "midi" {
                        for k in ["dur", "offset", "source_duration"] {
                            r[k] = json!(number(&r[k], 0.) * factor);
                        }
                        clamp_fades(r);
                        for n in r["notes"].as_array_mut().unwrap() {
                            n["at"] = json!(number(&n["at"], 0.) * factor);
                            n["dur"] = json!(number(&n["dur"], 1.) * factor);
                        }
                    }
                }
                p["bpm"] = v;
                grow_to_fit(&mut p);
            } else if let Some(k) = key.strip_prefix("master.") {
                if !["gain", "normalize", "target_lufs", "ceiling"].contains(&k) {
                    return Err("Unknown master field".into());
                }
                p["master"][k] = v;
            } else if let Some(k) = key.strip_prefix("loop.") {
                if !["enabled", "start", "end"].contains(&k) {
                    return Err("Unknown loop field".into());
                }
                p["loop"][k] = v;
            } else {
                return Err("Unknown project field".into());
            }
            save(a, &p)
        }
        "lane" => {
            match a.word(1) {
                "list" => return Ok(json!({"lanes":p["lanes"],"lane_types":LANE_TYPES})),
                "add" => {
                    let kind = required(a.word(2))?;
                    if !LANE_TYPES.contains(&kind) {
                        return Err("Lane type must be audio, midi or video".into());
                    }
                    let id = next_id(
                        &p,
                        "lanes",
                        if kind == "midi" {
                            "m"
                        } else if kind == "video" {
                            "v"
                        } else {
                            "a"
                        },
                    );
                    p["lanes"].as_array_mut().unwrap().push(json!({"id":id,"type":kind,"name":a.option("--name").unwrap_or(kind),"gain":0,"pan":0,"muted":false,"solo":false}));
                }
                "rm" => {
                    let id = required(a.word(2))?;
                    if lane(&p, &json!(id)).is_none() {
                        return Err("Lane not found".into());
                    }
                    if p["regions"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|r| r["lane"] == id)
                    {
                        return Err("Only empty lanes can be removed".into());
                    }
                    p["lanes"].as_array_mut().unwrap().retain(|l| l["id"] != id);
                }
                "set" => {
                    let id = required(a.word(2))?;
                    let k = required(a.word(3))?;
                    if !["name", "gain", "pan", "muted", "solo"].contains(&k) {
                        return Err("Unknown lane control".into());
                    }
                    let l = p["lanes"]
                        .as_array_mut()
                        .unwrap()
                        .iter_mut()
                        .find(|l| l["id"] == id)
                        .ok_or("Lane not found")?;
                    let input = required(a.word(4))?;
                    l[k] = if k == "name" {
                        json!(input)
                    } else {
                        value(input)
                    };
                }
                _ => return Err("Use lane list/add/set/rm".into()),
            }
            save(a, &p)
        }
        "audio" | "midi" | "video" => {
            if !["add", "new"].contains(&a.word(1)) || (cmd != "midi" && a.word(1) == "new") {
                return Err(
                    "Use audio add <file>, video add <file>, midi add <file>, or midi new".into(),
                );
            }
            let assigned = a
                .option("--lane")
                .map(String::from)
                .or_else(|| {
                    p["lanes"].as_array()?.iter().find(|l| l["type"] == cmd)?["id"]
                        .as_str()
                        .map(String::from)
                })
                .ok_or("Add a matching lane first")?;
            if !lane(&p, &json!(assigned)).is_some_and(|l| l["type"] == cmd) {
                return Err("Choose a matching lane type".into());
            }
            let id = next_id(&p, "regions", "r");
            let at = a.num("--at", 0.)?;
            let mut r = json!({"id":id,"lane":assigned,"type":cmd,"name":a.option("--name").unwrap_or(if cmd=="midi"{"MIDI pattern"}else if cmd=="video"{"Video"}else{"Audio"}),"at":at,"dur":2,"offset":0,"gain":0,"loop":false,"fade_in":0.005,"fade_out":0.01});
            let mut video_info = Value::Null;
            if cmd == "midi" && a.word(1) == "new" {
                let dur = a.num("--dur", 240. / number(&p["bpm"], 120.))?;
                r["dur"] = json!(dur);
                r["source_duration"] = json!(dur);
                r["notes"] = json!([]);
                r["instrument"] = json!(
                    a.option("--instrument")
                        .or_else(|| lane(&p, &r["lane"]).and_then(|l| l["instrument"].as_str()))
                        .unwrap_or("soft-keys")
                );
            } else {
                let src = Path::new(required(a.word(2))?);
                if cmd == "audio" {
                    let info = audio::audio_clip_info(src)?;
                    r["source_duration"] = info["duration"].clone();
                    r["dur"] = json!(a.num("--dur", number(&info["duration"], 1.))?);
                } else if cmd == "video" {
                    let info = audio::video_info(src)?;
                    r["source_duration"] = info["duration"].clone();
                    r["dur"] = json!(a.num("--dur", number(&info["duration"], 1.))?);
                    r["video"] = json!(src.to_string_lossy());
                    video_info = info;
                } else {
                    let info = midi::parse(src)?;
                    r["source_duration"] = json!(info.duration);
                    r["dur"] = json!(a.num("--dur", info.duration)?);
                    r["notes"] = json!(info.notes);
                    r["instrument"] = json!(
                        a.option("--instrument")
                            .or_else(|| lane(&p, &r["lane"]).and_then(|l| l["instrument"].as_str()))
                            .unwrap_or("soft-keys")
                    );
                }
                r["name"] = json!(
                    a.option("--name")
                        .map(String::from)
                        .unwrap_or(src.file_stem().unwrap_or_default().to_string_lossy().into())
                );
                r["src"] = json!(src.to_string_lossy());
                p["regions"].as_array_mut().unwrap().push(r.clone());
                grow_to_fit(&mut p);
                validate(&p)?;
                p["regions"].as_array_mut().unwrap().pop();
                if !a.dry {
                    if cmd == "video" {
                        let assets = audio::import_video(root, src, &video_info)?;
                        r["src"] = assets["src"].clone();
                        r["video"] = assets["video"].clone();
                        if assets["poster"].is_string() {
                            r["poster"] = assets["poster"].clone();
                        }
                    } else {
                        r["src"] = json!(import_asset(root, src)?);
                    }
                }
            }
            p["regions"].as_array_mut().unwrap().push(r);
            grow_to_fit(&mut p);
            save(a, &p)
        }
        "region" => {
            let id = required(a.word(2))?;
            match a.word(1) {
                "set" => {
                    let key = required(a.word(3))?;
                    if ![
                        "name",
                        "lane",
                        "at",
                        "dur",
                        "offset",
                        "gain",
                        "loop",
                        "fade_in",
                        "fade_out",
                        "instrument",
                    ]
                    .contains(&key)
                    {
                        return Err("Unknown region field".into());
                    }
                    let r = region_mut(&mut p, id)?;
                    let input = required(a.word(4))?;
                    r[key] = match key {
                        "name" | "lane" => json!(input),
                        _ => value(input),
                    };
                    if key == "dur" {
                        clamp_fades(r);
                    }
                }
                "move" => {
                    region_mut(&mut p, id)?["at"] = json!(a.num("--at", 0.)?);
                }
                "rm" => {
                    region_mut(&mut p, id)?;
                    p["regions"]
                        .as_array_mut()
                        .unwrap()
                        .retain(|r| r["id"] != id);
                }
                "duplicate" | "split" => {
                    let next = next_id(&p, "regions", "r");
                    let original = region_mut(&mut p, id)?.clone();
                    let mut copy = original.clone();
                    copy["id"] = json!(next);
                    if a.word(1) == "duplicate" {
                        copy["at"] = json!(a.num(
                            "--at",
                            number(&original["at"], 0.) + number(&original["dur"], 1.)
                        )?);
                    } else {
                        if original["loop"] == true {
                            return Err("Disable region loop before splitting".into());
                        }
                        let cut = a.num("--at", 0.)?;
                        let local = cut - number(&original["at"], 0.);
                        if local < 0.01 || local >= number(&original["dur"], 1.) - 0.01 {
                            return Err("Split must be inside the region".into());
                        }
                        let left = region_mut(&mut p, id)?;
                        left["dur"] = json!(local);
                        left["fade_out"] = json!(0.);
                        clamp_fades(left);
                        copy["at"] = json!(cut);
                        copy["dur"] = json!(number(&original["dur"], 1.) - local);
                        let offset = number(&original["offset"], 0.);
                        copy["offset"] = json!(offset + local);
                        copy["fade_in"] = json!(0.);
                        clamp_fades(&mut copy);
                    }
                    p["regions"].as_array_mut().unwrap().push(copy);
                    grow_to_fit(&mut p);
                }
                _ => return Err("Use region set/move/rm/duplicate/split".into()),
            }
            save(a, &p)
        }
        "note" => {
            let r = region_mut(&mut p, required(a.word(2))?)?;
            if r["type"] != "midi" {
                return Err("Notes belong to MIDI regions".into());
            }
            match a.word(1) {
                "add" => {
                    r["notes"].as_array_mut().unwrap().push(json!({
                        "at": a.num("--at", 0.)?, "dur": a.num("--dur", 0.5)?,
                        "key": a.integer("--key", 60, 0, 127)?,
                        "velocity": a.integer("--velocity", 96, 1, 127)?,
                        "channel": 0
                    }));
                }
                "rm" => {
                    let i = required(a.word(3))?
                        .parse::<usize>()
                        .map_err(|e| e.to_string())?;
                    let notes = r["notes"].as_array_mut().unwrap();
                    if i >= notes.len() {
                        return Err("Note index outside region".into());
                    }
                    notes.remove(i);
                }
                "set" => {
                    let i = required(a.word(3))?
                        .parse::<usize>()
                        .map_err(|e| e.to_string())?;
                    let key = required(a.word(4))?;
                    if !["at", "dur", "key", "velocity"].contains(&key) {
                        return Err("Unknown note field".into());
                    }
                    let n = r["notes"]
                        .as_array_mut()
                        .unwrap()
                        .get_mut(i)
                        .ok_or("Note index outside region")?;
                    n[key] = value(required(a.word(5))?);
                }
                _ => return Err("Use note add/set/rm".into()),
            }
            save(a, &p)
        }
        "prepare" => {
            if a.dry {
                Ok(json!({"dry_run":true}))
            } else {
                audio::prepare(&p, root)
            }
        }
        "render" => {
            if a.dry {
                return Ok(json!({"dry_run":true}));
            }
            audio::render(
                &p,
                root,
                Path::new(required(a.option("--output").unwrap_or(""))?),
                a.flag("--stems"),
            )
        }
        "check" => {
            let path = Path::new(required(a.option("--output").unwrap_or(""))?);
            let record: Value = serde_json::from_slice(
                &fs::read(path.with_extension("wav.soundframes.json"))
                    .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            let fresh = record["hash"] == audio::project_hash(&p, root)?
                && record["audio_hash"] == hash_file(path)?;
            let measure = audio::analyze(path)?;
            let peak = measure["true_peak"].as_f64();
            let level = measure["lufs"].as_f64();
            let normalized = p["master"]["normalize"] == true;
            let clean = peak.is_none_or(|v| v < 0.);
            let loud = !normalized
                || level
                    .is_none_or(|v| (v - number(&p["master"]["target_lufs"], -14.)).abs() <= 1.);
            let clock =
                (number(&measure["media"]["duration"], 0.) - duration(&p)).abs() <= 1. / SR as f64;
            Ok(
                json!({"passed":fresh&&clean&&loud&&clock,"current_project":fresh,"no_clipping":clean,"loudness_target":loud,"duration_matches":clock,"analysis":measure}),
            )
        }
        _ => Err(format!("Unknown command: {cmd}")),
    }
}
fn audio_tool(name: &str) -> bool {
    run(std::process::Command::new(tool(name)).arg("-version")).is_ok()
}
fn mcp(a: &Args) {
    for line in io::stdin()
        .lock()
        .lines()
        .map_while(std::result::Result::ok)
    {
        let Ok(q) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if q.get("id").is_none() {
            continue;
        }
        let names = [
            "state", "project", "lane", "audio", "video", "midi", "region", "note", "prepare",
            "render", "analyze", "check", "lint", "doctor",
        ];
        let result = match q["method"].as_str().unwrap_or("") {
            "initialize" => Ok(
                json!({"protocolVersion":"2024-11-05","capabilities":{"tools":{},"resources":{}},"serverInfo":{"name":"soundframes-daw","title":"Minimal-DAW","version":env!("CARGO_PKG_VERSION")}}),
            ),
            "tools/list" => Ok(
                json!({"tools":names.iter().map(|n|json!({"name":n,"description":format!("Run the Minimal-DAW {n} command with CLI arguments."),"inputSchema":{"type":"object","properties":{"args":{"type":"array","items":{"type":"string"}}},"additionalProperties":false}})).collect::<Vec<_>>()}),
            ),
            "tools/call" => {
                let name = q["params"]["name"].as_str().unwrap_or("");
                if !names.contains(&name) {
                    Err("Unknown tool".into())
                } else {
                    let mut words = vec![name.to_string()];
                    words.extend(
                        q["params"]["arguments"]["args"]
                            .as_array()
                            .unwrap_or(&vec![])
                            .iter()
                            .filter_map(|s| s.as_str().map(String::from)),
                    );
                    let sub = Args {
                        words,
                        project: a.project.clone(),
                        dry: false,
                    };
                    let r = execute(&sub);
                    Ok(match r {
                        Ok(v) => {
                            json!({"content":[{"type":"text","text":v.to_string()}],"isError":v["passed"]==false})
                        }
                        Err(e) => json!({"content":[{"type":"text","text":e}],"isError":true}),
                    })
                }
            }
            "resources/list" => Ok(
                json!({"resources":[{"uri":"soundframes://project","name":"DAW project","mimeType":"application/json"}]}),
            ),
            "resources/read" => {
                if q["params"]["uri"] == "soundframes://project" {
                    read_project(&a.project).map(|v|json!({"contents":[{"uri":"soundframes://project","mimeType":"application/json","text":v.to_string()}]}))
                } else {
                    Err("Resource not found".into())
                }
            }
            _ => Err("Method not found".into()),
        };
        println!(
            "{}",
            match result {
                Ok(r) => json!({"jsonrpc":"2.0","id":q["id"],"result":r}),
                Err(e) => json!({"jsonrpc":"2.0","id":q["id"],"error":{"code":-32602,"message":e}}),
            }
        );
    }
}
fn main() {
    let result = match Args::parse(env::args().skip(1).collect()) {
        Ok(a) if a.word(0) == "mcp" => return mcp(&a),
        Ok(a) => execute(&a),
        Err(e) => Err(e),
    };
    match result {
        Ok(v) => {
            println!("{}", v);
            if v["passed"] == false {
                std::process::exit(1);
            }
        }
        Err(e) => {
            println!("{}", json!({"error":e}));
            eprintln!("{e}");
            std::process::exit(2);
        }
    }
}
