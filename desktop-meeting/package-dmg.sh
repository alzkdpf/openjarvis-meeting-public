#!/bin/bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
data="${OPENJARVIS_MEETING_DATA:-$HOME/Library/Application Support/OpenJarvis Meeting}"
destination="${1:?Pass the destination path for the DMG}"
stage=$(mktemp -d "${TMPDIR:-/tmp}/openjarvis-meeting.XXXXXX")
trap 'rm -rf "$stage"' EXIT

# All of these models are public assets. Keep runtime state, chats, credentials,
# logs and the user's CLI paths out of the disk image.
model=Fun-ASR-MLT-Nano-2512-Q6_K.gguf
test -f "$data/fun-asr/$model"
for name in qwen2.5:3b gemma3:4b; do
    test -f "$data/models/manifests/registry.ollama.ai/library/${name%:*}/${name#*:}"
done

(
    cd "$project/frontend"
    env -u VITE_API_URL -u VITE_OPENJARVIS_API_KEY -u VITE_SUPABASE_URL \
        -u VITE_SUPABASE_ANON_KEY npm run build
)
(
    cd "$project/desktop-meeting"
    CARGO_PROFILE_DEV_DEBUG=0 \
        RUSTFLAGS="--remap-path-prefix=$project=/build/openjarvis --remap-path-prefix=$HOME=/build/home" \
        ../frontend/node_modules/.bin/tauri build --debug --bundles app
)

app="$stage/OpenJarvis 회의.app"
ditto "$project/desktop-meeting/target/debug/bundle/macos/OpenJarvis 회의.app" "$app"
payload="$app/Contents/Resources/runtime"
mkdir -p "$payload/backend" "$payload/fun-asr"
python_home=$(dirname "$(dirname "$(realpath "$data/.venv/bin/python")")")
rsync -a --exclude '__pycache__' --exclude '*.pyc' --exclude '.DS_Store' "$python_home/" "$payload/python/"
install_name_tool -id '@rpath/libpython3.12.dylib' "$payload/python/lib/libpython3.12.dylib"
codesign --force --sign - "$payload/python/lib/libpython3.12.dylib"
python3 - "$python_home" "$payload/python/lib/python3.12/_sysconfigdata__darwin_darwin.py" <<'PY_CONFIG'
from pathlib import Path
import sys

source, target = sys.argv[1:]
config = Path(target)
text = config.read_text().replace(source, "/__openjarvis_python__")
config.write_text(text + """
# Resolve uv's build-machine prefix against the bundled interpreter.
import sys as _sys
for _key, _value in build_time_vars.items():
    if isinstance(_value, str):
        build_time_vars[_key] = _value.replace("/__openjarvis_python__", _sys.base_prefix)
""")
PY_CONFIG
site_packages="$data/.venv/lib/python3.12/site-packages"
rsync -a --exclude '.DS_Store' --exclude '__pycache__' --exclude '*.pth' --exclude 'direct_url.json' "$site_packages/" "$payload/packages/"
rsync -a --exclude '.DS_Store' --exclude '__pycache__' "$project/src/" "$payload/backend/src/"
ditto --norsrc --noextattr "$data/ollama" "$payload/ollama"
ditto --norsrc --noextattr "$data/huggingface" "$payload/huggingface"
cp -X -c "$data/fun-asr/$model" "$payload/fun-asr/$model" 2>/dev/null ||
    cp -X "$data/fun-asr/$model" "$payload/fun-asr/$model"

# Seed only the two Ollama models offered by this release and their referenced blobs.
for name in qwen2.5:3b gemma3:4b; do
    manifest="manifests/registry.ollama.ai/library/${name%:*}/${name#*:}"
    mkdir -p "$payload/models/$(dirname "$manifest")" "$payload/models/blobs"
    cp "$data/models/$manifest" "$payload/models/$manifest"
    license=$(jq -er '.layers[] | select(.mediaType == "application/vnd.ollama.image.license") | .digest' "$data/models/$manifest")
    mkdir -p "$app/Contents/Resources/Third Party Notices"
    cp "$data/models/blobs/sha256-${license#sha256:}" "$app/Contents/Resources/Third Party Notices/${name/:/-}-LICENSE.txt"
    while IFS= read -r digest; do
        blob="sha256-${digest#sha256:}"
        test -f "$payload/models/blobs/$blob" && continue
        cp -X -c "$data/models/blobs/$blob" "$payload/models/blobs/$blob" 2>/dev/null ||
            cp -X "$data/models/blobs/$blob" "$payload/models/blobs/$blob"
    done < <(jq -r '.config.digest, .layers[].digest' "$data/models/$manifest")
done

cat > "$payload/meeting.toml" <<TOML
[speech]
backend = "fun-asr"
model = "fun-asr/$model"
language = "ko"

[analytics]
enabled = false
choice_recorded = true

[server]
agent = ""
model = "qwen2.5:3b"
TOML

notices="$app/Contents/Resources/Third Party Notices"
cp "$project/LICENSE" "$notices/OpenJarvis-LICENSE.txt"
curl -fsSL 'https://huggingface.co/handy-computer/Fun-ASR-MLT-Nano-2512-gguf/raw/main/LICENSE' -o "$notices/Fun-ASR-LICENSE.txt"
curl -fsSL 'https://huggingface.co/handy-computer/Fun-ASR-MLT-Nano-2512-gguf/raw/main/NOTICE' -o "$notices/Fun-ASR-GGUF-NOTICE.txt"
cat > "$notices/NOTICE.txt" <<'NOTICE'
OpenJarvis Meeting is a modified distribution of OpenJarvis (Apache 2.0).
Upstream source: https://github.com/open-jarvis/OpenJarvis
Changes include the meeting screen, transcription backend, and macOS app packaging.

Fun-ASR-MLT-Nano-2512 is from FunAudioLLM / Alibaba Group.
GGUF conversion by handy-computer (see Fun-ASR-GGUF-NOTICE.txt).

Qwen is licensed under the Qwen RESEARCH LICENSE AGREEMENT, Copyright (c) Alibaba Cloud. All Rights Reserved.
The bundled Qwen 2.5 3B Ollama build is provided for non-commercial research or evaluation only.

Gemma is provided under and subject to the Gemma Terms of Use found at ai.google.dev/gemma/terms
The bundled Gemma 3 4B model may be used or shared only under those terms,
including the binding restrictions in section 3.2 and the linked Prohibited Use Policy.

The Qwen and Gemma model weights are the GGUF conversions distributed by Ollama.
Their license text is included in this directory. This package does not further modify the weights.

Bundled open source components retain their license and attribution files.
Ollama source: https://github.com/ollama/ollama/tree/v0.40.21
transcribe.cpp source: https://github.com/handy-computer/transcribe.cpp/tree/v0.4.1
PyAV source: https://github.com/PyAV-Org/PyAV
FFmpeg source: https://ffmpeg.org/download.html
Python runtime source: https://github.com/astral-sh/python-build-standalone
NOTICE

# Report filenames only. A match holds the disk image until the build machine's
# account details and user-specific artifacts have been removed.
if LC_ALL=C rg --hidden --no-ignore -a -l -F -e "$HOME/" "$app"; then
    printf '%s\n' 'The bundle contains build-machine home paths.' >&2
    exit 1
fi

codesign --force --sign - --entitlements "$project/desktop-meeting/Entitlements.plist" "$app"
codesign --verify --strict "$app"
ln -s /Applications "$stage/Applications"
cat > "$stage/설치 안내.txt" <<'TXT'
OpenJarvis 회의 · Apple Silicon Mac

OpenJarvis 회의.app을 Applications 폴더로 끌어 놓고 실행하세요.
처음 실행하면 포함된 로컬 모델을 앱 데이터 폴더에 준비합니다.
회의 시작을 누르고 macOS의 마이크 권한 요청을 승인하세요.

한국어 받아쓰기와 로컬 회의록 작성에는 별도 모델 다운로드나 계정이 필요 없습니다.
Claude Code와 Codex 채팅을 사용하려면 해당 CLI를 별도로 설치하고 로그인하세요.
이 빌드는 로컬 서명으로 배포하며 Apple 공증은 포함하지 않습니다.
포함된 Qwen은 비상업 연구·평가용입니다. Gemma는 사용 약관 제3.2절의
사용 제한이 적용됩니다. 앱 번들의 Third Party Notices를 확인하세요.
TXT

mkdir -p "$(dirname "$destination")"
hdiutil create -ov -fs APFS -format UDZO -imagekey zlib-level=1 \
    -volname 'OpenJarvis 회의' -srcfolder "$stage" "$destination"
