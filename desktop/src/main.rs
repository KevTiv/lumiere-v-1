mod session;
mod ui;
mod window;

use gpui::{App, Application, Bounds, WindowBounds, WindowOptions, prelude::*, px, size};
use std::{cell::Cell, process::ExitCode, rc::Rc};

fn main() -> ExitCode {
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("Lumiere Desktop could not start its background runtime: {error}");
            return ExitCode::FAILURE;
        }
    };
    let handle = runtime.handle().clone();
    let startup_failed = Rc::new(Cell::new(false));
    let failure = Rc::clone(&startup_failed);
    Application::new().run(move |cx: &mut App| {
        window::bind_keys(cx);
        ui::form::bind_keys(cx);
        ui::modal::bind_keys(cx);
        cx.on_window_closed(|cx| {
            // Let the platform release its X11 state before requesting application quit.
            cx.spawn(async |cx| {
                let _ = cx.update(|cx| {
                    if cx.windows().is_empty() {
                        cx.quit();
                    }
                });
            })
            .detach();
        })
        .detach();

        let bounds = Bounds::centered(None, size(px(1190.), px(770.)), cx);
        if let Err(error) = cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(420.), px(420.))),
                app_id: Some("com.lumiere.erp.desktop".into()),
                ..Default::default()
            },
            |window, cx| {
                window.set_window_title("Lumiere Desktop");
                cx.new(|cx| window::DesktopWindow::new(handle, window, cx))
            },
        ) {
            eprintln!("Lumiere Desktop could not open a window: {error}");
            failure.set(true);
            cx.quit();
        } else {
            cx.activate(true);
        }
    });
    runtime.shutdown_background();
    if startup_failed.get() {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
