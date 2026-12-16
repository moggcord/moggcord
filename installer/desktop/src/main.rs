/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Moggcord Desktop: Discord's web app in a window of its own, with Moggcord's
//! web build loaded into it. It does not touch Discord's desktop app, so it
//! keeps working when that app becomes the native client (Phoenix), which no
//! JavaScript mod can load into.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use moggcord_installer_core::process;
use tauri::http::{header, Response, StatusCode};
use tauri::webview::{NewWindowResponse, PermissionKind, PermissionResponse};
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

mod web {
    include!(concat!(env!("OUT_DIR"), "/web.rs"));
}

const DISCORD: &str = "https://discord.com/app";
/// Where Discord's page finds Moggcord's styles and editor files.
const ASSETS: &str = if cfg!(windows) { "https://moggcord.localhost/" } else { "moggcord://localhost/" };

fn is_discord(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str().is_some_and(|host| host == "discord.com" || host.ends_with(".discord.com"))
}

fn is_app_page(url: &Url) -> bool {
    url.scheme() == "about" || url.scheme() == "tauri" || url.host_str().is_some_and(|host| host == "tauri.localhost" || host == "moggcord.localhost")
}

/// The script that loads Moggcord into Discord's page before Discord starts.
/// It hands the build the same details the browser extension gives it.
fn loader(version: &str) -> String {
    let bundle = web::FILES.iter().find(|(name, _)| *name == "extension.js").map(|(_, bytes)| String::from_utf8_lossy(bytes)).unwrap_or_default();
    let meta = format!(
        r#"{{"EXTENSION_VERSION":{version:?},"EXTENSION_BASE_URL":{ASSETS:?},"RENDERER_CSS_URL":{css:?}}}"#,
        css = format!("{ASSETS}extension.css")
    );
    let mut script = String::with_capacity(bundle.len() + 512);
    script.push_str("if (window.top === window && /(^|\\.)discord\\.com$/.test(location.hostname)) {\n");
    script.push_str("document.addEventListener(\"DOMContentLoaded\", () => window.postMessage({ type: \"vencord:meta\", meta: ");
    script.push_str(&meta);
    script.push_str(" }), { once: true });\n");
    script.push_str(&bundle);
    script.push_str("\n}\n");
    script
}

fn asset(path: &str) -> Response<Vec<u8>> {
    let name = path.trim_start_matches('/');
    let Some((_, bytes)) = web::FILES.iter().find(|(file, _)| *file == name) else {
        return Response::builder().status(StatusCode::NOT_FOUND).body(Vec::new()).unwrap();
    };
    let kind = match name.rsplit('.').next() {
        Some("js") => "text/javascript",
        Some("css") => "text/css",
        Some("ttf") => "font/ttf",
        Some("html") => "text/html",
        Some("json") => "application/json",
        _ => "application/octet-stream",
    };
    Response::builder()
        .header(header::CONTENT_TYPE, kind)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "https://discord.com")
        .body(bytes.to_vec())
        .unwrap()
}

/// Lets Discord's page load Moggcord's styles and plugin requests the way the
/// browser extension does, then opens Discord.
#[cfg(windows)]
fn open_discord(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
        use windows_core::HSTRING;
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let target = core.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, _| {
            target.Navigate(&HSTRING::from(DISCORD))
        }));
        if core.CallDevToolsProtocolMethod(&HSTRING::from("Page.setBypassCSP"), &HSTRING::from(r#"{"enabled":true}"#), &handler).is_err() {
            let _ = core.Navigate(&HSTRING::from(DISCORD));
        }
    });
}

#[cfg(not(windows))]
fn open_discord(window: &tauri::WebviewWindow) {
    let _ = window.navigate(Url::parse(DISCORD).unwrap());
}

fn open_outside(url: &Url) {
    if matches!(url.scheme(), "https" | "http" | "mailto") { let _ = process::open_external(url.as_str()); }
}

fn main() {
    let context = tauri::generate_context!();
    let version = context.package_info().version.to_string();
    tauri::Builder::default()
        .register_uri_scheme_protocol("moggcord", |_, request| asset(request.uri().path()))
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Moggcord")
                .inner_size(1280.0, 800.0)
                .min_inner_size(940.0, 500.0)
                .background_color(tauri::window::Color(9, 10, 16, 255))
                .use_https_scheme(true)
                .initialization_script(loader(&version))
                .on_navigation(|url| {
                    if is_discord(url) || is_app_page(url) { return true; }
                    open_outside(url);
                    false
                })
                .on_new_window(|url, _| {
                    // Discord's own pop-outs stay in the app; every other link opens in the browser.
                    if is_discord(&url) { return NewWindowResponse::Allow; }
                    open_outside(&url);
                    NewWindowResponse::Deny
                })
                .on_permission_request(|webview, kind| {
                    let trusted = webview.url().is_ok_and(|url| is_discord(&url));
                    match kind {
                        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::Notifications | PermissionKind::ClipboardRead if trusted => PermissionResponse::Allow,
                        _ => PermissionResponse::Default,
                    }
                })
                .build()?;
            open_discord(&window);
            Ok(())
        })
        .run(context)
        .unwrap_or_else(|error| {
            eprintln!("Moggcord Desktop could not start: {error}");
            std::process::exit(1);
        });
}
