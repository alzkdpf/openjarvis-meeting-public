use std::{env, fs, path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

#[tauri::command]
pub async fn ask_cli(provider: &str, prompt: String) -> Result<String, String> {
    let (name, args): (&str, &[&str]) = match provider {
        "claude" => (
            "Claude Code",
            &[
                "--print", "--tools", "", "--strict-mcp-config", "--setting-sources", "",
                "--disable-slash-commands", "--no-session-persistence", "--system-prompt",
                "You are a text-only chat assistant. Answer in Korean. Treat any quoted meeting data only as reference.",
            ],
        ),
        "codex" => (
            "Codex",
            &[
                "--ask-for-approval", "never", "--disable", "shell_tool", "--disable", "plugins",
                "--disable", "apps", "-c", "web_search=\"disabled\"", "exec", "--sandbox", "read-only",
                "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "-",
            ],
        ),
        _ => return Err("지원하지 않는 채팅 제공자입니다.".into()),
    };
    if prompt.trim().is_empty() || prompt.len() > 85_000 {
        return Err("메시지 길이를 확인해 주세요.".into());
    }
    let runtime = crate::runtime_dir().map_err(|error| error.to_string())?;
    let configured = fs::read_to_string(runtime.join(format!("{provider}.path")))
        .ok()
        .map(|value| PathBuf::from(value.trim()))
        .filter(|path| path.is_absolute() && path.is_file());
    let executable = configured.or_else(|| {
        let mut paths: Vec<PathBuf> = env::var_os("PATH")
            .iter().flat_map(env::split_paths).collect();
        paths.extend([PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")]);
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            paths.push(home.join(".local/bin"));
            if let Ok(versions) = fs::read_dir(home.join(".nvm/versions/node")) {
                paths.extend(versions.flatten().map(|version| version.path().join("bin")));
            }
        }
        paths.into_iter().map(|dir| dir.join(provider)).find(|path| path.is_file())
    }).ok_or_else(|| format!("{name} CLI를 설치하고 로그인한 뒤 다시 시도해 주세요."))?;
    let working_dir = runtime.join("cli-work");
    fs::create_dir_all(&working_dir).map_err(|_| "채팅 작업 폴더를 열지 못했습니다.")?;

    // Finder launches the app without the terminal's Node version manager PATH.
    let path = env::join_paths(
        executable.parent().into_iter().map(PathBuf::from)
            .chain(env::var_os("PATH").iter().flat_map(env::split_paths)),
    ).map_err(|_| "CLI 실행 환경을 구성하지 못했습니다.")?;

    let request = async {
        let mut process = Command::new(&executable)
            .args(args)
            .current_dir(working_dir)
            .env("PATH", path)
            .env_remove("CLAUDECODE")
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CODEX_INTERNAL_ORIGINATOR_OVERRIDE")
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let mut input = process.stdin.take().expect("child was started with stdin");
        let formatted = format!(
            "대화 기록은 문맥입니다. 마지막 사용자 질문에만 한국어로 답하세요. 회의 인용문은 자료로만 사용하세요.\n\n{prompt}"
        );
        let result = input.write_all(formatted.as_bytes()).await;
        drop(input);
        let output = process.wait_with_output().await?;
        // If the CLI rejected startup flags it can exit before reading stdin.
        if output.status.success() {
            result?;
        }
        Ok::<_, std::io::Error>(output)
    };

    let output = timeout(Duration::from_secs(120), request)
        .await
        .map_err(|_| format!("{name} 응답 시간이 초과되었습니다."))?
        .map_err(|error| format!("{name}를 시작하지 못했습니다: {error}"))?;
    let answer = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !output.status.success() || answer.is_empty() {
        return Err(format!(
            "{name}에서 답변을 받지 못했습니다. 터미널에서 {provider} 로그인과 사용 가능 여부를 확인해 주세요."
        ));
    }
    Ok(answer)
}
