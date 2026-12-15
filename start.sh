#!/usr/bin/env sh
# One-command bootstrap: installs Node.js/npm, Rust and the libraries the app is
# built against if they are missing, then builds and starts OpenStudio. Everything is idempotent, so you can also
# use it to relaunch the app later.
set -eu

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "Node.js / npm not found — installing…"
    if command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update && sudo apt-get install -y nodejs npm
    elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y nodejs npm
    elif command -v dnf5 >/dev/null 2>&1; then
        sudo dnf5 install -y nodejs npm
    elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -Sy --noconfirm nodejs npm
    elif command -v zypper >/dev/null 2>&1; then
        sudo zypper install -y nodejs npm
    elif command -v brew >/dev/null 2>&1; then
        brew install node
    else
        echo "Please install Node.js 22+ from https://nodejs.org and re-run." >&2
        exit 1
    fi
fi

if ! npm --version >/dev/null 2>&1; then
    echo "Node.js is installed but npm is missing. Install npm with your package manager and re-run." >&2
    exit 1
fi

# the system webview, MIDI and a C toolchain (macOS needs the Xcode command line tools, which brew installs)
if [ "$(uname)" = Linux ] && ! { command -v cc && pkg-config --exists webkit2gtk-4.1 alsa; } >/dev/null 2>&1; then
    echo "Installing the libraries OpenStudio is built against…"
    if command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update && sudo apt-get install -y build-essential pkg-config curl libwebkit2gtk-4.1-dev libasound2-dev gstreamer1.0-plugins-good
    elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y gcc pkgconf-pkg-config curl webkit2gtk4.1-devel alsa-lib-devel gstreamer1-plugins-good
    elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --needed --noconfirm base-devel curl webkit2gtk-4.1 alsa-lib gst-plugins-good
    else
        echo "Please install the development packages of WebKitGTK 4.1 and ALSA, then re-run." >&2
        exit 1
    fi
fi

[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
if ! command -v cargo >/dev/null 2>&1; then
    echo "Rust not found — installing it with rustup…"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
    . "$HOME/.cargo/env"
fi

npm install
npm start
