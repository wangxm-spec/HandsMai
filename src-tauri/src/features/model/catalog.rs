//! **内置模型清单**：程序认得的模型，按两个选项卡分开。
//!
//! | 选项卡 | kind | 模型 |
//! | --- | --- | --- |
//! | 手势识别模型 `gesture` | `hand` / `gesture` / `face` | MediaPipe 手部关键点 / 手势分类 / 人脸关键点 |
//! | 语音识别模型 `voice` | `asr` | SenseVoice / Paraformer（sherpa-onnx） |
//!
//! ## 一个模型一个落点目录
//! 单文件模型（`.task`）直接放进 `resource/models/<id>/`；
//! 语音模型是 `.tar.bz2` 整包，下完用系统 `tar.exe` 解开（Win10 1803+ 自带），
//! 解完删压缩包，只留目录里的 `model*.onnx` + `tokens.txt`。
//!
//! ## 用户自己加的模型
//! 不进这张表：登记在 `resource/models/index.json`，只记目录路径，
//! 不搬用户的大文件（见 `model/mod.rs` 的 `CustomEntry`）。

/// 一个可下载文件
#[derive(Debug, Clone, Copy)]
pub struct ModelFile {
    /// 相对模型目录的落点
    pub path: &'static str,
    /// 下载地址（按顺序尝试，第一个失败换下一个）
    pub urls: &'static [&'static str],
    /// 大致字节数（真实大小以 Content-Length 为准；只用于界面显示）
    pub size: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct BuiltinModel {
    pub id: &'static str,
    /// `gesture` | `voice`
    pub tab: &'static str,
    /// `hand` | `gesture` | `face` | `asr`
    pub kind: &'static str,
    pub title: &'static str,
    pub summary: &'static str,
    pub license: &'static str,
    /// 手势类：主文件名（前端用 `hm-media://` 直接加载它）；语音类留空
    pub primary_file: &'static str,
    /// 语音类：引擎族（`sense_voice` / `paraformer`）
    pub family: &'static str,
    pub files: &'static [ModelFile],
    /// 文件是不是整包（下完要解压）
    pub archive: bool,
}

pub const BUILTIN: &[BuiltinModel] = &[
    BuiltinModel {
        id: "mediapipe-hand",
        tab: "gesture",
        kind: "hand",
        title: "手部关键点（Hand Landmarker）",
        summary: "MediaPipe 手部 21 点模型，所有手势都依赖它。",
        license: "Apache-2.0",
        primary_file: "hand_landmarker.task",
        family: "",
        files: &[ModelFile {
            path: "hand_landmarker.task",
            urls: &[
                "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
                "https://hf-mirror.com/mediapipe/hand_landmarker/resolve/main/hand_landmarker.task",
            ],
            size: 7_820_000,
        }],
        archive: false,
    },
    BuiltinModel {
        id: "mediapipe-gesture",
        tab: "gesture",
        kind: "gesture",
        title: "手势分类（Gesture Recognizer）",
        summary: "MediaPipe 手势分类模型，仅调试界面使用。",
        license: "Apache-2.0",
        primary_file: "gesture_recognizer.task",
        family: "",
        files: &[ModelFile {
            path: "gesture_recognizer.task",
            urls: &[
                "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
                "https://hf-mirror.com/mediapipe/gesture_recognizer/resolve/main/gesture_recognizer.task",
            ],
            size: 8_300_000,
        }],
        archive: false,
    },
    BuiltinModel {
        id: "mediapipe-face",
        tab: "gesture",
        kind: "face",
        title: "人脸关键点（Face Landmarker）",
        summary: "MediaPipe 478 点人脸模型，用于定位嘴唇。",
        license: "Apache-2.0",
        primary_file: "face_landmarker.task",
        family: "",
        files: &[ModelFile {
            path: "face_landmarker.task",
            urls: &[
                "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
                "https://hf-mirror.com/mediapipe/face_landmarker/resolve/main/face_landmarker.task",
            ],
            size: 3_760_000,
        }],
        archive: false,
    },
    BuiltinModel {
        id: "sense-voice",
        tab: "voice",
        kind: "asr",
        title: "SenseVoice 多语种",
        summary: "中英日韩粤离线识别，约 230 MB。",
        license: "MIT / Apache-2.0",
        primary_file: "",
        family: "sense_voice",
        files: &[ModelFile {
            path: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
            urls: &[
                "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
                "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
            ],
            size: 230_000_000,
        }],
        archive: true,
    },
    BuiltinModel {
        id: "paraformer-zh-small",
        tab: "voice",
        kind: "asr",
        title: "Paraformer 中文轻量",
        summary: "中文轻量模型，启动快，约 113 MB。",
        license: "Apache-2.0",
        primary_file: "",
        family: "paraformer",
        files: &[ModelFile {
            path: "sherpa-onnx-paraformer-zh-small-2024-03-09.tar.bz2",
            urls: &[
                "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-small-2024-03-09.tar.bz2",
                "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-small-2024-03-09.tar.bz2",
            ],
            size: 113_000_000,
        }],
        archive: true,
    },
    BuiltinModel {
        id: "silero-vad",
        tab: "voice",
        kind: "vad",
        title: "VAD 断句（silero）",
        summary: "判断「你说完了没有」。实时出字靠它把连续语音切成一句一句，约 1 MB。",
        license: "MIT",
        primary_file: "silero_vad.int8.onnx",
        family: "",
        files: &[ModelFile {
            path: "silero_vad.int8.onnx",
            urls: &[
                "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.int8.onnx",
                "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.int8.onnx",
            ],
            size: 1_000_000,
        }],
        archive: false,
    },
];

pub fn find(id: &str) -> Option<&'static BuiltinModel> {
    BUILTIN.iter().find(|item| item.id == id)
}

/// 语音模型目录里找主权重（`model*.onnx`，优先 int8）
pub fn find_asr_model_file(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let names = ["model.int8.onnx", "model.onnx"];
    for name in names {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    // 自定义目录：递归找第一个 .onnx
    walkdir::WalkDir::new(dir)
        .max_depth(3)
        .into_iter()
        .filter_map(Result::ok)
        .find(|entry| {
            entry.file_type().is_file()
                && entry
                    .path()
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("onnx"))
        })
        .map(|entry| entry.into_path())
}

/// 手势模型目录里找主文件（`.task`）
pub fn find_task_file(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let mut fallback = None;
    for entry in std::fs::read_dir(dir).ok()?.filter_map(Result::ok) {
        let path = entry.path();
        if path.is_file()
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("task"))
        {
            if entry
                .file_name()
                .to_string_lossy()
                .ends_with("_landmarker.task")
                || entry.file_name().to_string_lossy().contains("recognizer")
            {
                return Some(path);
            }
            fallback.get_or_insert(path);
        }
    }
    fallback
}

/// 语音模型目录是否装好：有 tokens.txt 且有 .onnx
pub fn asr_dir_installed(dir: &std::path::Path) -> bool {
    dir.join("tokens.txt").is_file() && find_asr_model_file(dir).is_some()
}

/// VAD 模型目录里找权重（`silero_vad.int8.onnx` 或任一个 `.onnx`）
pub fn find_vad_model_file(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    if dir.join("silero_vad.int8.onnx").is_file() {
        return Some(dir.join("silero_vad.int8.onnx"));
    }
    walkdir::WalkDir::new(dir)
        .max_depth(2)
        .into_iter()
        .filter_map(Result::ok)
        .find(|entry| {
            entry.file_type().is_file()
                && entry
                    .path()
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("onnx"))
        })
        .map(|entry| entry.into_path())
}

/// VAD 模型目录是否装好：有 .onnx 即可
pub fn vad_dir_installed(dir: &std::path::Path) -> bool {
    find_vad_model_file(dir).is_some()
}
