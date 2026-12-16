/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! The Moggcord Installer window for Windows, macOS and Linux.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use moggcord_installer_core::discord::{self, Target};
use moggcord_installer_core::job::{Job, Operator, Started, Status};
use moggcord_installer_core::paths::Paths;
use moggcord_installer_core::{log, process};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};

/// The window's view of the installer update.
#[derive(Clone, Serialize)]
struct UpdateView {
    state: &'static str,
    message: String,
    percent: f64,
    error: String,
}

struct Installer {
    job: Job,
    operator: Arc<dyn Operator>,
    paths: Paths,
    /// Only the Windows installer updates itself; the others come with their package.
    updates_enabled: bool,
    update: Arc<Mutex<UpdateView>>,
    update_started: AtomicBool,
    closing: Arc<AtomicBool>,
}

impl Installer {
    fn updating(&self) -> bool {
        self.update_started.load(Ordering::SeqCst)
            && !matches!(self.update.lock().unwrap().state, "current" | "unavailable")
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum Resolved {
    Found { success: bool, target: Target },
    Failed { success: bool, error: String },
}

#[derive(Serialize)]
struct Inspection {
    installed: bool,
    #[serde(rename = "otherMod")]
    other_mod: bool,
}

#[tauri::command]
async fn detect(installer: State<'_, Installer>) -> Result<Vec<Target>, String> {
    let paths = installer.paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if cfg!(windows) {
            let local = paths.local_dir.parent().map(std::path::Path::to_path_buf).unwrap_or_default();
            discord::detect_windows(&local)
        } else {
            discord::detect_unix(std::env::consts::OS, &moggcord_installer_core::paths::home_dir(), &paths.data_dir)
        }
    }).await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn resolve(path: String) -> Resolved {
    match tauri::async_runtime::spawn_blocking(move || discord::resolve(&path)).await {
        Ok(Ok(target)) => Resolved::Found { success: true, target },
        Ok(Err(error)) => Resolved::Failed { success: false, error: error.to_string() },
        Err(error) => Resolved::Failed { success: false, error: error.to_string() },
    }
}

#[tauri::command]
async fn inspect(path: String) -> Result<Inspection, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if cfg!(windows) {
            let resources = std::path::Path::new(&path);
            let installed = discord::is_injected_windows(resources);
            Ok(Inspection { installed, other_mod: !installed && discord::is_third_party_mod_windows(resources) })
        } else {
            discord::resolve_unix(&path, std::env::consts::OS).map(|target| Inspection { installed: target.installed, other_mod: target.other_mod })
                .map_err(|error| error.to_string())
        }
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn browse(app: tauri::AppHandle) -> String {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title("Choose your Discord installation folder").blocking_pick_folder()
            .and_then(|folder| folder.into_path().ok()).map(|path| path.to_string_lossy().to_string()).unwrap_or_default()
    }).await.unwrap_or_default()
}

#[tauri::command]
fn start_operation(installer: State<'_, Installer>, action: String, path: String, replace_other_mod: bool) -> Started {
    if installer.updating() { return Started::refused("Please wait for the installer update to finish."); }
    installer.job.start(installer.operator.clone(), &action, path, replace_other_mod)
}

#[tauri::command]
fn operation_status(installer: State<'_, Installer>) -> Status {
    installer.job.status()
}

#[tauri::command]
fn start_installer_update(app: tauri::AppHandle, installer: State<'_, Installer>) -> bool {
    if !installer.updates_enabled || installer.update_started.swap(true, Ordering::SeqCst) { return false; }
    #[cfg(windows)]
    {
        let view = installer.update.clone();
        let closing = installer.closing.clone();
        std::thread::spawn(move || {
            use moggcord_installer_core::self_update::{self, Updater};
            use moggcord_installer_core::version::Version;
            let current = Version::parse(&app.package_info().version.to_string()).unwrap_or_else(|| Version::parse("0.0.0").unwrap());
            let updater = Updater {
                api: format!("https://api.github.com/repos/{}", moggcord_installer_core::REPOSITORY),
                downloads: format!("https://github.com/{}/releases/download", moggcord_installer_core::REPOSITORY),
                current,
                cache: Paths::current().local_dir.parent().map(|local| local.join("MoggcordInstaller").join("updates")).unwrap_or_default(),
                cancelled: &closing,
            };
            let report = |status: self_update::UpdateStatus| {
                *view.lock().unwrap() = UpdateView { state: status.state, message: status.message, percent: status.percent, error: status.error };
            };
            if updater.run(&report, &|path| self_update::launch(path, &closing)) { app.exit(0); }
        });
    }
    #[cfg(not(windows))]
    let _ = app;
    true
}

#[tauri::command]
fn installer_update_status(installer: State<'_, Installer>) -> UpdateView {
    installer.update.lock().unwrap().clone()
}

#[tauri::command]
fn open_log() {
    let Some(file) = log::file() else { return };
    let target = if file.exists() { file.to_path_buf() } else { file.parent().map(std::path::Path::to_path_buf).unwrap_or_default() };
    if let Err(error) = process::open_external(&target.to_string_lossy()) { log::write(format!("The installer log could not be opened: {error}")); }
}

#[tauri::command]
fn open_url(url: String) {
    // The window only links to Moggcord's GitHub pages.
    if url.starts_with("https://github.com/moggcord/") || url.starts_with("https://github.com/caedesdev/") {
        let _ = process::open_external(&url);
    }
}

#[tauri::command]
fn minimize(window: tauri::WebviewWindow) { let _ = window.minimize(); }

#[tauri::command]
fn close(app: tauri::AppHandle, installer: State<'_, Installer>) {
    if !installer.job.is_running() {
        installer.closing.store(true, Ordering::SeqCst);
        app.exit(0);
    }
}

#[tauri::command]
fn drag(window: tauri::WebviewWindow) { let _ = window.start_dragging(); }

#[tauri::command]
fn page_ready(_ready_event: State<'_, ReadyEvent>) {
    #[cfg(windows)]
    if let Some(name) = _ready_event.0.lock().unwrap().take() { moggcord_installer_core::self_update::signal_ready(&name); }
}

/// The event an older installer waits on before it hands over.
struct ReadyEvent(Mutex<Option<String>>);

/// Gives the page the same `window.moggcord` the previous installers offered.
fn bridge(version: &str, updates: bool) -> String {
    include_str!("bridge.js")
        .replace("__VERSION__", &serde_json::to_string(version).unwrap())
        .replace("__UPDATES__", if updates { "true" } else { "false" })
}

fn flag(arguments: &[String], name: &str) -> bool {
    arguments.iter().any(|argument| argument.eq_ignore_ascii_case(name))
}

fn value(arguments: &[String], name: &str) -> Option<String> {
    arguments.windows(2).find(|pair| pair[0].eq_ignore_ascii_case(name)).map(|pair| pair[1].clone())
}

#[cfg(windows)]
mod platform {
    use super::*;
    use moggcord_installer_core::dist::{Releases, Source};
    use moggcord_installer_core::windows::{WindowsDiscord, WindowsOperator};

    pub static BUNDLED: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/moggcord-dist.zip"));

    pub fn operator(_: &tauri::App, paths: &Paths, version: &str) -> Arc<dyn Operator> {
        let local_override = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.join("dist")));
        Arc::new(WindowsOperator {
            paths: paths.clone(),
            source: Source { releases: Releases::default(), version: version.into(), bundled: BUNDLED, local_override },
            control: WindowsDiscord,
        })
    }

    /// Console modes used by the release pipeline and scripted installs.
    pub fn command_line(arguments: &[String], version: &str, _resources: &std::path::Path) -> Option<i32> {
        if flag(arguments, "--verify-bundle") {
            return Some(match moggcord_installer_core::build_info::verify_zip(BUNDLED, version) {
                Ok(report) => {
                    if let Some(file) = value(arguments, "--report") { let _ = std::fs::write(file, &report); }
                    println!("{report}");
                    0
                }
                Err(error) => { eprintln!("{error}"); 1 }
            });
        }
        if flag(arguments, "--auto") || flag(arguments, "-auto") {
            return Some(auto_install(version));
        }
        None
    }

    fn auto_install(version: &str) -> i32 {
        use moggcord_installer_core::job::Action;
        let paths = Paths::current();
        println!("[Moggcord] Detecting Discord...");
        let local = paths.local_dir.parent().map(std::path::Path::to_path_buf).unwrap_or_default();
        let installs = discord::detect_windows(&local);
        let Some(target) = ["Discord", "Discord PTB", "Discord Canary", "Discord Dev"].iter()
            .find_map(|name| installs.iter().find(|install| install.name == *name)).or(installs.first()).cloned() else {
            eprintln!("[Moggcord] No Discord installation found.");
            return 1;
        };
        println!("[Moggcord] Target: {} ({})", target.name, target.path.display());
        let operator = WindowsOperator {
            paths: paths.clone(),
            source: Source { releases: Releases::default(), version: version.into(), bundled: BUNDLED, local_override: None },
            control: WindowsDiscord,
        };
        if target.installed {
            println!("[Moggcord] Already injected. Starting Discord...");
            moggcord_installer_core::windows::DiscordControl::start(&WindowsDiscord, &target.path);
            return 0;
        }
        println!("[Moggcord] Downloading latest Moggcord and injecting...");
        match operator.run(Action::Install, &target.path.to_string_lossy(), false, &moggcord_installer_core::LogProgress) {
            Ok(_) => { println!("[Moggcord] Done."); 0 }
            Err(error) => { eprintln!("[Moggcord] Injection failed: {error}"); 1 }
        }
    }

    /// Lets console modes print when started from a terminal.
    pub fn attach_console() {
        use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        unsafe { AttachConsole(ATTACH_PARENT_PROCESS); }
    }

    pub fn fatal(message: &str) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let text: Vec<u16> = message.encode_utf16().chain([0]).collect();
        let title: Vec<u16> = "Moggcord Installer".encode_utf16().chain([0]).collect();
        unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR); }
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use moggcord_installer_core::unix::{SystemDiscord, UnixOperator};

    pub fn operator(app: &tauri::App, paths: &Paths, version: &str) -> Arc<dyn Operator> {
        let resources = app.path().resource_dir().unwrap_or_default();
        let helper = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.join("moggcord-patch"))).unwrap_or_default();
        Arc::new(UnixOperator {
            paths: paths.clone(),
            os: std::env::consts::OS.into(),
            bundled: resources.join("desktop"),
            version: version.into(),
            control: SystemDiscord { helper, paths: paths.clone() },
        })
    }

    pub fn command_line(arguments: &[String], version: &str, resources: &std::path::Path) -> Option<i32> {
        if flag(arguments, "--verify-package") {
            return Some(match moggcord_installer_core::build_info::verify_dir(&resources.join("desktop"), Some(version)) {
                Ok(_) => { println!("{}", serde_json::json!({ "version": version, "platform": std::env::consts::OS, "verified": true })); 0 }
                Err(error) => { eprintln!("The installer package does not contain the verified desktop build: {error}"); 1 }
            });
        }
        None
    }

    pub fn attach_console() {}

    pub fn fatal(message: &str) { eprintln!("{message}"); }
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let context = tauri::generate_context!();
    let version = context.package_info().version.to_string();
    let paths = Paths::current();
    log::init(paths.log_file());

    if arguments.iter().any(|argument| argument.starts_with("--verify") || argument.eq_ignore_ascii_case("--auto") || argument.eq_ignore_ascii_case("-auto")) {
        platform::attach_console();
        let resources = tauri::utils::platform::resource_dir(context.package_info(), &tauri::Env::default()).unwrap_or_default();
        if let Some(code) = platform::command_line(&arguments, &version, &resources) { std::process::exit(code); }
    }
    log::write(format!("Moggcord Installer {version} started on {} {}.", std::env::consts::OS, std::env::consts::ARCH));

    let updates_enabled = cfg!(windows) && !flag(&arguments, "--skip-installer-update");
    let ready_event = value(&arguments, "--installer-update-ready");
    let script = bridge(&version, updates_enabled);
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ReadyEvent(Mutex::new(ready_event)))
        .invoke_handler(tauri::generate_handler![detect, resolve, inspect, browse, start_operation, operation_status,
            start_installer_update, installer_update_status, open_log, open_url, minimize, close, drag, page_ready])
        .setup(move |app| {
            let operator = platform::operator(app, &paths, &version);
            app.manage(Installer {
                job: Job::default(), operator, paths: paths.clone(), updates_enabled,
                update: Arc::new(Mutex::new(UpdateView { state: "checking", message: "Checking for a newer installer…".into(), percent: 0.0, error: String::new() })),
                update_started: AtomicBool::new(false), closing: Arc::new(AtomicBool::new(false)),
            });
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Moggcord Installer")
                .inner_size(960.0, 720.0)
                .min_inner_size(800.0, 640.0)
                .decorations(false)
                .center()
                .background_color(tauri::window::Color(9, 10, 16, 255))
                .initialization_script(&script)
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let installer = window.state::<Installer>();
                if installer.job.is_running() { api.prevent_close(); } else { installer.closing.store(true, Ordering::SeqCst); }
            }
        })
        .run(context);
    if let Err(error) = result {
        log::write(format!("The installer window could not open: {error}"));
        platform::fatal(if cfg!(windows) {
            "Microsoft Edge WebView2 Runtime is required to run the Moggcord Installer but was not found on your system.\n\nPlease download and install it from:\nhttps://aka.ms/webview2\n\nAfter installing, restart the Moggcord Installer."
        } else { "The installer window could not open. Install WebKitGTK 4.1 and try again." });
        std::process::exit(1);
    }
}
