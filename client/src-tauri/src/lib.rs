mod audio_capture;

use audio_capture::{
    list_screen_audio_apps, start_screen_audio_capture, stop_screen_audio_capture,
    ScreenAudioCaptureState,
};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::Manager;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct HostProcessState(Mutex<Option<Child>>);
struct ClosingState(AtomicBool);

fn search_ancestors_for_script(start: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut current = Some(start);
    while let Some(dir) = current {
        let candidate = dir.join("scripts").join("start-local.ps1");
        if candidate.is_file() {
            return Some((candidate, dir.to_path_buf()));
        }
        current = dir.parent();
    }
    None
}

fn find_start_local_script() -> Option<(PathBuf, PathBuf)> {
    if let Ok(explicit) = std::env::var("PASTO_START_SCRIPT") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            let root = path
                .parent()
                .and_then(|p| p.parent())
                .unwrap_or_else(|| Path::new("."))
                .to_path_buf();
            return Some((path, root));
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        if let Some(found) = search_ancestors_for_script(&cwd) {
            return Some(found);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if let Some(found) = search_ancestors_for_script(exe_dir) {
                return Some(found);
            }
        }
    }

    None
}

fn kill_child_tree(child: &mut Child) {
    #[cfg(target_os = "windows")]
    {
        let pid = child.id().to_string();
        let _ = Command::new("taskkill")
            .args(["/PID", &pid, "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn stop_all_pasto_processes(app_handle: &tauri::AppHandle) {
    if let Some(audio_state) = app_handle.try_state::<ScreenAudioCaptureState>() {
        if let Ok(mut guard) = audio_state.0.lock() {
            if let Some(mut session) = guard.take() {
                session.stop();
            }
        }
    }
    if let Some(state) = app_handle.try_state::<HostProcessState>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
                kill_child_tree(&mut child);
            }
        }
    }
    // Ensure no orphaned local LiveKit SFU process remains running
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("taskkill")
            .args(["/IM", "livekit-server.exe", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[tauri::command]
fn start_local_host(state: tauri::State<HostProcessState>) -> Result<String, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Falha ao acessar estado do processo host.".to_string())?;

    if let Some(ref mut existing) = *guard {
        match existing.try_wait() {
            Ok(None) => return Ok("already_running".to_string()),
            _ => {
                *guard = None;
            }
        }
    }

    let (script_path, project_root) = find_start_local_script().ok_or_else(|| {
        "Não foi possível localizar scripts/start-local.ps1 a partir do aplicativo.".to_string()
    })?;

    let log_path = std::env::temp_dir().join("pasto-host.log");
    let stdout_file = File::create(&log_path)
        .map_err(|e| format!("Erro ao criar arquivo de log do host: {e}"))?;
    let stderr_file = stdout_file
        .try_clone()
        .map_err(|e| format!("Erro ao clonar handle de log do host: {e}"))?;

    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &script_path.to_string_lossy(),
    ])
    .current_dir(&project_root)
    .stdout(Stdio::from(stdout_file))
    .stderr(Stdio::from(stderr_file));

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd
        .spawn()
        .map_err(|e| format!("Erro ao iniciar scripts/start-local.ps1: {e}"))?;

    *guard = Some(child);
    Ok("started".to_string())
}

#[tauri::command]
fn stop_local_host(app_handle: tauri::AppHandle) -> Result<(), String> {
    stop_all_pasto_processes(&app_handle);
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RadminVpnStatus {
    running: bool,
}

#[tauri::command]
fn get_radmin_vpn_status() -> RadminVpnStatus {
    #[cfg(target_os = "windows")]
    {
        let running = Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq RvRvpnGui.exe", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| {
                let text = String::from_utf8_lossy(&o.stdout).to_lowercase();
                text.contains("rvrvpngui.exe")
            })
            .unwrap_or(false);

        RadminVpnStatus { running }
    }
    #[cfg(not(target_os = "windows"))]
    {
        RadminVpnStatus { running: true }
    }
}

#[tauri::command]
fn confirm_app_close(app_handle: tauri::AppHandle) {
    stop_all_pasto_processes(&app_handle);
    app_handle.exit(0);
}

#[tauri::command]
fn cancel_app_close(app_handle: tauri::AppHandle) {
    if let Some(state) = app_handle.try_state::<ClosingState>() {
        state.0.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
fn get_local_host_log() -> Result<String, String> {
    let log_path = std::env::temp_dir().join("pasto-host.log");
    let content = std::fs::read_to_string(&log_path).unwrap_or_default();
    let len = content.len();
    if len > 2000 {
        Ok(content[len - 2000..].to_string())
    } else {
        Ok(content)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    {
        let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !existing.contains("--ignore-certificate-errors") {
            let updated = if existing.trim().is_empty() {
                "--ignore-certificate-errors".to_string()
            } else {
                format!("{existing} --ignore-certificate-errors")
            };
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", updated);
        }
    }

    let app = tauri::Builder::default()
        .manage(HostProcessState(Mutex::new(None)))
        .manage(ScreenAudioCaptureState(Mutex::new(None)))
        .manage(ClosingState(AtomicBool::new(false)))
        .invoke_handler(tauri::generate_handler![
            start_local_host,
            stop_local_host,
            confirm_app_close,
            cancel_app_close,
            get_local_host_log,
            get_radmin_vpn_status,
            list_screen_audio_apps,
            start_screen_audio_capture,
            stop_screen_audio_capture
        ])
        .build(tauri::generate_context!())
        .expect("erro ao construir o aplicativo Pasto");

    app.run(|app_handle, event| {
        match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } => {
                let already_closing = app_handle
                    .try_state::<ClosingState>()
                    .map(|s| s.0.swap(true, Ordering::SeqCst))
                    .unwrap_or(true);

                if !already_closing {
                    api.prevent_close();
                    if let Some(window) = app_handle.get_webview_window(&label) {
                        let _ = window.eval(
                            "window.dispatchEvent(new CustomEvent('pasto-before-close'))",
                        );
                    }
                }
            }
            tauri::RunEvent::Exit => {
                stop_all_pasto_processes(app_handle);
            }
            _ => {}
        }
    });
}
