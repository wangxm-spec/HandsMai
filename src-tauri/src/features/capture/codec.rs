//! 图像编解码小工具：PNG 编解码 + data URL / 文件读取。

use crate::infra::errors::{AppError, AppResult};
use base64::Engine;

/// 把 RGBA 编成 PNG 字节
pub fn encode_png_rgba(rgba: &[u8], width: u32, height: u32) -> AppResult<Vec<u8>> {
    let expected = width as usize * height as usize * 4;
    if rgba.len() < expected {
        return Err(AppError::invalid(format!(
            "像素缓冲区长度不对（{} < {}）",
            rgba.len(),
            expected
        )));
    }
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|err| AppError::other(format!("PNG 编码头失败：{}", err)))?;
        writer
            .write_image_data(&rgba[..expected])
            .map_err(|err| AppError::other(format!("PNG 编码失败：{}", err)))?;
    }
    Ok(out)
}

/// 解码 PNG，统一成 RGBA8
pub fn decode_png(bytes: &[u8]) -> AppResult<(Vec<u8>, u32, u32)> {
    let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    let mut reader = decoder
        .read_info()
        .map_err(|err| AppError::invalid(format!("不是合法的 PNG：{}", err)))?;
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|err| AppError::invalid(format!("PNG 解码失败：{}", err)))?;
    let data = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => data.to_vec(),
        png::ColorType::Rgb => data
            .chunks_exact(3)
            .flat_map(|px| [px[0], px[1], px[2], 255])
            .collect(),
        png::ColorType::Grayscale => data.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        png::ColorType::GrayscaleAlpha => data
            .chunks_exact(2)
            .flat_map(|px| [px[0], px[0], px[0], px[1]])
            .collect(),
        other => {
            return Err(AppError::invalid(format!(
                "暂不支持这种 PNG 颜色类型：{:?}",
                other
            )))
        }
    };
    Ok((rgba, info.width, info.height))
}

/// `data:image/png;base64,xxxx` → PNG 字节
pub fn bytes_from_data_url(data_url: &str) -> AppResult<Vec<u8>> {
    let text = data_url.trim();
    let payload = match text.split_once(',') {
        Some((head, rest)) if head.starts_with("data:") => rest,
        _ => text,
    };
    base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|err| AppError::invalid(format!("data URL 不是合法的 base64：{}", err)))
}
