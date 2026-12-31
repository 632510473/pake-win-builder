use serde::Deserialize;
use tauri::{WebviewUrl, WebviewWindowBuilder};

const APP_CONFIG_JSON: &str = include_str!("../app-config.json");

#[derive(Debug, Deserialize)]
struct AppConfig {
    title: String,
    url: String,
    #[serde(default = "default_width")]
    width: f64,
    #[serde(default = "default_height")]
    height: f64,
    #[serde(default = "default_true")]
    resizable: bool,
    #[serde(default = "default_true")]
    hide_menu: bool,
    #[serde(default)]
    user_agent: Option<String>,
}

fn default_width() -> f64 {
    1280.0
}

fn default_height() -> f64 {
    800.0
}

fn default_true() -> bool {
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config: AppConfig =
        serde_json::from_str(APP_CONFIG_JSON).expect("failed to parse embedded app-config.json");

    let target_url: tauri::Url = config
        .url
        .parse()
        .expect("invalid target url in app-config.json");

    tauri::Builder::default()
        .setup(move |app| {
            let mut builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(target_url.clone()),
            )
            .title(&config.title)
            .inner_size(config.width, config.height)
            .min_inner_size(800.0, 600.0)
            .resizable(config.resizable)
            .center();

            if let Some(ua) = config.user_agent.as_deref() {
                if !ua.trim().is_empty() {
                    builder = builder.user_agent(ua.trim());
                }
            }

            let window = builder.build()?;
            if config.hide_menu {
                #[cfg(desktop)]
                let _ = window.remove_menu();
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
