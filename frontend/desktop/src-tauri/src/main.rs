// Without this, release builds on Windows also open a console window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod navigation;

use std::sync::atomic::{AtomicUsize, Ordering};

use navigation::{Destination, Navigation};
use serde::Serialize;
use tauri::{
    ipc::CapabilityBuilder,
    menu::{Menu, MenuItem, Submenu},
    webview::{DownloadEvent, NewWindowResponse},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

const RELOAD: &str = "reload";
static NEXT_WINDOW: AtomicUsize = AtomicUsize::new(1);

#[derive(Serialize)]
struct DesktopInfo {
    version: String,
    platform: &'static str,
}

/// The only command the hosted ERP may call. It exposes nothing about the user or their files.
#[tauri::command]
fn desktop_info(app: AppHandle) -> DesktopInfo {
    DesktopInfo {
        version: app.package_info().version.to_string(),
        platform: std::env::consts::OS,
    }
}

/// Reads a setting from the environment, then from the value compiled into this build.
macro_rules! setting {
    ($name:literal, $default:expr) => {
        std::env::var($name).unwrap_or_else(|_| option_env!($name).unwrap_or($default).to_owned())
    };
}

fn main() {
    let navigation = Navigation::new(
        &setting!("LUMIERE_DESKTOP_URL", "http://localhost:3000"),
        &setting!("LUMIERE_DESKTOP_SIGN_IN_ORIGINS", ""),
    )
    .unwrap_or_else(|error| {
        eprintln!("Lumiere desktop configuration error: {error}");
        std::process::exit(2);
    });

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![desktop_info])
        .menu(|app| {
            let menu = Menu::default(app)?;
            let reload = MenuItem::with_id(app, RELOAD, "Reload", true, Some("CmdOrCtrl+R"))?;
            menu.append(&Submenu::with_items(app, "Page", true, &[&reload])?)?;
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id() == RELOAD {
                let windows = app.webview_windows();
                if let Some(window) = windows.values().find(|w| w.is_focused().unwrap_or(false)) {
                    report(window.reload());
                }
            }
        })
        .setup(move |app| {
            // Linux systems without XDG folders have no Downloads path, and the
            // WebView then saves into the current directory. Make that the home folder.
            if app.path().download_dir().is_err() {
                std::env::set_current_dir(app.path().home_dir()?)?;
            }

            // Sign-in pages can load in the app but get no access to its commands.
            app.add_capability(
                CapabilityBuilder::new("hosted-erp")
                    .local(false)
                    .remote(format!(
                        "{}/*",
                        navigation.app_url().origin().ascii_serialization()
                    ))
                    .window("*")
                    .permission("allow-desktop-info"),
            )?;

            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("app", navigation.app_url().as_str())
                .finish();
            let shell_page = WebviewUrl::App(format!("index.html?{query}").into());
            open_window(app.handle(), "main", shell_page, navigation.clone())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run the Lumiere desktop app");
}

fn open_window(
    app: &AppHandle,
    label: &str,
    page: WebviewUrl,
    navigation: Navigation,
) -> tauri::Result<()> {
    let page_navigation = navigation.clone();
    let app_handle = app.clone();

    WebviewWindowBuilder::new(app, label, page)
        .title("Lumiere")
        .inner_size(1360.0, 860.0)
        .min_inner_size(480.0, 600.0)
        .on_navigation(move |url| match page_navigation.classify(url) {
            Destination::InApp => true,
            Destination::External => {
                open_externally(url);
                false
            }
            Destination::Blocked => false,
        })
        .on_new_window(move |url, _features| {
            if navigation.is_app_origin(&url) {
                let (app, navigation) = (app_handle.clone(), navigation.clone());
                let label = format!("page-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
                // Creating a window inside this handler deadlocks on Windows.
                std::thread::spawn(move || {
                    report(open_window(
                        &app,
                        &label,
                        WebviewUrl::External(url),
                        navigation,
                    ));
                });
            } else if navigation.classify(&url) != Destination::Blocked {
                open_externally(&url);
            }
            NewWindowResponse::Deny
        })
        .on_document_title_changed(|window, title| report(window.set_title(&title)))
        .on_download(|_webview, event| {
            // The WebView shows no download list, so reveal the saved file instead.
            match event {
                DownloadEvent::Finished {
                    path: Some(path),
                    success: true,
                    ..
                } => {
                    std::thread::spawn(move || {
                        report(tauri_plugin_opener::reveal_item_in_dir(path));
                    });
                }
                DownloadEvent::Finished { success: false, .. } => {
                    report(Err("a download did not finish"));
                }
                _ => {}
            }
            true
        })
        .build()?;
    Ok(())
}

fn open_externally(url: &Url) {
    report(tauri_plugin_opener::open_url(url, None::<&str>));
}

fn report<E: std::fmt::Display>(result: Result<(), E>) {
    if let Err(error) = result {
        eprintln!("Lumiere desktop: {error}");
    }
}
