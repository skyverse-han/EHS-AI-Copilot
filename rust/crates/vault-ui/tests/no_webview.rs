//! 业务 crate 不依赖 WebView、Node 或 NAPI。对照原来的「原生依赖必须 external」。

use std::fs;
use std::path::{Path, PathBuf};

const FORBIDDEN: &[&str] = &[
    "webview",
    "web-view",
    "wry",
    "tauri",
    "tao",
    "napi",
    "napi-derive",
    "neon",
    "neon-runtime",
    "electron",
    "node",
    "nodejs",
    "node-bindgen",
    "libnode",
];

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn crate_manifests(root: &Path) -> Vec<PathBuf> {
    let crates = root.join("crates");
    let mut manifests = vec![root.join("Cargo.toml")];
    for entry in fs::read_dir(&crates).unwrap() {
        let path = entry.unwrap().path().join("Cargo.toml");
        if path.is_file() {
            manifests.push(path);
        }
    }
    manifests
}

fn mentions_forbidden(text: &str) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    FORBIDDEN
        .iter()
        .filter(|name| {
            lower.lines().any(|line| {
                let trimmed = line.trim();
                if trimmed.starts_with('#') {
                    return false;
                }
                trimmed == **name
                    || trimmed.starts_with(&format!("{name} "))
                    || trimmed.starts_with(&format!("{name}="))
                    || trimmed.contains(&format!("name = \"{name}\""))
                    || trimmed.contains(&format!("{name} ="))
            })
        })
        .map(|name| (*name).to_string())
        .collect()
}

#[test]
fn business_crates_do_not_depend_on_webview_node_or_napi() {
    let root = workspace_root();
    let mut offenders = Vec::new();
    for manifest in crate_manifests(&root) {
        let text = fs::read_to_string(&manifest).unwrap();
        let hits = mentions_forbidden(&text);
        if !hits.is_empty() {
            offenders.push(format!("{}: {}", manifest.display(), hits.join(", ")));
        }
    }
    let lock = fs::read_to_string(root.join("Cargo.lock")).unwrap();
    for name in FORBIDDEN {
        let needle = format!("name = \"{name}\"");
        if lock.contains(&needle) {
            offenders.push(format!("Cargo.lock contains {name}"));
        }
    }
    assert!(
        offenders.is_empty(),
        "业务 crate 不能依赖 WebView、Node 或 NAPI：{offenders:?}"
    );
}

#[test]
fn runtime_tree_has_no_typescript_electron_or_vite() {
    let repo = workspace_root().join("..");
    for relative in [
        "src",
        "package-lock.json",
        "vite.config.ts",
        "vitest.config.ts",
        "electron-builder.yml",
        "tailwind.config.js",
        "postcss.config.js",
        "index.html",
        "tsconfig.json",
    ] {
        assert!(
            !repo.join(relative).exists(),
            "运行路径上不应再有 {relative}"
        );
    }
    let package = fs::read_to_string(repo.join("package.json")).unwrap_or_default();
    for needle in ["electron", "react", "zustand", "tailwind", "vite"] {
        assert!(
            !package.to_ascii_lowercase().contains(needle),
            "package.json 仍包含 {needle}"
        );
    }
}
