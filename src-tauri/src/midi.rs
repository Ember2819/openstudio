//! MIDI input. The system webviews on Linux and macOS have no Web MIDI, so devices are opened here and their messages
//! streamed to the page (src/midi.js). Every input is connected; devices that come and go are picked up as they do.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use midir::{Ignore, MidiInput, MidiInputConnection};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

const SCAN_EVERY: Duration = Duration::from_secs(2);
const CLIENT: &str = "OpenStudio";

#[derive(Clone, Serialize)]
pub struct Device {
    id: String,
    name: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Devices { devices: Vec<Device> },
    Message { id: String, data: Vec<u8> },
}

type Page = Arc<Mutex<Option<Channel<Event>>>>;

#[derive(Default)]
pub struct Midi {
    /// The page that listens; a reloaded page replaces the previous one.
    page: Page,
    scanning: Mutex<bool>,
}

fn send(page: &Page, event: Event) {
    if let Some(page) = &*page.lock().unwrap() {
        let _ = page.send(event);
    }
}

fn devices(input: &MidiInput) -> Vec<Device> {
    let ports = input.ports().into_iter();
    ports
        .filter_map(|p| Some(Device { id: p.id(), name: input.port_name(&p).ok()? }))
        // "Midi Through" only echoes what other programs send to it
        .filter(|d| !d.name.starts_with("Midi Through"))
        .collect()
}

fn connect(page: &Page, id: &str, name: &str) -> Result<MidiInputConnection<()>, String> {
    let mut input = MidiInput::new(CLIENT).map_err(|e| e.to_string())?;
    // clock and active sensing arrive many times a second and nothing here uses them
    input.ignore(Ignore::All);
    let port = input.find_port_by_id(id).ok_or("the device is gone")?;
    let (page, id) = (page.clone(), id.to_string());
    input.connect(&port, name, move |_, data, _| send(&page, Event::Message { id: id.clone(), data: data.to_vec() }), ()).map_err(|e| e.to_string())
}

fn scan(input: MidiInput, page: Page) {
    let mut open: HashMap<String, Option<MidiInputConnection<()>>> = HashMap::new();
    loop {
        let devices = devices(&input);
        let before = open.len();
        open.retain(|id, _| devices.iter().any(|d| d.id == *id));
        let mut changed = open.len() != before;
        for d in &devices {
            if !open.contains_key(&d.id) {
                let conn = connect(&page, &d.id, &d.name).map_err(|err| eprintln!("[midi] could not open {}: {err}", d.name)).ok();
                open.insert(d.id.clone(), conn);
                changed = true;
            }
        }
        if changed {
            send(&page, Event::Devices { devices });
        }
        std::thread::sleep(SCAN_EVERY);
    }
}

/// Start listening. Fails when the system has no MIDI support (a Linux without the ALSA sequencer, say).
#[tauri::command]
pub fn midi_open(on_event: Channel<Event>, midi: State<'_, Midi>) -> Result<Vec<Device>, String> {
    let input = MidiInput::new(CLIENT).map_err(|e| e.to_string())?;
    let devices = devices(&input);
    *midi.page.lock().unwrap() = Some(on_event);
    let mut scanning = midi.scanning.lock().unwrap();
    if !*scanning {
        *scanning = true;
        let page = midi.page.clone();
        std::thread::spawn(move || scan(input, page));
    }
    Ok(devices)
}
