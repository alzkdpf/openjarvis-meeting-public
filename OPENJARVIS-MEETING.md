# OpenJarvis Meeting for macOS

This project extends OpenJarvis with Korean meeting transcription, meeting notes, and a chat panel for Apple Silicon Macs. The desktop app uses Rust and Tauri. Transcription runs locally through Fun-ASR MLT Nano. The chat panel can use Ollama or a locally installed Claude Code or Codex CLI.

See [package-dmg.sh](desktop-meeting/package-dmg.sh) for the installer build. The script uses an existing local runtime and model cache. Check the bundled model licenses and notices before distributing a built installer.

Upstream project is [OpenJarvis](https://github.com/open-jarvis/OpenJarvis). This snapshot adds the meeting mode, Fun-ASR integration, and macOS packaging. See [LICENSE](LICENSE).
