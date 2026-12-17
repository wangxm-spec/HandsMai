//! 构建脚本：Tauri 常规生成；顺带保证开发期能找得到资源目录。
//!
//! 绿色版的模型 / 配置都跟着程序根目录走（见 `infra/storage/paths.rs`），
//! 构建期只需要把 `tauri_build` 的产物生成出来即可。
fn main() {
    // 开发期根目录就是仓库根：配置里用 `HANDSMAI_ROOT` 覆盖时忽略这里。
    println!("cargo:rerun-if-env-changed=HANDSMAI_ROOT");
    // macOS：sherpa-onnx 的运行库随包放到 `HandsMai.app/Contents/Frameworks`，
    // 给可执行文件补一条 rpath（crate 自己只加了 @loader_path）
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path/../Frameworks");
    }
    tauri_build::build()
}
