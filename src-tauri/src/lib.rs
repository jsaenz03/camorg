// Camog Tauri shell. Storage is delegated to tauri-plugin-sql (SQLite) and
// tauri-plugin-fs (photo files). App-level Rust commands: photo-directory
// scope grants and the phone-camera tether server.

mod backup_keychain;
mod diagnostics;
mod db_restore;
mod licence_activation;
mod licence_device;
mod photo_crypto;
mod provenance;
mod remote_camera;
mod report;

use std::path::{Component, Path};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, Wry};
use tauri_plugin_sql::{Builder as SqlBuilder, Migration, MigrationKind};
use tauri_plugin_fs::FsExt;

/// Tray + window-close behaviour, shared between the Rust shell and the
/// webview. The stored setting lives in the settings table (web-owned);
/// the webview pushes it here on every settings load/change. The window
/// close handler must answer synchronously, so it reads this cached flag
/// rather than the database.
struct TrayPrefs {
  close_to_tray: AtomicBool,
  /// Filled once the tray exists in setup(): the summary menu line and the
  /// tray handle that `update_tray_summary` keeps fresh.
  summary_item: Mutex<Option<MenuItem<Wry>>>,
  tray: Mutex<Option<TrayIcon<Wry>>>,
}

/// Un-hide, un-minimise and focus the main window. The tray icon click, the
/// tray "Open Camog" item and the single-instance callback all land here.
fn show_main_window(app: &tauri::AppHandle) {
  if let Some(webview) = app.get_webview_window("main") {
    let _ = webview.show();
    let _ = webview.unminimize();
    let _ = webview.set_focus();
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let migrations = app_migrations();

  // Grants the fs plugin runtime access to a user-chosen photo directory
  // (e.g. a cloud-synced folder outside the app data dir). Capability scopes
  // are static, so a persisted custom dir must be re-granted on every launch.
  //
  // Trust boundary: the webview supplies the path string. Since the
  // internal disk-safety audit (finding M3), the folder
  // dialog itself runs Rust-side (choose_photos_directory), which records
  // the approved directory in an app-data file; the webview-callable
  // command only honours paths that file already approves. A compromised
  // webview can re-grant an approved folder (history capped at ten) but
  // can never widen the scope to a new one. First launch after that change
  // seeds the approval from the webview's persisted preference — the same
  // validation the old command applied, so the one-time carry-over grants
  // nothing the previous build didn't.
  // ponytail: that single first-call seed still trusts the webview; after
  // the approval file exists it is closed. Upgrade path: prompt existing
  // custom-folder installs to re-pick once instead of seeding.
  fn approved_photos_dirs_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app
      .path()
      .app_data_dir()
      .map(|d| d.join("approved-photos-dirs"))
      .map_err(|e| format!("could not resolve the app data dir: {e}"))
  }

  fn read_approved_photos_dirs(app: &tauri::AppHandle) -> Vec<String> {
    match approved_photos_dirs_path(app) {
      Ok(path) => std::fs::read_to_string(path)
        .map(|text| {
          text
            .lines()
            .map(str::to_string)
            .filter(|line| !line.is_empty())
            .collect()
        })
        .unwrap_or_default(),
      Err(_) => Vec::new(),
    }
  }

  fn write_approved_photos_dirs(app: &tauri::AppHandle, dirs: &[String]) -> Result<(), String> {
    let path = approved_photos_dirs_path(app)?;
    if let Some(dir) = path.parent() {
      std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, dirs.join("\n")).map_err(|e| e.to_string())
  }

  fn photos_dir_deny(app: &tauri::AppHandle, path: &str) -> Result<(), String> {
    // Every refusal is recorded so Settings → Diagnostics can explain why a
    // custom photos folder stopped working.
    let deny = |msg: String| -> Result<(), String> {
      diagnostics::record(diagnostics::Level::Error, "grant-directory", &msg, None);
      Err(msg)
    };
    // Refuse anything but an existing, non-root, non-home directory so the
    // fs scope can never be handed to the whole disk.
    let p = Path::new(path);
    if !p.is_absolute() {
      return deny("Path must be absolute".into());
    }
    // A path with no Normal component is a filesystem root ("/", "C:\\",
    // UNC share roots).
    if !p.components().any(|c| matches!(c, Component::Normal(_))) {
      return deny("Refusing to grant a filesystem root".into());
    }
    if let Ok(home) = app.path().home_dir() {
      if p == home {
        return deny("Refusing to grant the user's home directory".into());
      }
    }
    let meta = match std::fs::metadata(p) {
      Ok(meta) => meta,
      Err(e) => return deny(format!("Directory not accessible: {e}")),
    };
    if !meta.is_dir() {
      return deny("Path is not a directory".into());
    }
    Ok(())
  }

  fn allow_photos_dir(app: &tauri::AppHandle, path: &str) -> Result<(), String> {
    app
      .fs_scope()
      .allow_directory(path, true)
      .map_err(|e| {
        let msg = format!("Could not grant access to the folder: {e}");
        diagnostics::record(diagnostics::Level::Error, "grant-directory", &msg, None);
        msg
      })
  }

  #[tauri::command]
  fn grant_directory_access(app: tauri::AppHandle, path: String) -> Result<(), String> {
    photos_dir_deny(&app, &path)?;
    let approved = read_approved_photos_dirs(&app);
    if approved.contains(&path) {
      return allow_photos_dir(&app, &path);
    }
    if !approved.is_empty() {
      let msg = String::from(
        "Folder is not an approved photos folder — re-select it in Settings → Storage",
      );
      diagnostics::record(diagnostics::Level::Error, "grant-directory", &msg, None);
      return Err(msg);
    }
    // Seed: no approval file yet (first launch of this build, or a fresh
    // install restoring a database that names a custom folder).
    write_approved_photos_dirs(&app, std::slice::from_ref(&path))?;
    diagnostics::record(
      diagnostics::Level::Info,
      "grant-directory",
      "Approved the persisted photos folder (one-time carry-over)",
      None,
    );
    allow_photos_dir(&app, &path)
  }

  /// The folder dialog itself runs here, not in the webview: the webview
  /// can only ever receive a directory the user picked in the native
  /// dialog, and the choice is recorded in the approval file the grant
  /// command checks against. Returns the picked path (null when cancelled).
  #[tauri::command]
  fn choose_photos_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app.dialog().file().blocking_pick_folder();
    let Some(picked) = picked else {
      return Ok(None);
    };
    let path = picked
      .into_path()
      .map_err(|e| format!("invalid folder selection: {e}"))?
      .to_string_lossy()
      .into_owned();
    photos_dir_deny(&app, &path)?;
    let mut approved = read_approved_photos_dirs(&app);
    // Replacing the active custom folder drops its runtime scope (the
    // entry stays in the approval history so the old-folder cleanup flow
    // can still re-grant it).
    if let Some(previous) = approved.first() {
      if *previous != path {
        let _ = app.fs_scope().forbid_directory(previous, true);
      }
    }
    approved.retain(|p| *p != path);
    approved.insert(0, path.clone());
    approved.truncate(10);
    write_approved_photos_dirs(&app, &approved)?;
    allow_photos_dir(&app, &path)?;
    Ok(Some(path))
  }

  /// Web-owned preference: hide to the tray on window close (default on).
  #[tauri::command]
  fn set_close_to_tray(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    app
      .state::<TrayPrefs>()
      .close_to_tray
      .store(enabled, Ordering::Relaxed);
    Ok(())
  }

  /// Store-guard for the updater (specs/006): an install living in Windows'
  /// WindowsApps folder is Store-managed (MSIX) — the Store updates it, and
  /// the updater's NSIS payload would install a second, non-Store copy.
  /// ponytail: the well-known path substring stands in for the
  /// package-identity API. Fail closed: no exe path, no updater.
  #[tauri::command]
  fn updater_allowed() -> bool {
    match std::env::current_exe() {
      Ok(exe) => !exe.to_string_lossy().contains("WindowsApps"),
      Err(_) => false,
    }
  }

  /// Push the pre-formatted alert summary ("2 reviews overdue · 1 consent
  /// expired") into the tray menu line + tooltip, and swap the tray icon to
  /// the badge-dot variant while anything needs attention. Formatting stays
  /// in the webview so the copy lives in one place; Rust is a dumb pipe. An
  /// empty summary means "all clear".
  #[tauri::command]
  fn update_tray_summary(app: tauri::AppHandle, summary: String) -> Result<(), String> {
    let prefs = app.state::<TrayPrefs>();
    if let Some(item) = prefs.summary_item.lock().ok().and_then(|g| g.clone()) {
      let _ = item.set_text(if summary.is_empty() {
        String::from("Up to date")
      } else {
        summary.clone()
      });
    }
    if let Some(tray) = prefs.tray.lock().ok().and_then(|g| g.clone()) {
      let _ = tray.set_tooltip(if summary.is_empty() {
        Some(String::from("Camog"))
      } else {
        Some(format!("Camog — {summary}"))
      });
      // 32x32-alert.png is the plain logo + a #dc2626 badge dot (bottom
      // right); regenerate it alongside 32x32.png when the logo changes.
      let icon = if summary.is_empty() {
        tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))
      } else {
        tauri::image::Image::from_bytes(include_bytes!("../icons/32x32-alert.png"))
      };
      if let Ok(icon) = icon {
        let _ = tray.set_icon(Some(icon));
      }
    }
    Ok(())
  }

  // Signed auto-update channel (specs/006). The endpoints and public key
  // live in tauri.windows.conf.json, and the plugin PANICS at registration
  // when plugins.updater is absent from the config (it deserializes the
  // missing section as null) — so only Windows may register it. Non-Windows
  // platforms have no channel by design: the webview's update service gates
  // on Windows too, so nothing ever calls the missing plugin.
  #[cfg(windows)]
  let builder = tauri::Builder::default()
    .plugin(tauri_plugin_updater::Builder::new().build());
  #[cfg(not(windows))]
  let builder = tauri::Builder::default();

  builder
    // Second launch focuses the existing window instead of opening a second
    // process on the same SQLite file (split-brain UI + SQLITE_BUSY writes).
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      // Covers the hidden-to-tray case too: a second launch must surface
      // the window, not just focus a hidden webview.
      show_main_window(app);
    }))
    // Post-mortem breadcrumb: when the Windows WebView2 renderer dies the
    // window just turns white (no crash event reaches Rust), so camog.log
    // records each completed navigation — the last line before a white
    // screen is the page that died. Path only; never the query string
    // (it can carry a patient id).
    .on_page_load(|_webview, payload| {
      if let tauri::webview::PageLoadEvent::Finished = payload.event() {
        diagnostics::record(
          diagnostics::Level::Info,
          "webview",
          &format!("page loaded: {}", payload.url().path()),
          None,
        );
      }
    })
    .setup(|app| {
      diagnostics::install_panic_hook();
      // Close-to-tray cache; the tray handles are filled in below once the
      // tray icon exists.
      app.manage(TrayPrefs {
        close_to_tray: AtomicBool::new(true),
        summary_item: Mutex::new(None),
        tray: Mutex::new(None),
      });
      // Apply a staged database restore (Settings → Backup & restore) at
      // startup. The config window already exists by setup(), but the sql
      // pool only opens when the webview's JS first calls Database.load —
      // which cannot beat these few statements — so nothing holds camog.db
      // open during the swap. app_config_dir, not app_data_dir:
      // tauri-plugin-sql resolves sqlite: paths against the config dir
      // (identical to the data dir on Windows/macOS, distinct on Linux),
      // and the swap must target the database the plugin actually opens.
      // Applied before anything can open camog.db; the outcome is only
      // recorded once the log target below exists — diagnostics logged
      // before plugin installation never reach the file.
      let restore_outcome = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| db_restore::apply_pending_restore(&dir));
      // Logs in every build (release support was blind before): stdout for
      // dev, a rotating file in the OS log dir, webview console.
      app.handle().plugin(
        tauri_plugin_log::Builder::default()
          .level(log::LevelFilter::Info)
          .max_file_size(1_000_000)
          .targets([
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
              file_name: Some("camog".into()),
            }),
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
          ])
          .build(),
      )?;
      match restore_outcome {
        Some(Ok(Some(()))) => diagnostics::record(
          diagnostics::Level::Info,
          "db-restore",
          "Database restored from a staged backup; the previous database was kept as camog.pre-restore.db",
          None,
        ),
        Some(Ok(None)) | None => {}
        Some(Err(msg)) => diagnostics::record(diagnostics::Level::Error, "db-restore", &msg, None),
      }
      // The photo key file lives beside the database; point the crypto
      // module at it before any command can need the key.
      if let Ok(dir) = app.path().app_data_dir() {
        photo_crypto::init_key_path(dir.join("photo-key"));
      }
      // The licence device-ID file prefers a machine-wide location and falls
      // back to the home directory (never the app data dir the database sits
      // in — see licence_device.rs).
      if let Ok(dir) = app.path().home_dir() {
        licence_device::init_device_path(dir);
      }
      // 0.11.0 made phone-link auto-start opt-in; installs that had paired
      // carry the old always-on choice over (seeded once, see
      // remote_camera.rs). A failure means the preference falls back to off
      // for a user who had it on — that is worth a log line.
      if let Err(msg) = remote_camera::migrate_auto_start_pref(app.handle()) {
        diagnostics::record(
          diagnostics::Level::Error,
          "phone-link",
          &format!("could not carry over the phone-link auto-start preference: {msg}"),
          None,
        );
      }
      diagnostics::record(
        diagnostics::Level::Info,
        "app",
        &format!("Camog started (v{}, {})", env!("CARGO_PKG_VERSION"), std::env::consts::OS),
        None,
      );
      // System tray: a disabled summary line the webview keeps fresh (alert
      // counters), Open and Quit. A left click opens the window on both
      // platforms; the menu (Open Camog, Quit) is right-click only.
      let summary_item = MenuItem::with_id(app, "tray-summary", "Up to date", false, None::<&str>)?;
      let open_item = MenuItem::with_id(app, "tray-open", "Open Camog", true, None::<&str>)?;
      let quit_item = MenuItem::with_id(app, "tray-quit", "Quit Camog", true, None::<&str>)?;
      let tray_menu = Menu::with_items(
        app,
        &[
          &summary_item,
          &PredefinedMenuItem::separator(app)?,
          &open_item,
          &quit_item,
        ],
      )?;
      let tray = TrayIconBuilder::with_id("camog-tray")
        .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?)
        .tooltip("Camog")
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
          "tray-open" => show_main_window(app),
          "tray-quit" => app.exit(0),
          _ => {}
        })
        .on_tray_icon_event(|tray, event| {
          if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
          } = event
          {
            show_main_window(tray.app_handle());
          }
        })
        .build(app)?;
      let prefs = app.state::<TrayPrefs>();
      *prefs.summary_item.lock().expect("tray summary item lock") = Some(summary_item);
      *prefs.tray.lock().expect("tray handle lock") = Some(tray);
      Ok(())
    })
    .plugin(tauri_plugin_dialog::init())
    // Opens the hosted buy page (licence purchase) in the system browser.
    .plugin(tauri_plugin_opener::init())
    // Local OS notifications for review/consent alerts (generic text only).
    .plugin(tauri_plugin_notification::init())
    .plugin(tauri_plugin_process::init())
    .plugin(
      SqlBuilder::default()
        .add_migrations("sqlite:camog.db", migrations)
        .build(),
    )
    .plugin(tauri_plugin_fs::init())
    // Close-to-tray: the window close button hides Camog while the tray
    // keeps running (alert counters stay live). Turned off via Settings →
    // App settings; Quit in the tray menu always exits for real.
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" {
          let prefs = window.app_handle().state::<TrayPrefs>();
          if prefs.close_to_tray.load(Ordering::Relaxed) {
            api.prevent_close();
            let _ = window.hide();
          }
        }
      } else if let tauri::WindowEvent::Destroyed = event {
        // Crash-vs-quiet-quit breadcrumb: a destroyed window followed by a
        // later "Camog started" marks an unexpected exit in camog.log.
        diagnostics::record(
          diagnostics::Level::Info,
          "window",
          &format!("window {} destroyed", window.label()),
          None,
        );
      }
    })
    .invoke_handler(tauri::generate_handler![
      grant_directory_access,
      choose_photos_directory,
      set_close_to_tray,
      update_tray_summary,
      updater_allowed,
      db_restore::restart_for_restore,
      backup_keychain::backup_passphrase_get,
      backup_keychain::backup_passphrase_set,
      backup_keychain::backup_passphrase_delete,
      licence_device::device_id,
      licence_device::device_id_fresh,
      licence_device::device_id_adopt,
      licence_activation::activate_licence,
      licence_activation::validate_licence,
      photo_crypto::photo_encrypt_bytes,
      photo_crypto::photo_decrypt_bytes,
      report::generate_case_report,
      report::print_report,
      report::reveal_saved_report,
      report::email_case_report,
      remote_camera::start_remote_camera,
      remote_camera::stop_remote_camera,
      remote_camera::reset_pairing_token,
      remote_camera::remote_camera_active,
      remote_camera::remote_camera_idle_ms,
      remote_camera::get_phone_link_remember,
      remote_camera::set_phone_link_remember,
      remote_camera::update_remote_library,
      remote_camera::clear_remote_library,
      remote_camera::stage_remote_report,
      diagnostics::record_web_diagnostic,
      diagnostics::diagnostics_info,
      diagnostics::diagnostics_clear,
      diagnostics::open_log_folder,
      diagnostics::disk_encryption_status
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}


/// The app's SQLite migrations, registered with tauri-plugin-sql in run().
/// Extracted from run() so a test can pin the numbering (see migration_tests
/// below). ponytail: inline here. If the count grows, move to a migrations/ dir.
fn app_migrations() -> Vec<Migration> {
  vec![
    Migration {
    version: 1,
    description: "create initial tables",
    sql: include_str!("../migrations/001_init.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 2,
    description: "auth: roles, invitations, settings",
    sql: include_str!("../migrations/002_auth.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 3,
    description: "access control: patient owner, org-share, doctor grants",
    sql: include_str!("../migrations/003_access_control.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 4,
    description: "storage: configurable photos directory",
    sql: include_str!("../migrations/004_storage.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 5,
    description: "signup approval: pending accounts, public signup on",
    sql: include_str!("../migrations/005_signup_approval.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 6,
    description: "patients: optional date of birth",
    sql: include_str!("../migrations/006_patient_dob.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 7,
    description: "consent tracking, audit log, idle privacy lock",
    sql: include_str!("../migrations/007_consent_audit.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 8,
    description: "licence: signed key storage, trial stamp, install ID",
    sql: include_str!("../migrations/008_licence.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 9,
    description: "branding: business logo and colour palette",
    sql: include_str!("../migrations/009_branding.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 10,
    description: "reviews: patient review dates, alert windows",
    sql: include_str!("../migrations/010_reviews.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 11,
    description: "photos: laterality (left/right side of the patient)",
    sql: include_str!("../migrations/011_laterality.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 12,
    description: "auth: open public signup by default (invite codes optional)",
    sql: include_str!("../migrations/012_open_signup_default.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 13,
    description: "photos: per-photo review stamps + lesion series grouping",
    sql: include_str!("../migrations/013_photo_review_series.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 14,
    description: "photos: scheduled review dates (dashboard alerts per photo)",
    sql: include_str!("../migrations/014_photo_review_due.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 15,
    description: "photos: per-photo result files (PDF/RTF/… documents)",
    sql: include_str!("../migrations/015_result_files.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 16,
    description: "photos: exact pinpoint mark (X) on the body map",
    sql: include_str!("../migrations/016_photo_pinpoint.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 17,
    description: "photos: which face (front/back) the pinpoint X was marked on",
    sql: include_str!("../migrations/017_photo_pin_view.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 18,
    description: "audit: patient name stored per row (survives renames/deletes)",
    sql: include_str!("../migrations/018_audit_patient_name.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 19,
    description: "audit: legacy patient rows attributed, photo labels snapshot",
    sql: include_str!("../migrations/019_audit_identity_backfill.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 20,
    description: "licence: activation token (server-side seat enforcement)",
    sql: include_str!("../migrations/020_licence_activation.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 21,
    description: "photos: body part optional (inherited when linked into a series)",
    sql: include_str!("../migrations/021_photo_body_part_optional.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 22,
    description: "licence: last definitive seat re-validation timestamp",
    sql: include_str!("../migrations/022_licence_validated.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 23,
    description: "licence: auto-renew toggle (specs/005), default on",
    sql: include_str!("../migrations/023_licence_auto_renew.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 24,
    description: "note templates: per-clinician quick-text phrases + shortcuts",
    sql: include_str!("../migrations/024_note_templates.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 25,
    description: "note templates: replace v1 starters (dupe-prone seeds, overlapping content)",
    sql: include_str!("../migrations/025_note_template_starters_v2.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 26,
    description: "settings: close-to-tray toggle (system tray with alert counters)",
    sql: include_str!("../migrations/026_close_to_tray.sql"),
    kind: MigrationKind::Up,
  },
  Migration {
    version: 27,
    description: "patients: optional email (prefills report email drafts)",
    sql: include_str!("../migrations/027_patient_email.sql"),
    kind: MigrationKind::Up,
  },
    Migration {
      version: 28,
      description: "scaling: global listing indexes",
      sql: include_str!("../migrations/028_scaling_indexes.sql"),
      kind: MigrationKind::Up,
    },
    Migration {
      version: 29,
      description: "reserved: number consumed by a reverted per-patient-folders experiment",
      sql: include_str!("../migrations/029_placeholder.sql"),
      kind: MigrationKind::Up,
    },
    Migration {
      version: 30,
      description: "photos: clinician-authored diagnosis label + per-clinician presets",
      sql: include_str!("../migrations/030_photo_diagnosis.sql"),
      kind: MigrationKind::Up,
    },
  ]
}

#[cfg(test)]
mod migration_tests {
  use super::*;

  /// A migration file that exists but isn't registered in app_migrations()
  /// silently never runs — the same class of miss as the three-file version
  /// bump in the releases convention. Versions must be contiguous from 1 and
  /// match the numbered files in src-tauri/migrations exactly.
  #[test]
  fn migration_versions_are_contiguous_and_match_files() {
    let migrations = app_migrations();
    let versions: Vec<i64> = migrations.iter().map(|m| m.version).collect();
    let expected: Vec<i64> = (1..=versions.len() as i64).collect();
    assert_eq!(versions, expected, "migration versions must be contiguous from 1");

    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let mut files: Vec<i64> = std::fs::read_dir(&dir)
      .expect("migrations dir exists")
      .flatten()
      .filter_map(|e| {
        let name = e.file_name().into_string().ok()?;
        if !name.ends_with(".sql") {
          return None;
        }
        name.split('_').next()?.parse().ok()
      })
      .collect();
    files.sort_unstable();
    files.dedup();
    assert_eq!(
      files, versions,
      "every migration file must be registered in app_migrations(), and every registration must have a file"
    );
  }
}

// The badge-dot variant must decode to the same dimensions as the plain logo
// and actually differ from it — a missing or placeholder asset would silently
// no-op the tray attention indicator.
#[cfg(test)]
mod tray_icon_tests {
  use tauri::image::Image;

  #[test]
  fn alert_tray_icon_decodes_and_differs_from_plain() {
    let plain = Image::from_bytes(include_bytes!("../icons/32x32.png")).expect("plain icon decodes");
    let alert =
      Image::from_bytes(include_bytes!("../icons/32x32-alert.png")).expect("alert icon decodes");
    assert_eq!((plain.width(), plain.height()), (32, 32));
    assert_eq!((alert.width(), alert.height()), (32, 32));
    assert_ne!(plain.rgba(), alert.rgba(), "alert icon carries no visible badge");
  }
}

// The signed update channel (specs/006): tauri-plugin-updater verifies every
// artifact with minisign before an install ever runs. This pins those exact
// mechanics — same crate, same call (trusted comments required, permissive
// legacy allowed) — against a fixture signed with the tauri CLI the CI
// channel uses: a valid signature verifies, one flipped byte rejects the
// artifact. The configured channel public key must itself decode as a
// minisign key, so a fat-fingered config edit fails here instead of on a
// user's machine. (The channel's real private key exists only as a GitHub
// Actions secret, so the full artifact round-trip is proven post-release by
// verifying the published .sig against this config — see specs/006.)
#[cfg(test)]
mod updater_signature_tests {
  use base64::Engine as _;
  use minisign_verify::{PublicKey, Signature};

  const FIXTURE_DATA: &[u8] = b"camog updater acceptance fixture\n";
  // `printf 'camog updater acceptance fixture\n' > fixture` signed with a
  // throwaway keypair via `npm run tauri signer generate/sign -p x --ci`.
  const FIXTURE_PUB_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDQxRjIzMDRGMzhCNURBOEYKUldTUDJyVTRUekR5UWVvbFdIQUxneHNmTG9vTUxxT0tMSGcwT1hBTzNRTnZQZzZ1VjlPQi9qZU4K";
  const FIXTURE_SIG_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTUDJyVTRUekR5UVpWU1ZtUFFUenhEVnA1bkdVVFJRYitBWVBxbDhSdXlseHpZRmc0b2YzYVROMi9SbW5pSUgvdlp0ODNpaFo0NlpLYUIzR0JDQ1o2Rldvb2xNRVVTMEFnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkzMjgwNTU0CWZpbGU6Zml4dHVyZQpkM0huaHJnLzlJcEIybkd6cjVwWU5rcUJNY3dlNVpCTE9yKzJjdldIV1R6T011UEZmZXdVRG9RUVRqUHgyOWkzV2NOWXdkZWRIRG8wbDYvR1VOeGJEUT09Cg==";

  /// The outer base64 → minisign key step, mirroring the updater crate's
  /// base64_to_string + PublicKey::decode pair.
  fn decode_pub(pub_b64: &str) -> PublicKey {
    let text = base64::engine::general_purpose::STANDARD
      .decode(pub_b64.trim())
      .expect("public key outer base64");
    let text = String::from_utf8(text).expect("minisign public key text");
    PublicKey::decode(&text).expect("minisign public key")
  }

  fn decode_sig(sig_b64: &str) -> Signature {
    let text = base64::engine::general_purpose::STANDARD
      .decode(sig_b64.trim())
      .expect("signature outer base64");
    let text = String::from_utf8(text).expect("minisign signature text");
    Signature::decode(&text).expect("minisign signature")
  }

  #[test]
  fn valid_signature_verifies() {
    let verify = decode_pub(FIXTURE_PUB_B64).verify(FIXTURE_DATA, &decode_sig(FIXTURE_SIG_B64), true);
    assert!(verify.is_ok(), "the channel's verify call must accept a genuine artifact");
  }

  #[test]
  fn tampered_artifact_is_rejected() {
    let mut tampered = FIXTURE_DATA.to_vec();
    let last = tampered.len() - 1;
    tampered[last] ^= 0x20;
    let verify =
      decode_pub(FIXTURE_PUB_B64).verify(&tampered, &decode_sig(FIXTURE_SIG_B64), true);
    assert!(verify.is_err(), "one flipped byte must fail signature verification");
  }

  /// The config the shipped app will trust: base64 that decodes, and the
  /// decoded text parsing as a real minisign key.
  #[test]
  fn configured_channel_pubkey_is_a_minisign_key() {
    let conf = std::fs::read_to_string(
      std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.windows.conf.json"),
    )
    .expect("tauri.windows.conf.json exists");
    let conf: serde_json::Value = serde_json::from_str(&conf).expect("valid JSON");
    let pub_b64 = conf
      .pointer("/plugins/updater/pubkey")
      .and_then(|v| v.as_str())
      .expect("updater pubkey configured");
    let _ = decode_pub(pub_b64);
    // The endpoint must be the stable-release manifest, never a rolling tag:
    // a pre-release manifest would let stable installs auto-take edge builds.
    let endpoint = conf
      .pointer("/plugins/updater/endpoints/0")
      .and_then(|v| v.as_str())
      .expect("updater endpoint configured");
    assert!(
      endpoint.ends_with("/releases/latest/download/latest.json"),
      "endpoint must serve the latest stable release manifest, got {endpoint}"
    );
  }
}
