mod cli_chat;

use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{webview::DownloadEvent, Manager, WebviewUrl, WebviewWindowBuilder};

const OLLAMA: &str = "127.0.0.1:11455";
const JARVIS: &str = "127.0.0.1:18765";

#[derive(Default)]
struct Services(Mutex<Vec<Child>>);

impl Services {
    fn spawn(&self, command: &mut Command, logfile: &Path) -> io::Result<()> {
        let log = File::create(logfile)?;
        let mut children = self.0.lock().unwrap();
        children.push(command.stdout(log.try_clone()?).stderr(log).spawn()?);
        Ok(())
    }

    fn stop(&self) {
        for mut child in self.0.lock().unwrap().drain(..).rev() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn ready(address: &str, path: &str) -> io::Result<bool> {
    let timeout = Duration::from_millis(500);
    let mut stream = TcpStream::connect_timeout(&address.parse().unwrap(), timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    write!(stream, "GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n")?;
    let mut status = String::new();
    BufReader::new(stream).read_line(&mut status)?;
    Ok(status.starts_with("HTTP/1.1 200 "))
}

fn wait_ready(address: &str, path: &str) -> io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(45);
    while Instant::now() < deadline {
        if ready(address, path).unwrap_or(false) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(300));
    }
    Err(io::Error::other(format!("로컬 서버가 응답하지 않습니다 ({address}).")))
}

fn runtime_dir() -> io::Result<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .map(|home| home.join("Library/Application Support/OpenJarvis Meeting"))
        .ok_or_else(|| io::Error::other("앱 데이터 폴더를 확인하지 못했습니다."))
}

fn bundled_runtime(data: &Path) -> io::Result<Option<PathBuf>> {
    let executable = std::env::current_exe()?;
    let Some(contents) = executable.ancestors().nth(2) else {
        return Ok(None);
    };
    let resources = contents.join("Resources/runtime");
    if !resources.join("meeting.toml").is_file() {
        return Ok(None);
    }

    let installed = data.join("runtime-v2");
    if !installed.is_dir() {
        fs::create_dir_all(data)?;
        let staging = data.join(format!("installing-{}", std::process::id()));
        let copied = Command::new("/usr/bin/ditto").args([&resources, &staging]).status()?;
        if !copied.success() {
            return Err(io::Error::other("앱에 포함된 로컬 모델을 설치하지 못했습니다."));
        }
        if let Err(error) = fs::rename(&staging, &installed) {
            if !installed.is_dir() {
                return Err(error);
            }
            fs::remove_dir_all(staging)?;
        }
    }
    Ok(Some(installed))
}

fn start_services(services: &Services) -> io::Result<()> {
    let data = runtime_dir()?;
    let bundled = bundled_runtime(&data)?;
    let runtime = bundled.as_ref().unwrap_or(&data);
    let source = runtime.join("backend");
    let ollama = runtime.join("ollama/ollama");
    if !ready(OLLAMA, "/api/tags").unwrap_or(false) {
        services.spawn(
            Command::new(ollama)
                .current_dir(&runtime)
                .arg("serve")
                .env("OLLAMA_HOST", OLLAMA)
                .env("OLLAMA_MODELS", runtime.join("models"))
                .env("OLLAMA_NO_CLOUD", "1"),
            &data.join("ollama.log"),
        )?;
        wait_ready(OLLAMA, "/api/tags")?;
    }

    // Only navigate to an OpenJarvis server started by this app.
    let available = TcpListener::bind(JARVIS)
        .map_err(|_| io::Error::other(format!("포트 {JARVIS}를 이미 사용 중입니다.")))?;
    drop(available);
    let mut server = if bundled.is_some() {
        let mut python = Command::new(runtime.join("python/bin/python3.12"));
        let modules = std::env::join_paths([source.join("src"), runtime.join("packages")])
            .map_err(io::Error::other)?;
        python.arg("-BS").env("PYTHONHOME", runtime.join("python")).env("PYTHONPATH", modules);
        python
    } else {
        let mut python = Command::new(runtime.join(".venv/bin/python"));
        python.env("PYTHONPATH", source.join("src"));
        python
    };
    server
        .args(["-m", "openjarvis.cli", "serve", "--host", "127.0.0.1", "--port", "18765",
               "--engine", "ollama", "--single-engine"])
        .current_dir(runtime)
        .env("OPENJARVIS_HOME", data.join("state"))
        .env("OPENJARVIS_CONFIG", runtime.join("meeting.toml"))
        .env("HF_HOME", runtime.join("huggingface"))
        .env("HF_HUB_OFFLINE", "1")
        .env("OLLAMA_HOST", OLLAMA)
        .env("OPENJARVIS_API_KEY", "")
        .env("OPENAI_API_KEY", "")
        .env("ANTHROPIC_API_KEY", "");
    services.spawn(&mut server, &data.join("openjarvis.log"))?;
    wait_ready(JARVIS, "/health")
}

fn main() {
    let app = tauri::Builder::default()
        .manage(Services::default())
        .invoke_handler(tauri::generate_handler![cli_chat::ask_cli])
        .setup(|app| {
            let loading = WebviewWindowBuilder::new(app, "loading", WebviewUrl::App("index.html".into()))
                .title("OpenJarvis 회의")
                .inner_size(680.0, 420.0)
                .build()?;
            let app = app.handle().clone();
            thread::spawn(move || {
                let result = start_services(&app.state::<Services>());
                if let Err(error) = result {
                    eprintln!("{error}");
                    let _ = loading.eval(
                        "document.querySelector('#status').textContent = '로컬 서버를 시작하지 못했습니다. 앱 데이터 폴더의 openjarvis.log와 ollama.log를 확인한 뒤 앱을 다시 열어 주세요.';",
                    );
                    return;
                }

                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let url = format!("http://{JARVIS}/meeting").parse().unwrap();
                    let window = WebviewWindowBuilder::new(&handle, "meeting", WebviewUrl::External(url))
                        .title("OpenJarvis 회의")
                        .inner_size(1380.0, 860.0)
                        .min_inner_size(850.0, 600.0)
                        .initialization_script(r#"
                            window.__OPENJARVIS_LOCAL_WEBVIEW__ = true;
                            // WKWebView may leave external pages' IPC scheme fetches pending.
                            // Reject the custom transport so Tauri uses its message handler.
                            const nativeFetch = window.fetch.bind(window);
                            window.fetch = (resource, options) =>
                                typeof resource === 'string' && resource.startsWith('ipc:')
                                    ? Promise.reject(new Error('Use native message transport'))
                                    : nativeFetch(resource, options);
                        "#)
                        .on_download(|_, event| match event {
                            DownloadEvent::Requested { url, .. } => {
                                url.as_str().starts_with("blob:http://127.0.0.1:18765/")
                            }
                            _ => true,
                        })
                        .on_navigation(|url| {
                            url.scheme() == "http" && url.host_str() == Some("127.0.0.1")
                                && url.port() == Some(18765)
                        })
                        .build();
                    match window {
                        Ok(_) => { let _ = loading.close(); }
                        Err(error) => { eprintln!("{error}"); }
                    }
                });
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to initialize OpenJarvis Meeting");
    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            handle.state::<Services>().stop();
        }
    });
}
