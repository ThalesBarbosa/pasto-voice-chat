use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenAudioApp {
    pub pid: u32,
    pub name: String,
    pub exe_name: String,
    pub title: String,
}

pub struct CaptureSession {
    stop_flag: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl CaptureSession {
    pub fn stop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for CaptureSession {
    fn drop(&mut self) {
        self.stop();
    }
}

pub struct ScreenAudioCaptureState(pub Mutex<Option<CaptureSession>>);

// --- Minimal SHA-1 & Base64 for RFC 6455 WebSocket handshake ---

fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xEFCDAB89;
    let mut h2: u32 = 0x98BADCFE;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xC3D2E1F0;

    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn accept_websocket(stream: &mut TcpStream) -> Result<(), String> {
    let mut buf = [0u8; 4096];
    let n = stream
        .read(&mut buf)
        .map_err(|e| format!("Erro ao ler handshake WS: {e}"))?;
    let req = String::from_utf8_lossy(&buf[..n]);
    let key = req
        .lines()
        .find_map(|line| {
            let mut parts = line.splitn(2, ':');
            let name = parts.next()?.trim();
            let val = parts.next()?.trim();
            if name.eq_ignore_ascii_case("sec-websocket-key") {
                Some(val.to_string())
            } else {
                None
            }
        })
        .ok_or_else(|| "Cabeçalho Sec-WebSocket-Key ausente".to_string())?;

    let accept_src = format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    let accept_val = base64_encode(&sha1_digest(accept_src.as_bytes()));
    let resp = format!(
        "HTTP/1.1 101 Switching Protocols\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Accept: {accept_val}\r\n\r\n"
    );
    stream
        .write_all(resp.as_bytes())
        .map_err(|e| format!("Erro ao enviar handshake WS: {e}"))?;
    Ok(())
}

fn send_ws_binary(stream: &mut TcpStream, payload: &[u8]) -> std::io::Result<()> {
    let len = payload.len();
    let mut header = Vec::with_capacity(10);
    header.push(0x82); // FIN + Binary opcode
    if len <= 125 {
        header.push(len as u8);
    } else if len <= 65535 {
        header.push(126);
        header.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        header.push(127);
        header.extend_from_slice(&(len as u64).to_be_bytes());
    }
    stream.write_all(&header)?;
    stream.write_all(payload)
}

// --- Windows WASAPI Process Loopback implementation ---

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::mem::size_of;
    use windows::core::{implement, AsImpl, IUnknown, Interface, BOOL, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WAIT_OBJECT_0};
    use windows::Win32::Media::Audio::{
        eConsole, eRender, ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
        IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
        IAudioCaptureClient, IAudioClient, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
        AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK,
        AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, AUDIOCLIENT_ACTIVATION_PARAMS,
        AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
        VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
    };
    const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 0x0003;
    use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, BLOB, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, OpenProcess, QueryFullProcessImageNameW, SetEvent, WaitForSingleObject,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::System::Variant::VT_BLOB;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsWindowVisible,
    };

    const EXCLUDED_EXES: &[&str] = &[
        "pasto.exe",
        "discord.exe",
        "discordptb.exe",
        "discordcanary.exe",
        "discorddevelopment.exe",
    ];

    fn get_process_exe_name(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 512];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok || len == 0 {
                return None;
            }
            let full = String::from_utf16_lossy(&buf[..len as usize]);
            let file_name = std::path::Path::new(&full)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())?;
            Some(file_name)
        }
    }

    fn build_parent_pid_map() -> HashMap<u32, u32> {
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        let mut map = HashMap::new();
        unsafe {
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return map;
            };
            let mut entry = PROCESSENTRY32W {
                dwSize: size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    map.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                    if Process32NextW(snapshot, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snapshot);
        }
        map
    }

    pub fn is_excluded_process(pid: u32) -> bool {
        let self_pid = std::process::id();
        if pid == 0 || pid == self_pid {
            return true;
        }
        let parents = build_parent_pid_map();
        let mut current = pid;
        let mut depth = 0;
        while current != 0 && depth < 16 {
            if current == self_pid {
                return true;
            }
            if let Some(exe) = get_process_exe_name(current) {
                let lower = exe.to_ascii_lowercase();
                if EXCLUDED_EXES.iter().any(|&ex| lower == ex) {
                    return true;
                }
            }
            match parents.get(&current).copied() {
                Some(parent) if parent != current => current = parent,
                _ => break,
            }
            depth += 1;
        }
        false
    }

    struct EnumCtx {
        apps: Vec<ScreenAudioApp>,
        seen_pids: HashSet<u32>,
    }

    unsafe extern "system" fn enum_windows_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut EnumCtx);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return BOOL(1);
        }
        let mut buf = vec![0u16; (len as usize) + 1];
        let copied = GetWindowTextW(hwnd, &mut buf);
        if copied <= 0 {
            return BOOL(1);
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize]).trim().to_string();
        if title.is_empty() {
            return BOOL(1);
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || ctx.seen_pids.contains(&pid) || is_excluded_process(pid) {
            return BOOL(1);
        }

        let exe_name = get_process_exe_name(pid).unwrap_or_else(|| format!("pid-{pid}"));
        let lower_exe = exe_name.to_ascii_lowercase();
        if lower_exe == "applicationframehost.exe" || lower_exe == "textinputhost.exe" {
            return BOOL(1);
        }

        ctx.seen_pids.insert(pid);
        let display_name = exe_name.strip_suffix(".exe").unwrap_or(&exe_name).to_string();
        ctx.apps.push(ScreenAudioApp {
            pid,
            name: display_name,
            exe_name,
            title,
        });
        BOOL(1)
    }

    pub fn list_apps() -> Vec<ScreenAudioApp> {
        let mut ctx = EnumCtx {
            apps: Vec::new(),
            seen_pids: HashSet::new(),
        };
        unsafe {
            let _ = EnumWindows(Some(enum_windows_proc), LPARAM(&mut ctx as *mut _ as isize));
        }
        ctx.apps.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
        ctx.apps
    }

    fn log_audio(msg: &str) {
        let path = std::env::temp_dir().join("pasto-audio-capture.log");
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let _ = writeln!(f, "[{ms}] {msg}");
            let _ = f.flush();
        }
    }

    #[implement(IActivateAudioInterfaceCompletionHandler)]
    struct ActivationHandler {
        state: Arc<(
            Mutex<Option<windows::core::Result<IAudioClient>>>,
            std::sync::Condvar,
        )>,
    }

    impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationHandler_Impl {
        fn ActivateCompleted(
            &self,
            operation: windows_core::Ref<'_, IActivateAudioInterfaceAsyncOperation>,
        ) -> windows::core::Result<()> {
            log_audio("ActivateCompleted: entered");
            let res = (|| {
                let op = operation.as_ref().ok_or_else(|| {
                    windows::core::Error::from_hresult(windows::Win32::Foundation::E_POINTER)
                })?;
                let mut hr = windows::core::HRESULT(0);
                let mut unknown: Option<IUnknown> = None;
                log_audio("ActivateCompleted: calling GetActivateResult");
                unsafe { op.GetActivateResult(&mut hr, &mut unknown)? };
                log_audio(&format!("ActivateCompleted: GetActivateResult hr=0x{:08x}", hr.0 as u32));
                hr.ok()?;
                let unk = unknown.ok_or_else(|| {
                    windows::core::Error::from_hresult(windows::Win32::Foundation::E_NOINTERFACE)
                })?;
                log_audio("ActivateCompleted: casting to IAudioClient");
                unk.cast::<IAudioClient>()
            })();
            log_audio(&format!("ActivateCompleted: done ok={}", res.is_ok()));
            if let Ok(mut guard) = self.state.0.lock() {
                *guard = Some(res);
                self.state.1.notify_all();
            }
            Ok(())
        }
    }

    fn activate_process_loopback(pid: u32) -> windows::core::Result<IAudioClient> {
        log_audio(&format!("activate_process_loopback({pid}): start"));
        unsafe {
            let state: Arc<(
                Mutex<Option<windows::core::Result<IAudioClient>>>,
                std::sync::Condvar,
            )> = Arc::new((Mutex::new(None), std::sync::Condvar::new()));

            let handler = ActivationHandler {
                state: Arc::clone(&state),
            };
            let handler_iface: IActivateAudioInterfaceCompletionHandler = handler.into();

            let mut params = Box::new(AUDIOCLIENT_ACTIVATION_PARAMS {
                ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                    ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                        TargetProcessId: pid,
                        ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
                    },
                },
            });

            let prop = std::mem::ManuallyDrop::new(PROPVARIANT {
                Anonymous: PROPVARIANT_0 {
                    Anonymous: std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
                        vt: VT_BLOB,
                        wReserved1: 0,
                        wReserved2: 0,
                        wReserved3: 0,
                        Anonymous: PROPVARIANT_0_0_0 {
                            blob: BLOB {
                                cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                                pBlobData: params.as_mut() as *mut _ as *mut u8,
                            },
                        },
                    }),
                },
            });

            log_audio(&format!("activate_process_loopback({pid}): calling ActivateAudioInterfaceAsync"));
            let _op = ActivateAudioInterfaceAsync(
                VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
                &IAudioClient::IID,
                Some(&*prop),
                &handler_iface,
            )?;
            log_audio(&format!("activate_process_loopback({pid}): waiting for callback"));

            let guard = state.0.lock().map_err(|_| {
                windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL)
            })?;
            let (guard, timeout) = state
                .1
                .wait_timeout_while(guard, Duration::from_secs(3), |res| res.is_none())
                .map_err(|_| {
                    windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL)
                })?;

            // Keep params, prop, and _op alive until the wait completes
            let _ = (&params, &prop, &_op);
            log_audio(&format!("activate_process_loopback({pid}): wait finished timed_out={}", timeout.timed_out()));

            match &*guard {
                Some(Ok(client)) => Ok(client.clone()),
                Some(Err(e)) => Err(e.clone()),
                None => Err(windows::core::Error::from_hresult(
                    windows::Win32::Foundation::E_FAIL,
                )),
            }
        }
    }

    type SampleQueue = Arc<Mutex<VecDeque<f32>>>;

    fn spawn_pid_capture(pid: u32, queue: SampleQueue, stop_flag: Arc<AtomicBool>) -> JoinHandle<()> {
        thread::spawn(move || unsafe {
            log_audio(&format!("spawn_pid_capture({pid}): CoInitializeEx"));
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            if let Ok(audio_client) = activate_process_loopback(pid) {
                log_audio(&format!("spawn_pid_capture({pid}): Initialize"));
                let wfx = WAVEFORMATEX {
                    wFormatTag: WAVE_FORMAT_IEEE_FLOAT_TAG,
                    nChannels: 2,
                    nSamplesPerSec: 48_000,
                    nAvgBytesPerSec: 48_000 * 8,
                    nBlockAlign: 8,
                    wBitsPerSample: 32,
                    cbSize: 0,
                };
                let flags = AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                    | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                    | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

                if audio_client
                    .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, &wfx, None)
                    .is_ok()
                {
                    log_audio(&format!("spawn_pid_capture({pid}): CreateEventW"));
                    if let Ok(sample_event) = CreateEventW(None, false, false, None) {
                        log_audio(&format!("spawn_pid_capture({pid}): SetEventHandle"));
                        if audio_client.SetEventHandle(sample_event).is_ok() {
                            log_audio(&format!("spawn_pid_capture({pid}): GetService IAudioCaptureClient"));
                            if let Ok(capture_client) = audio_client.GetService::<IAudioCaptureClient>()
                            {
                                log_audio(&format!("spawn_pid_capture({pid}): Start"));
                                if audio_client.Start().is_ok() {
                                    let mut logged_first = false;
                                    while !stop_flag.load(Ordering::Relaxed) {
                                        let wait = WaitForSingleObject(sample_event, 100);
                                        if wait != WAIT_OBJECT_0 {
                                            continue;
                                        }
                                        while let Ok(packet_frames) = capture_client.GetNextPacketSize()
                                        {
                                            if packet_frames == 0 {
                                                break;
                                            }
                                            let mut data_ptr: *mut u8 = std::ptr::null_mut();
                                            let mut num_frames: u32 = 0;
                                            let mut buf_flags: u32 = 0;
                                            if !logged_first {
                                                log_audio(&format!("spawn_pid_capture({pid}): first GetBuffer"));
                                            }
                                            if capture_client
                                                .GetBuffer(
                                                    &mut data_ptr,
                                                    &mut num_frames,
                                                    &mut buf_flags,
                                                    None,
                                                    None,
                                                )
                                                .is_err()
                                            {
                                                break;
                                            }
                                            let sample_count = (num_frames as usize) * 2;
                                            if sample_count > 0 {
                                                if let Ok(mut q) = queue.lock() {
                                                    if (buf_flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32))
                                                        != 0
                                                        || data_ptr.is_null()
                                                    {
                                                        for _ in 0..sample_count {
                                                            q.push_back(0.0);
                                                        }
                                                    } else {
                                                        let raw_bytes = std::slice::from_raw_parts(
                                                            data_ptr,
                                                            sample_count * 4,
                                                        );
                                                        for chunk in raw_bytes.chunks_exact(4) {
                                                            q.push_back(f32::from_le_bytes([
                                                                chunk[0], chunk[1], chunk[2], chunk[3],
                                                            ]));
                                                        }
                                                    }
                                                    // Cap queue at ~200ms (19200 f32 samples) to prevent latency drift
                                                    while q.len() > 19_200 {
                                                        q.pop_front();
                                                    }
                                                }
                                            }
                                            let _ = capture_client.ReleaseBuffer(num_frames);
                                            if !logged_first {
                                                log_audio(&format!("spawn_pid_capture({pid}): first ReleaseBuffer ok num_frames={num_frames}"));
                                                logged_first = true;
                                            }
                                        }
                                    }
                                    let _ = audio_client.Stop();
                                }
                            }
                        }
                        let _ = CloseHandle(sample_event);
                    }
                }
            }
            CoUninitialize();
        })
    }

    fn list_active_non_excluded_audio_pids() -> Vec<u32> {
        let mut pids = HashSet::new();
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                match CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) {
                    Ok(e) => e,
                    Err(_) => return Vec::new(),
                };
            let device = match enumerator.GetDefaultAudioEndpoint(eRender, eConsole) {
                Ok(d) => d,
                Err(_) => return Vec::new(),
            };
            let mgr: IAudioSessionManager2 = match device.Activate(CLSCTX_ALL, None) {
                Ok(m) => m,
                Err(_) => return Vec::new(),
            };
            let session_enum = match mgr.GetSessionEnumerator() {
                Ok(e) => e,
                Err(_) => return Vec::new(),
            };
            let count = session_enum.GetCount().unwrap_or(0);
            for i in 0..count {
                if let Ok(ctrl) = session_enum.GetSession(i) {
                    if let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() {
                        if let Ok(pid) = ctrl2.GetProcessId() {
                            if pid != 0 && !is_excluded_process(pid) {
                                pids.insert(pid);
                            }
                        }
                    }
                }
            }
        }
        pids.into_iter().collect()
    }

    pub fn run_capture_loop(
        mode: String,
        target_pid: Option<u32>,
        listener: TcpListener,
        stop_flag: Arc<AtomicBool>,
    ) {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }

        // Wait for the frontend WebSocket client (with timeout via non-blocking poll)
        let _ = listener.set_nonblocking(true);
        let mut ws_stream: Option<TcpStream> = None;
        while !stop_flag.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_nodelay(true);
                    if accept_websocket(&mut stream).is_ok() {
                        ws_stream = Some(stream);
                        break;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }

        let mut stream = match ws_stream {
            Some(s) => s,
            None => {
                unsafe { CoUninitialize() };
                return;
            }
        };

        struct PidWorker {
            queue: SampleQueue,
            stop: Arc<AtomicBool>,
            handle: JoinHandle<()>,
        }

        let mut workers: HashMap<u32, PidWorker> = HashMap::new();

        if mode == "app" {
            if let Some(pid) = target_pid {
                if !is_excluded_process(pid) {
                    let queue = Arc::new(Mutex::new(VecDeque::with_capacity(9600)));
                    let w_stop = Arc::new(AtomicBool::new(false));
                    let handle = spawn_pid_capture(pid, queue.clone(), w_stop.clone());
                    workers.insert(
                        pid,
                        PidWorker {
                            queue,
                            stop: w_stop,
                            handle,
                        },
                    );
                }
            }
        }

        // 10ms tick: 480 stereo frames = 960 f32 samples
        const CHUNK_SAMPLES: usize = 960;
        let mut mix_buf = vec![0.0f32; CHUNK_SAMPLES];
        let mut byte_buf = vec![0u8; CHUNK_SAMPLES * 4];
        let mut tick_count: u32 = 0;

        while !stop_flag.load(Ordering::Relaxed) {
            if mode == "system" && tick_count % 50 == 0 {
                let active_pids: HashSet<u32> =
                    list_active_non_excluded_audio_pids().into_iter().collect();

                // Stop workers whose audio sessions disappeared
                let to_remove: Vec<u32> = workers
                    .keys()
                    .filter(|pid| !active_pids.contains(pid))
                    .copied()
                    .collect();
                for pid in to_remove {
                    if let Some(w) = workers.remove(&pid) {
                        w.stop.store(true, Ordering::SeqCst);
                        let _ = w.handle.join();
                    }
                }

                // Start workers for newly discovered non-excluded audio sessions
                for pid in active_pids {
                    if !workers.contains_key(&pid) {
                        let queue = Arc::new(Mutex::new(VecDeque::with_capacity(9600)));
                        let w_stop = Arc::new(AtomicBool::new(false));
                        let handle = spawn_pid_capture(pid, queue.clone(), w_stop.clone());
                        workers.insert(
                            pid,
                            PidWorker {
                                queue,
                                stop: w_stop,
                                handle,
                            },
                        );
                    }
                }
            }

            mix_buf.fill(0.0);
            for worker in workers.values() {
                if let Ok(mut q) = worker.queue.lock() {
                    let avail = q.len().min(CHUNK_SAMPLES);
                    for i in 0..avail {
                        if let Some(s) = q.pop_front() {
                            mix_buf[i] += s;
                        }
                    }
                }
            }

            for (i, sample) in mix_buf.iter().enumerate() {
                let clamped = sample.clamp(-1.0, 1.0);
                byte_buf[i * 4..(i + 1) * 4].copy_from_slice(&clamped.to_le_bytes());
            }

            if send_ws_binary(&mut stream, &byte_buf).is_err() {
                break;
            }

            tick_count = tick_count.wrapping_add(1);
            thread::sleep(Duration::from_millis(10));
        }

        for (_, w) in workers {
            w.stop.store(true, Ordering::SeqCst);
            let _ = w.handle.join();
        }

        unsafe {
            CoUninitialize();
        }
    }
}

#[tauri::command]
pub fn list_screen_audio_apps() -> Vec<ScreenAudioApp> {
    #[cfg(target_os = "windows")]
    {
        win_impl::list_apps()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

#[tauri::command]
pub fn start_screen_audio_capture(
    mode: String,
    target_pid: Option<u32>,
    state: tauri::State<ScreenAudioCaptureState>,
) -> Result<u16, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Falha ao acessar estado de captura de áudio.".to_string())?;
    if let Some(mut prev) = guard.take() {
        prev.stop();
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Falha ao abrir socket local de áudio: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Falha ao obter porta local de áudio: {e}"))?
        .port();

    let stop_flag = Arc::new(AtomicBool::new(false));
    let worker_stop = stop_flag.clone();

    let worker = thread::spawn(move || {
        #[cfg(target_os = "windows")]
        win_impl::run_capture_loop(mode, target_pid, listener, worker_stop);
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (mode, target_pid, listener, worker_stop);
        }
    });

    *guard = Some(CaptureSession {
        stop_flag,
        worker: Some(worker),
    });

    Ok(port)
}

#[tauri::command]
pub fn stop_screen_audio_capture(
    state: tauri::State<ScreenAudioCaptureState>,
) -> Result<(), String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Falha ao acessar estado de captura de áudio.".to_string())?;
    if let Some(mut session) = guard.take() {
        session.stop();
    }
    Ok(())
}
