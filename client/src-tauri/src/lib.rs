use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::Manager;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct HostProcessState(Mutex<Option<Child>>);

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
fn stop_local_host(state: tauri::State<HostProcessState>) -> Result<(), String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Falha ao acessar estado do processo host.".to_string())?;
    if let Some(mut child) = guard.take() {
        kill_child_tree(&mut child);
    }
    Ok(())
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
    let app = tauri::Builder::default()
        .manage(HostProcessState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            start_local_host,
            stop_local_host,
            get_local_host_log
        ])
        .build(tauri::generate_context!())
        .expect("erro ao construir o aplicativo Pasto");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<HostProcessState>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        kill_child_tree(&mut child);
                    }
                }
            }
        }
    });
}
