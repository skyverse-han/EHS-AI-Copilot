#!/usr/bin/env bash
# 用本机原生工具打安装包。不调用 electron-builder。
# 打不出的平台只记录原因，不写空文件冒充安装包。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUST="$ROOT/rust"
OUT="$ROOT/dist"
STAGE="$OUT/stage"
REPORT="$OUT/package-report.txt"
VERSION="1.1.3"
APP_NAME="EHS management system"
BIN_NAME="compliancevault"
OCR_SRC="$RUST/assets/ocr"
DESKTOP="$RUST/packaging/ehs-management-system.desktop"

mkdir -p "$OUT"
: > "$REPORT"

log() {
  printf '%s\n' "$*" | tee -a "$REPORT"
}

have() {
  command -v "$1" >/dev/null 2>&1
}

record_ok() {
  local path="$1"
  if [[ ! -f "$path" ]]; then
    log "失败：声称打出了 $path，但文件不存在"
    return 1
  fi
  local size
  size="$(wc -c < "$path" | tr -d ' ')"
  if [[ "$size" -lt 1024 ]]; then
    log "失败：$path 体积 ${size} 字节，不像安装包"
    return 1
  fi
  log "打出 $path （${size} 字节）"
}

record_skip() {
  log "未打出 $1：$2"
}

copy_ocr() {
  local dest="$1"
  mkdir -p "$dest"
  cp -a "$OCR_SRC/chi_sim.traineddata" "$OCR_SRC/eng.traineddata" "$OCR_SRC/LICENSE" "$OCR_SRC/sources.json" "$dest/"
}

make_icon() {
  local dest="$1"
  mkdir -p "$(dirname "$dest")"
  if have convert; then
    convert -size 256x256 xc:'#A64227' -fill white -gravity center -pointsize 72 -annotate 0 'EHS' "$dest"
  else
    # 最小合法 PNG，避免 AppImage 因缺图标失败。
    printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' | base64 -d > "$dest"
  fi
}

log "打包开始：$(uname -s) $(uname -m)"
log "应用名：$APP_NAME"

if [[ ! -f "$OCR_SRC/sources.json" ]]; then
  log "失败：找不到 $OCR_SRC/sources.json"
  exit 1
fi

log "编译 Linux 发布二进制"
cargo build --manifest-path "$RUST/Cargo.toml" -p vault-ui --bin "$BIN_NAME" --release
LINUX_BIN="$RUST/target/release/$BIN_NAME"
if [[ ! -x "$LINUX_BIN" ]]; then
  log "失败：没有 Linux 二进制 $LINUX_BIN"
  exit 1
fi
log "Linux 二进制 $LINUX_BIN （$(wc -c < "$LINUX_BIN" | tr -d ' ') 字节）"

# --- Linux deb ---
if have dpkg-deb; then
  DEB_ROOT="$STAGE/deb"
  rm -rf "$DEB_ROOT"
  mkdir -p "$DEB_ROOT/DEBIAN" "$DEB_ROOT/usr/bin" "$DEB_ROOT/usr/share/ehs-management-system/ocr" \
    "$DEB_ROOT/usr/share/applications" "$DEB_ROOT/usr/share/icons/hicolor/256x256/apps"
  cp "$LINUX_BIN" "$DEB_ROOT/usr/bin/$BIN_NAME"
  chmod 755 "$DEB_ROOT/usr/bin/$BIN_NAME"
  copy_ocr "$DEB_ROOT/usr/share/ehs-management-system/ocr"
  cp "$DESKTOP" "$DEB_ROOT/usr/share/applications/ehs-management-system.desktop"
  make_icon "$DEB_ROOT/usr/share/icons/hicolor/256x256/apps/ehs-management-system.png"
  cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: ehs-management-system
Version: $VERSION
Section: utils
Priority: optional
Architecture: amd64
Depends: libc6, libgtk-3-0, libxkbcommon0, libxkbcommon-x11-0, tesseract-ocr
Maintainer: EHS management system
Description: $APP_NAME
 本地 EHS 管理工作台。界面为简体中文。
EOF
  DEB_PATH="$OUT/ehs-management-system_${VERSION}_amd64.deb"
  rm -f "$DEB_PATH"
  dpkg-deb --build "$DEB_ROOT" "$DEB_PATH"
  record_ok "$DEB_PATH"
else
  record_skip "Linux deb" "本机没有 dpkg-deb"
fi

# --- Linux AppImage ---
APPIMAGE_TOOL=""
LINUXDEPLOY=""
for candidate in \
  "${APPIMAGETOOL:-}" \
  /tmp/appimage-tools/appimagetool-x86_64.AppImage \
  "$ROOT/rust/packaging/appimagetool-x86_64.AppImage"; do
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    APPIMAGE_TOOL="$candidate"
    break
  fi
done
for candidate in \
  "${LINUXDEPLOY:-}" \
  /tmp/appimage-tools/linuxdeploy-x86_64.AppImage \
  "$ROOT/rust/packaging/linuxdeploy-x86_64.AppImage"; do
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    LINUXDEPLOY="$candidate"
    break
  fi
done

if [[ -n "$APPIMAGE_TOOL" ]]; then
  APPDIR="$STAGE/AppDir"
  rm -rf "$APPDIR"
  mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/ehs-management-system/ocr" \
    "$APPDIR/usr/share/applications" "$APPDIR/usr/share/icons/hicolor/256x256/apps"
  cp "$LINUX_BIN" "$APPDIR/usr/bin/$BIN_NAME"
  chmod 755 "$APPDIR/usr/bin/$BIN_NAME"
  copy_ocr "$APPDIR/usr/share/ehs-management-system/ocr"
  cp "$DESKTOP" "$APPDIR/ehs-management-system.desktop"
  cp "$DESKTOP" "$APPDIR/usr/share/applications/ehs-management-system.desktop"
  make_icon "$APPDIR/ehs-management-system.png"
  cp "$APPDIR/ehs-management-system.png" "$APPDIR/usr/share/icons/hicolor/256x256/apps/ehs-management-system.png"
  cat > "$APPDIR/AppRun" <<'EOF'
#!/bin/sh
HERE="$(dirname "$(readlink -f "$0")")"
export COMPLIANCE_VAULT_OCR_DIR="$HERE/usr/share/ehs-management-system/ocr"
exec "$HERE/usr/bin/compliancevault" "$@"
EOF
  chmod 755 "$APPDIR/AppRun"
  if [[ -n "$LINUXDEPLOY" ]]; then
    ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$LINUXDEPLOY" --appdir "$APPDIR" --executable "$APPDIR/usr/bin/$BIN_NAME" --desktop-file "$APPDIR/ehs-management-system.desktop" --icon-file "$APPDIR/ehs-management-system.png" || true
  fi
  APPIMAGE_PATH="$OUT/EHS_management_system-${VERSION}-x86_64.AppImage"
  rm -f "$APPIMAGE_PATH"
  ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$APPIMAGE_TOOL" "$APPDIR" "$APPIMAGE_PATH"
  record_ok "$APPIMAGE_PATH"
else
  record_skip "Linux AppImage" "本机没有 appimagetool"
fi

# --- Windows ---
WINDOWS_BIN=""
if rustup target list --installed | grep -q 'x86_64-pc-windows-gnu' && have x86_64-w64-mingw32-gcc; then
  log "尝试交叉编译 Windows GNU 目标"
  if cargo build --manifest-path "$RUST/Cargo.toml" -p vault-ui --bin "$BIN_NAME" --release --target x86_64-pc-windows-gnu; then
    if [[ -f "$RUST/target/x86_64-pc-windows-gnu/release/${BIN_NAME}.exe" ]]; then
      WINDOWS_BIN="$RUST/target/x86_64-pc-windows-gnu/release/${BIN_NAME}.exe"
      log "Windows 二进制 $WINDOWS_BIN （$(wc -c < "$WINDOWS_BIN" | tr -d ' ') 字节）"
    else
      record_skip "Windows nsis" "交叉编译结束但没有 ${BIN_NAME}.exe"
      record_skip "Windows msi" "交叉编译结束但没有 ${BIN_NAME}.exe"
    fi
  else
    record_skip "Windows nsis" "无法在这台 Linux 机器上交叉编译 Windows 图形程序（eframe/winit 需要 Windows 图形与系统库）"
    record_skip "Windows msi" "无法在这台 Linux 机器上交叉编译 Windows 图形程序（eframe/winit 需要 Windows 图形与系统库）"
  fi
else
  record_skip "Windows nsis" "本机没有 Windows 交叉编译工具链（需要 x86_64-pc-windows-gnu 与 mingw）"
  record_skip "Windows msi" "本机没有 Windows 交叉编译工具链（需要 x86_64-pc-windows-gnu 与 mingw）"
fi

if [[ -n "$WINDOWS_BIN" ]]; then
  WIN_STAGE="$STAGE/windows"
  rm -rf "$WIN_STAGE"
  mkdir -p "$WIN_STAGE/ocr"
  cp "$WINDOWS_BIN" "$WIN_STAGE/${BIN_NAME}.exe"
  copy_ocr "$WIN_STAGE/ocr"

  if have makensis; then
    NSIS_PATH="$OUT/EHS_management_system-${VERSION}-windows-x64-setup.exe"
    NSIS_SCRIPT="$STAGE/ehs-setup.nsi"
    cat > "$NSIS_SCRIPT" <<EOF
Name "$APP_NAME"
OutFile "$NSIS_PATH"
InstallDir "\$LOCALAPPDATA\\EHS management system"
RequestExecutionLevel user
Page directory
Page instfiles
Section
  SetOutPath "\$INSTDIR"
  File "$WIN_STAGE/${BIN_NAME}.exe"
  SetOutPath "\$INSTDIR\\ocr"
  File "$WIN_STAGE/ocr/chi_sim.traineddata"
  File "$WIN_STAGE/ocr/eng.traineddata"
  File "$WIN_STAGE/ocr/LICENSE"
  File "$WIN_STAGE/ocr/sources.json"
  CreateShortCut "\$DESKTOP\\$APP_NAME.lnk" "\$INSTDIR\\${BIN_NAME}.exe"
SectionEnd
EOF
    rm -f "$NSIS_PATH"
    if makensis "$NSIS_SCRIPT"; then
      record_ok "$NSIS_PATH"
    else
      record_skip "Windows nsis" "makensis 执行失败"
    fi
  else
    record_skip "Windows nsis" "本机没有 makensis"
  fi

  if have wixl; then
    MSI_PATH="$OUT/EHS_management_system-${VERSION}-windows-x64.msi"
    rm -f "$MSI_PATH"
    if wixl -D SourceDir="$WIN_STAGE" -o "$MSI_PATH" "$ROOT/rust/packaging/ehs-management-system.wxs"; then
      record_ok "$MSI_PATH"
    else
      record_skip "Windows msi" "wixl 执行失败"
    fi
  else
    record_skip "Windows msi" "本机没有 wixl，无法生成 MSI"
  fi
fi

# --- macOS ---
if [[ "$(uname -s)" == "Darwin" ]]; then
  record_skip "macOS dmg" "当前脚本尚未在 macOS 上执行 hdiutil；请在 Mac 上补跑"
else
  record_skip "macOS dmg" "这台机器是 Linux，没有 Apple SDK、codesign 或 hdiutil，不能打出可运行的 macOS dmg"
fi

log "打包结束"
