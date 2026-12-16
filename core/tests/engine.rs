//! Regression tests against the actual CLI and files it publishes.
use serde_json::{Value, json};
use soundframes::{audio, model::*};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
};

struct Session(PathBuf);

impl Session {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "soundframes-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn run(&self, args: &str, code: i32) -> Value {
        let output = Command::new(env!("CARGO_BIN_EXE_soundframes"))
            .args(args.split_whitespace())
            .current_dir(&self.0)
            .output()
            .unwrap();
        assert_eq!(
            output.status.code(),
            Some(code),
            "{args}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap()
    }

    fn read(&self, file: &str) -> Vec<u8> {
        fs::read(self.0.join(file)).unwrap()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn missing_project_path_never_targets_current_directory() {
    let s = Session::new();
    s.run("init", 0);
    let before = s.read("soundframes.json");
    s.run("lane rm a1 --project", 2);
    s.run("lane rm a1 --project --json", 2);
    s.run("lane rm a1 --project=", 2);
    s.run("init --project=alternate", 0);
    s.run("lane rm a1 --project=alternate", 0);
    let alternate = s.run("state --project alternate", 0);
    assert_eq!(alternate["state"]["lanes"].as_array().unwrap().len(), 1);
    assert_eq!(s.read("soundframes.json"), before);
}

#[test]
fn invalid_integer_options_never_truncate_or_mutate() {
    let s = Session::new();
    s.run("init --bars 1.5", 2);
    s.run("init --bars 1e30", 2);
    s.run("init --bars 1", 0);
    s.run("midi new", 0);
    let before = s.read("soundframes.json");
    for option in ["--key -1", "--key 60.5", "--velocity 127.1", "--velocity"] {
        s.run(&format!("note add r1 {option}"), 2);
        assert_eq!(s.read("soundframes.json"), before);
    }
    s.run("note add r1 --key 0 --velocity 127", 0);
}

#[test]
fn names_are_text_even_when_they_parse_as_json() {
    let s = Session::new();
    s.run("init", 0);
    s.run("midi new", 0);
    s.run("project set name 1984", 0);
    s.run("lane set m1 name true", 0);
    let p = s.run("region set r1 name null", 0);
    assert_eq!(p["state"]["name"], "1984");
    assert_eq!(p["state"]["lanes"][1]["name"], "true");
    assert_eq!(p["state"]["regions"][0]["name"], "null");
}

#[test]
fn shortening_clamps_fades_and_loop_without_cutting_off_clips() {
    let s = Session::new();
    s.run("init", 0);
    s.run("midi new --dur 2", 0);
    s.run("region set r1 fade_in 1.5", 0);
    s.run("region set r1 fade_out 1.5", 0);
    s.run("project set bpm 240", 0);
    let p = s.run("project set bars 1", 0);
    assert_eq!(p["state"]["loop"]["end"], 4.);
    let p = s.run("region split r1 --at 0.25", 0);
    let clips = &p["state"]["regions"];
    assert_eq!(clips[0]["fade_in"], 0.25);
    assert_eq!(clips[0]["fade_out"], 0.);
    assert_eq!(clips[1]["offset"], 0.25);
    assert_eq!(clips[1]["fade_in"], 0.);
    assert_eq!(clips[1]["fade_out"], 0.75);
    let p = s.run("region set r2 dur 0.5", 0);
    assert_eq!(p["state"]["regions"][1]["fade_out"], 0.5);
    s.run("region duplicate r2", 0);
    s.run("project set bars 1", 2);
}

#[test]
fn bar_boundary_roundoff_does_not_add_a_silent_bar() {
    let mut p = new_project("Exact", 33., 5);
    p["regions"] = json!([{"at": 0., "dur": duration(&p)}]);
    grow_to_fit(&mut p);
    assert_eq!(p["bars"], 5);
    p["regions"][0]["dur"] = json!(duration(&p) + 1. / SR as f64);
    grow_to_fit(&mut p);
    assert_eq!(p["bars"], 6);
}

#[test]
fn export_checks_all_stem_paths_before_replacing_files() {
    let s = Session::new();
    let mut p = new_project("Stems", 240., 1);
    p["lanes"][0]["id"] = json!("mix");
    let output = s.0.join("song.wav");
    audio::render(&p, &s.0, &output, true).unwrap();
    let stem = s.0.join("song.stems/mix.wav");
    let wav = hound::WavReader::open(&stem).unwrap();
    assert_eq!(wav.spec(), audio::spec());
    assert_eq!(wav.duration(), SR);
    let before = s.read("song.stems/mix.wav");
    fs::write(&output, b"previous mix").unwrap();
    p["regions"] = json!([{
        "id":"r1", "type":"audio", "lane":"mix", "src":"song.stems/mix.wav",
        "at":0, "dur":1, "source_duration":1, "offset":0, "loop":false,
        "gain":0, "fade_in":0, "fade_out":0
    }]);
    let err = audio::render(&p, &s.0, &output, true).unwrap_err();
    assert!(err.contains("Cannot overwrite an imported source"), "{err}");
    assert_eq!(s.read("song.stems/mix.wav"), before);
    assert_eq!(s.read("song.wav"), b"previous mix");
}

#[test]
fn conflicting_stem_filenames_are_rejected_before_render() {
    let s = Session::new();
    let mut p = new_project("Collisions", 240., 1);
    for id in ["mix-float", "M1"] {
        p["lanes"][0]["id"] = json!(id);
        let err = audio::render(&p, &s.0, &s.0.join("song.wav"), true).unwrap_err();
        assert!(err.contains("Stem filename conflict"), "{err}");
    }
    assert!(!s.0.join(".soundframes").exists());
}
