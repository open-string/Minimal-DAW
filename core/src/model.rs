use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
};
pub type Result<T> = std::result::Result<T, String>;
pub const SR: u32 = 48000;
pub const LANE_TYPES: [&str; 3] = ["audio", "midi", "video"];
pub fn number(v: &Value, fallback: f64) -> f64 {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(fallback)
}
pub fn tool(name: &str) -> PathBuf {
    if let Ok(p) = std::env::var(format!("SOUNDFRAMES_{}", name.to_uppercase())) {
        return p.into();
    }
    for root in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let p = Path::new(root).join(name);
        if p.is_file() {
            return p;
        }
    }
    name.into()
}
pub fn run(c: &mut Command) -> Result<std::process::Output> {
    let o = c.output().map_err(|e| e.to_string())?;
    if !o.status.success() {
        return Err(format!(
            "{}: {}",
            c.get_program().to_string_lossy(),
            String::from_utf8_lossy(&o.stderr)
                .chars()
                .rev()
                .take(3000)
                .collect::<String>()
                .chars()
                .rev()
                .collect::<String>()
        ));
    }
    Ok(o)
}
pub fn hash_file(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut b = [0; 65536];
    loop {
        let n = file.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&b[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}
pub fn hash(v: &Value) -> String {
    format!("{:x}", Sha256::digest(serde_json::to_vec(v).unwrap()))
}
pub fn project_path(path: &Path) -> PathBuf {
    if path.is_dir() || path.extension().is_none() {
        path.join("soundframes.json")
    } else {
        path.into()
    }
}
pub fn resolve(root: &Path, src: &str) -> PathBuf {
    let p = Path::new(src);
    if p.is_absolute() {
        p.into()
    } else {
        root.join(p)
    }
}
// Publish complete files only. In particular, a failed copy must not leave an
// asset that a later import mistakes for a finished content-addressed copy.
fn atomic_write(path: &Path, write: impl FnOnce(&mut fs::File) -> io::Result<()>) -> Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let parent = path.parent().ok_or("Missing output filename")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let (temp, mut file) = loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let temp = parent.join(format!(".soundframes-{}-{id}.part", std::process::id()));
        match fs::File::create_new(&temp) {
            Ok(file) => break (temp, file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    };
    let result = write(&mut file);
    drop(file);
    result.and_then(|_| fs::rename(&temp, path)).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("{}: {e}", path.display())
    })
}
pub(crate) fn atomic_copy(src: &Path, dest: &Path) -> Result<()> {
    let mut source = fs::File::open(src).map_err(|e| format!("{}: {e}", src.display()))?;
    atomic_write(dest, |file| {
        file.set_permissions(source.metadata()?.permissions())?;
        io::copy(&mut source, file).map(|_| ())
    })
}
pub fn write_json(path: &Path, value: &Value) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    atomic_write(path, |file| file.write_all(&bytes))
}
pub fn read_project(path: &Path) -> Result<Value> {
    let p: Value =
        serde_json::from_slice(&fs::read(project_path(path)).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    if p["kind"] != "minimal-daw" || p["version"] != 1 {
        return Err("Minimal-DAW cannot open this project format. Create a new project and import your media. The original file is unchanged.".into());
    }
    validate(&p)?;
    Ok(p)
}
pub fn new_project(name: &str, bpm: f64, bars: u64) -> Value {
    json!({"kind":"minimal-daw","version":1,"name":name,"sr":SR,"bpm":bpm,"beats_per_bar":4,"bars":bars,
      "lanes":[{"id":"a1","type":"audio","name":"Audio 1","gain":0,"pan":0,"muted":false,"solo":false},{"id":"m1","type":"midi","name":"Soft Keys","gain":0,"pan":0,"muted":false,"solo":false}],
      "regions":[],"master":{"gain":-3,"normalize":false,"target_lufs":-14,"ceiling":-1},"loop":{"enabled":false,"start":0,"end":(bars*4).min(16)}})
}
pub fn duration(p: &Value) -> f64 {
    number(&p["bars"], 16.) * 4. * 60. / number(&p["bpm"], 120.)
}
pub fn lane<'a>(p: &'a Value, id: &Value) -> Option<&'a Value> {
    p["lanes"].as_array()?.iter().find(|l| l["id"] == *id)
}
pub fn audible(p: &Value, l: &Value) -> bool {
    l["muted"] != true
        && (l["solo"] == true
            || !p["lanes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|l| l["solo"] == true))
}
pub fn next_id(p: &Value, collection: &str, prefix: &str) -> String {
    let mut n = 1;
    loop {
        let id = format!("{prefix}{n}");
        if !p[collection]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["id"] == id)
        {
            return id;
        }
        n += 1;
    }
}
fn bounded(v: &Value, lo: f64, hi: f64) -> bool {
    v.as_f64()
        .is_some_and(|n| n.is_finite() && n >= lo && n <= hi)
}
pub fn validate(p: &Value) -> Result<()> {
    if p["kind"] != "minimal-daw" || p["version"] != 1 || p["sr"] != SR {
        return Err("Invalid DAW project version or sample rate".into());
    }
    if p.get("video").is_some() || p.get("pack").is_some() || p.get("captions").is_some() {
        return Err("DAW projects contain only audio and MIDI".into());
    }
    if !bounded(&p["bpm"], 30., 300.)
        || p["beats_per_bar"] != 4
        || !p["bars"].as_u64().is_some_and(|n| (1..=512).contains(&n))
        || duration(p) > 3600.
    {
        return Err("Use 30–300 BPM, 4/4, 1–512 bars, at most one hour".into());
    }
    let lanes = p["lanes"].as_array().ok_or("lanes must be an array")?;
    if lanes.len() > 64 {
        return Err("Maximum 64 lanes".into());
    }
    let mut ids = std::collections::HashSet::new();
    for l in lanes {
        let id = l["id"].as_str().ok_or("Lane id required")?;
        if id.is_empty()
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
            || !ids.insert(id)
        {
            return Err("Lane IDs must be unique".into());
        }
        if !LANE_TYPES.contains(&l["type"].as_str().unwrap_or("")) {
            return Err("Lane type must be audio, midi or video".into());
        }
        if l.get("instrument").is_some_and(|instrument| {
            l["type"] != "midi"
                || !["soft-keys", "warm-pad", "round-bass"]
                    .contains(&instrument.as_str().unwrap_or(""))
        }) {
            return Err("Unknown lane instrument".into());
        }
        if !bounded(&l["gain"], -60., 12.)
            || !bounded(&l["pan"], -1., 1.)
            || !l["muted"].is_boolean()
            || !l["solo"].is_boolean()
        {
            return Err("Invalid lane gain, pan, mute or solo".into());
        }
    }
    let mut plugin_ids = std::collections::HashSet::new();
    for l in lanes.iter().chain(std::iter::once(&p["master"])) {
        if let Some(value) = l.get("plugins") {
            let plugins = value.as_array().ok_or("plugins must be an array")?;
            if plugins.len() > 16 {
                return Err("Maximum 16 plugins per chain".into());
            }
            let mut instruments = 0;
            for (index, plugin) in plugins.iter().enumerate() {
                let id = plugin["id"].as_str().ok_or("Plugin ID required")?;
                if id.is_empty() || !plugin_ids.insert(id) {
                    return Err("Plugin IDs must be unique".into());
                }
                let path = plugin["path"].as_str().ok_or("Plugin path required")?;
                if !Path::new(path).is_absolute()
                    || Path::new(path)
                        .extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.to_lowercase())
                        != Some("vst3".into())
                {
                    return Err("Use an absolute .vst3 bundle path".into());
                }
                if !plugin["cid"]
                    .as_str()
                    .is_some_and(|s| s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit()))
                    || !plugin["instrument"].is_boolean()
                    || !plugin["bypass"].is_boolean()
                    || !plugin["state"].is_object()
                {
                    return Err("Invalid VST3 configuration".into());
                }
                for key in ["component", "controller"] {
                    if plugin["state"]
                        .get(key)
                        .is_some_and(|v| v.as_str().is_none_or(|s| s.len() > 90_000_000))
                    {
                        return Err("Invalid or oversized VST3 state".into());
                    }
                }
                if plugin["instrument"] == true {
                    instruments += 1;
                    if l["type"] != "midi" || index != 0 || instruments > 1 {
                        return Err("Use one VST3 instrument at the start of a MIDI lane".into());
                    }
                }
            }
        }
    }
    let regions = p["regions"].as_array().ok_or("regions must be an array")?;
    if regions.len() > 512 {
        return Err("Maximum 512 regions".into());
    }
    let mut ids = std::collections::HashSet::new();
    for r in regions {
        let id = r["id"].as_str().ok_or("Region id required")?;
        if id.is_empty()
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
            || !ids.insert(id)
        {
            return Err("Region IDs must be unique".into());
        }
        let l = lane(p, &r["lane"]).ok_or("Region lane does not exist")?;
        if l["type"] != r["type"] {
            return Err("Region and lane types must match".into());
        }
        if !bounded(&r["source_duration"], 0.01, 3600.) {
            return Err("Invalid source duration".into());
        }
        let d = number(&r["dur"], 0.);
        let at = number(&r["at"], -1.);
        if !bounded(&r["at"], 0., duration(p))
            || !bounded(&r["dur"], 0.01, 3600.)
            || at + d > duration(p) + 0.0001
            || !bounded(&r["offset"], 0., 3600.)
        {
            return Err(format!("{id}: region must fit within the project"));
        }
        if !bounded(&r["gain"], -60., 12.)
            || !bounded(&r["fade_in"], 0., d)
            || !bounded(&r["fade_out"], 0., d)
            || !r["loop"].is_boolean()
        {
            return Err(format!("{id}: invalid gain, fade or loop"));
        }
        if r["type"] == "audio" || r["type"] == "video" {
            if !r["src"].is_string() {
                return Err("Audio source missing".into());
            }
            // A video clip mixes like audio (its sound is demuxed into `src` at import) and
            // additionally carries the picture file the browser previews.
            if r["type"] == "video" && r["video"].as_str().is_none_or(str::is_empty) {
                return Err("Video source missing".into());
            }
        } else {
            if !["soft-keys", "warm-pad", "round-bass"]
                .contains(&r["instrument"].as_str().unwrap_or(""))
            {
                return Err("Unknown MIDI instrument".into());
            }
            let notes = r["notes"].as_array().ok_or("MIDI notes must be an array")?;
            if notes.len() > 10000 {
                return Err("Maximum 10000 notes per region".into());
            }
            for n in notes {
                if !bounded(&n["at"], 0., 3600.)
                    || !bounded(&n["dur"], 0.001, 3600.)
                    || number(&n["at"], 0.) + number(&n["dur"], 0.) > 3600.
                    || n["key"].as_u64().is_none_or(|k| k > 127)
                    || !n["velocity"]
                        .as_u64()
                        .is_some_and(|v| (1..=127).contains(&v))
                    || n["channel"].as_u64().is_none_or(|c| c >= 16)
                {
                    return Err("Invalid MIDI note".into());
                }
            }
        }
    }
    if !bounded(&p["master"]["gain"], -60., 6.)
        || !bounded(&p["master"]["target_lufs"], -24., -9.)
        || !bounded(&p["master"]["ceiling"], -6., -0.1)
        || !p["master"]["normalize"].is_boolean()
    {
        return Err("Invalid master controls".into());
    }
    if !p["loop"]["enabled"].is_boolean()
        || !bounded(&p["loop"]["start"], 0., number(&p["bars"], 16.) * 4.)
        || !bounded(
            &p["loop"]["end"],
            number(&p["loop"]["start"], 0.) + 0.25,
            number(&p["bars"], 16.) * 4.,
        )
    {
        return Err("Loop range must fit within the project in beats".into());
    }
    Ok(())
}
pub fn import_asset(root: &Path, src: &Path) -> Result<String> {
    let src = fs::canonicalize(src).map_err(|e| e.to_string())?;
    let relative = format!(
        "assets/{}-{}",
        &hash_file(&src)?[..16],
        src.file_name().unwrap().to_string_lossy()
    );
    let out = root.join(&relative);
    if !out.exists() {
        atomic_copy(&src, &out)?;
    }
    Ok(relative)
}
pub fn grow_to_fit(p: &mut Value) {
    let end = p["regions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| number(&r["at"], 0.) + number(&r["dur"], 0.))
        .fold(0., f64::max);
    // A clip ending exactly on the bar line can round a few ulps above it.
    let bars = (end / (240. / number(&p["bpm"], 120.)) - 1e-9)
        .ceil()
        .max(number(&p["bars"], 16.)) as u64;
    p["bars"] = json!(bars);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_write_preserves_previous_file_and_cleans_up() {
        let root = std::env::temp_dir().join(format!("sf-write-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("soundframes.json");
        fs::write(&path, b"original").unwrap();
        let result = atomic_write(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("simulated write failure"))
        });
        assert!(result.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_file(path).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn independent_clock() {
        let p = new_project("Blank", 120., 16);
        assert_eq!(duration(&p), 32.);
        assert!(validate(&p).is_ok());
        assert!(p.get("video").is_none());
    }
    #[test]
    fn video_lanes_carry_a_video_source() {
        let mut p = new_project("Blank", 120., 16);
        p["lanes"][0]["type"] = json!("video");
        assert!(validate(&p).is_ok());
        p["regions"] = json!([{"id":"r1","lane":"a1","type":"video","name":"Shot","at":0,"dur":2,"offset":0,"gain":0,"loop":false,"fade_in":0,"fade_out":0,"source_duration":2,"src":"assets/shot.sound.wav"}]);
        assert!(validate(&p).is_err());
        p["regions"][0]["video"] = json!("assets/shot.mp4");
        assert!(validate(&p).is_ok());
        p["lanes"][0]["type"] = json!("film");
        assert!(validate(&p).is_err());
    }
    #[test]
    fn solo_and_mute() {
        let mut p = new_project("Blank", 120., 16);
        p["lanes"][1]["solo"] = json!(true);
        assert!(!audible(&p, &p["lanes"][0]));
        assert!(audible(&p, &p["lanes"][1]));
        p["lanes"][1]["muted"] = json!(true);
        assert!(!audible(&p, &p["lanes"][1]));
    }
}
