//! 从 PDF 字节还原各页文本和扫描页图像。处理压缩流、ToUnicode 和页面图片。

use std::collections::BTreeMap;
use std::io::Cursor;

use lopdf::content::Content;
use lopdf::{Document, Object, ObjectId};

use crate::ocr::{validate_ocr_image, OCR_MAX_PIXELS, OCR_MAX_SIDE};
use crate::pdf::{ParseError, PdfPageInput, PdfTextItem};

const OCR_RENDER_SCALE: f64 = 3.0;

pub struct LoadedPdfPage {
    pub input: PdfPageInput,
    pub png: Option<Vec<u8>>,
}

pub fn load_pdf_pages(bytes: &[u8], render_images: bool) -> Result<Vec<LoadedPdfPage>, ParseError> {
    let doc = Document::load_mem(bytes)
        .map_err(|_| ParseError::Message("文件不是有效的 PDF 格式".into()))?;
    let pages = doc.get_pages();
    if pages.is_empty() {
        return Err(ParseError::Message("文件不是有效的 PDF 格式".into()));
    }
    let mut loaded = Vec::new();
    for (_number, page_id) in pages {
        let width = page_width(&doc, page_id).unwrap_or(600.0);
        let items = extract_page_items(&doc, page_id).unwrap_or_default();
        let png = if render_images {
            render_page_png(&doc, page_id).ok()
        } else {
            None
        };
        loaded.push(LoadedPdfPage {
            input: PdfPageInput { items, width },
            png,
        });
    }
    Ok(loaded)
}

pub fn render_pdf_page_png(bytes: &[u8], page_number: u32) -> Result<Vec<u8>, ParseError> {
    let doc = Document::load_mem(bytes)
        .map_err(|_| ParseError::Message("文件不是有效的 PDF 格式".into()))?;
    let pages = doc.get_pages();
    let page_id = *pages
        .get(&page_number)
        .ok_or_else(|| ParseError::Message("PDF 页面不存在".into()))?;
    render_page_png(&doc, page_id)
}

fn page_width(doc: &Document, page_id: ObjectId) -> Option<f64> {
    let dict = doc.get_dictionary(page_id).ok()?;
    let media = dict.get(b"MediaBox").ok()?;
    let array = match media {
        Object::Array(values) => values.clone(),
        Object::Reference(id) => doc.get_object(*id).ok()?.as_array().ok()?.clone(),
        _ => return None,
    };
    if array.len() < 4 {
        return None;
    }
    let x0 = number(&array[0])?;
    let x1 = number(&array[2])?;
    Some((x1 - x0).abs())
}

fn extract_page_items(doc: &Document, page_id: ObjectId) -> Result<Vec<PdfTextItem>, ParseError> {
    let fonts = page_fonts(doc, page_id);
    let content_data = doc
        .get_page_content(page_id)
        .map_err(|_| ParseError::Message("无法读取 PDF 页面内容".into()))?;
    let content = Content::decode(&content_data)
        .map_err(|_| ParseError::Message("无法读取 PDF 页面内容".into()))?;
    let mut decoder = FontDecoder::new(doc, fonts);
    let mut items = Vec::new();
    let mut ctm = Matrix::identity();
    let mut stack = Vec::new();
    let mut tm = Matrix::identity();
    let mut tlm = Matrix::identity();
    let mut font_name: Option<Vec<u8>> = None;
    let mut font_size = 12.0;
    let mut leading = 0.0;
    for operation in content.operations {
        match operation.operator.as_str() {
            "q" => stack.push(ctm),
            "Q" => {
                if let Some(saved) = stack.pop() {
                    ctm = saved;
                }
            }
            "cm" if operation.operands.len() >= 6 => {
                if let Some(matrix) = matrix_from(&operation.operands) {
                    ctm = matrix.multiply(ctm);
                }
            }
            "BT" => {
                tm = Matrix::identity();
                tlm = Matrix::identity();
            }
            "ET" => {}
            "Tf" => {
                if let Some(name) = operation.operands.first().and_then(|value| value.as_name().ok())
                {
                    font_name = Some(name.to_vec());
                }
                if let Some(size) = operation.operands.get(1).and_then(number) {
                    font_size = size.abs().max(1.0);
                }
            }
            "TL" => {
                if let Some(value) = operation.operands.first().and_then(number) {
                    leading = value;
                }
            }
            "Td" if operation.operands.len() >= 2 => {
                let tx = number(&operation.operands[0]).unwrap_or(0.0);
                let ty = number(&operation.operands[1]).unwrap_or(0.0);
                tlm = Matrix::translate(tx, ty).multiply(tlm);
                tm = tlm;
            }
            "TD" if operation.operands.len() >= 2 => {
                let tx = number(&operation.operands[0]).unwrap_or(0.0);
                let ty = number(&operation.operands[1]).unwrap_or(0.0);
                leading = -ty;
                tlm = Matrix::translate(tx, ty).multiply(tlm);
                tm = tlm;
            }
            "Tm" if operation.operands.len() >= 6 => {
                if let Some(matrix) = matrix_from(&operation.operands) {
                    tm = matrix;
                    tlm = matrix;
                }
            }
            "T*" => {
                tlm = Matrix::translate(0.0, -leading).multiply(tlm);
                tm = tlm;
            }
            "Tj" => {
                if let Some(bytes) = operation.operands.first().and_then(string_bytes) {
                    show_text(
                        &mut items,
                        &mut tm,
                        ctm,
                        font_size,
                        decoder.decode(font_name.as_deref(), bytes),
                    );
                }
            }
            "TJ" => {
                if let Some(Object::Array(parts)) = operation.operands.first() {
                    for part in parts {
                        if let Some(bytes) = string_bytes(part) {
                            show_text(
                                &mut items,
                                &mut tm,
                                ctm,
                                font_size,
                                decoder.decode(font_name.as_deref(), bytes),
                            );
                        } else if let Some(adjust) = number(part) {
                            let shift = -adjust / 1000.0 * font_size;
                            tm = Matrix::translate(shift, 0.0).multiply(tm);
                        }
                    }
                }
            }
            "'" => {
                tlm = Matrix::translate(0.0, -leading).multiply(tlm);
                tm = tlm;
                if let Some(bytes) = operation.operands.first().and_then(string_bytes) {
                    show_text(
                        &mut items,
                        &mut tm,
                        ctm,
                        font_size,
                        decoder.decode(font_name.as_deref(), bytes),
                    );
                }
            }
            "\"" if operation.operands.len() >= 3 => {
                tlm = Matrix::translate(0.0, -leading).multiply(tlm);
                tm = tlm;
                if let Some(bytes) = operation.operands.get(2).and_then(string_bytes) {
                    show_text(
                        &mut items,
                        &mut tm,
                        ctm,
                        font_size,
                        decoder.decode(font_name.as_deref(), bytes),
                    );
                }
            }
            _ => {}
        }
    }
    Ok(items)
}

fn show_text(
    items: &mut Vec<PdfTextItem>,
    tm: &mut Matrix,
    ctm: Matrix,
    font_size: f64,
    text: String,
) {
    if text.is_empty() {
        return;
    }
    let rendered = tm.multiply(ctm);
    let width = text.chars().count() as f64 * font_size * 0.5;
    items.push(PdfTextItem {
        text,
        transform: [
            rendered.a,
            rendered.b,
            rendered.c,
            rendered.d,
            rendered.e,
            rendered.f,
        ],
        width,
        height: font_size * rendered.d.abs().max(rendered.a.abs()).max(1.0),
    });
    *tm = Matrix::translate(width, 0.0).multiply(*tm);
}

struct FontDecoder<'a> {
    doc: &'a Document,
    fonts: BTreeMap<Vec<u8>, lopdf::Dictionary>,
    cmaps: BTreeMap<Vec<u8>, BTreeMap<u32, String>>,
}

impl<'a> FontDecoder<'a> {
    fn new(doc: &'a Document, fonts: BTreeMap<Vec<u8>, lopdf::Dictionary>) -> Self {
        Self {
            doc,
            fonts,
            cmaps: BTreeMap::new(),
        }
    }

    fn decode(&mut self, font_name: Option<&[u8]>, bytes: &[u8]) -> String {
        if let Ok(utf8) = std::str::from_utf8(bytes) {
            if utf8.chars().any(|ch| !ch.is_ascii()) {
                return utf8.to_string();
            }
        }
        if let Some(name) = font_name {
            if !self.cmaps.contains_key(name) {
                let map = self
                    .fonts
                    .get(name)
                    .and_then(|font| font.get_deref(b"ToUnicode", self.doc).ok())
                    .and_then(|object| object.as_stream().ok())
                    .and_then(|stream| stream.decompressed_content().ok())
                    .map(|content| parse_cmap(&content))
                    .unwrap_or_default();
                self.cmaps.insert(name.to_vec(), map);
            }
            if let Some(map) = self.cmaps.get(name) {
                if let Some(text) = decode_with_map(map, bytes) {
                    return text;
                }
            }
        }
        if bytes.len() >= 2 && bytes.len() % 2 == 0 && bytes.iter().any(|byte| *byte == 0) {
            let units = bytes
                .chunks(2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect::<Vec<_>>();
            if let Ok(text) = String::from_utf16(&units) {
                return text;
            }
        }
        String::from_utf8_lossy(bytes).into_owned()
    }
}

fn parse_cmap(cmap: &[u8]) -> BTreeMap<u32, String> {
    let text = String::from_utf8_lossy(cmap);
    let mut map = BTreeMap::new();
    let mut chars = text.split_whitespace().peekable();
    while let Some(token) = chars.next() {
        if token == "beginbfchar" {
            while let Some(src) = chars.next() {
                if src == "endbfchar" {
                    break;
                }
                let Some(dst) = chars.next() else {
                    break;
                };
                if let (Some(from), Some(to)) = (hex_u32(src), hex_utf16(dst)) {
                    map.insert(from, to);
                }
            }
        } else if token == "beginbfrange" {
            while let Some(start) = chars.next() {
                if start == "endbfrange" {
                    break;
                }
                let Some(end) = chars.next() else {
                    break;
                };
                let Some(dest) = chars.next() else {
                    break;
                };
                if dest.starts_with('[') {
                    continue;
                }
                let (Some(from), Some(to), Some(base)) =
                    (hex_u32(start), hex_u32(end), hex_u32(dest))
                else {
                    continue;
                };
                if to < from || to - from > 65_535 {
                    continue;
                }
                for code in from..=to {
                    if let Some(ch) = char::from_u32(base + (code - from)) {
                        map.insert(code, ch.to_string());
                    }
                }
            }
        }
    }
    map
}

fn decode_with_map(map: &BTreeMap<u32, String>, bytes: &[u8]) -> Option<String> {
    if map.is_empty() {
        return None;
    }
    let mut out = String::new();
    if bytes.len() % 2 == 0 {
        for pair in bytes.chunks(2) {
            let code = u32::from(u16::from_be_bytes([pair[0], pair[1]]));
            if let Some(value) = map.get(&code) {
                out.push_str(value);
            }
        }
    } else {
        for byte in bytes {
            if let Some(value) = map.get(&u32::from(*byte)) {
                out.push_str(value);
            }
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn hex_u32(token: &str) -> Option<u32> {
    let hex = token.trim().trim_start_matches('<').trim_end_matches('>');
    u32::from_str_radix(hex, 16).ok()
}

fn hex_utf16(token: &str) -> Option<String> {
    let hex = token.trim().trim_start_matches('<').trim_end_matches('>');
    if hex.len() % 4 != 0 {
        return None;
    }
    let mut units = Vec::new();
    for index in (0..hex.len()).step_by(4) {
        units.push(u16::from_str_radix(&hex[index..index + 4], 16).ok()?);
    }
    String::from_utf16(&units).ok()
}

fn page_fonts(doc: &Document, page_id: ObjectId) -> BTreeMap<Vec<u8>, lopdf::Dictionary> {
    let mut fonts = BTreeMap::new();
    if let Ok(found) = doc.get_page_fonts(page_id) {
        for (name, dict) in found {
            fonts.insert(name, dict.clone());
        }
    }
    fonts
}

fn render_page_png(doc: &Document, page_id: ObjectId) -> Result<Vec<u8>, ParseError> {
    let images = page_images(doc, page_id)?;
    let image = images
        .into_iter()
        .max_by_key(|image| image.width.saturating_mul(image.height))
        .ok_or_else(|| ParseError::Message("PDF 页面没有可识别的图像".into()))?;
    let (pixels, width, height, color) = decode_image(&image)?;
    let png = encode_png_fitted(&pixels, width, height, color)?;
    validate_ocr_image(&png).map_err(|error| ParseError::Message(error.message))?;
    Ok(png)
}

struct PageImage {
    width: u32,
    height: u32,
    filters: Vec<String>,
    color_space: Option<String>,
    bits: i64,
    content: Vec<u8>,
}

fn page_images(doc: &Document, page_id: ObjectId) -> Result<Vec<PageImage>, ParseError> {
    let mut images = Vec::new();
    let (resource_dict, resource_ids) = doc
        .get_page_resources(page_id)
        .map_err(|_| ParseError::Message("无法读取 PDF 页面资源".into()))?;
    let mut dicts = Vec::new();
    if let Some(resources) = resource_dict {
        dicts.push(resources);
    }
    for id in resource_ids {
        if let Ok(resources) = doc.get_dictionary(id) {
            dicts.push(resources);
        }
    }
    for resources in dicts {
        let Ok(xobject) = resources.get(b"XObject") else {
            continue;
        };
        let dict = match xobject {
            Object::Dictionary(dict) => dict.clone(),
            Object::Reference(id) => match doc.get_dictionary(*id) {
                Ok(dict) => dict.clone(),
                Err(_) => continue,
            },
            _ => continue,
        };
        for (_, value) in dict.iter() {
            let Ok(id) = value.as_reference() else {
                continue;
            };
            let Ok(stream) = doc.get_object(id).and_then(Object::as_stream) else {
                continue;
            };
            if stream.dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Image") {
                continue;
            }
            let width = stream.dict.get(b"Width").and_then(Object::as_i64).unwrap_or(0) as u32;
            let height = stream.dict.get(b"Height").and_then(Object::as_i64).unwrap_or(0) as u32;
            let bits = stream
                .dict
                .get(b"BitsPerComponent")
                .and_then(Object::as_i64)
                .unwrap_or(8);
            let color_space = stream.dict.get(b"ColorSpace").ok().and_then(|value| {
                value
                    .as_name()
                    .ok()
                    .map(|name| String::from_utf8_lossy(name).into_owned())
            });
            let mut filters = Vec::new();
            if let Ok(filter) = stream.dict.get(b"Filter") {
                match filter {
                    Object::Name(name) => {
                        filters.push(String::from_utf8_lossy(name).into_owned());
                    }
                    Object::Array(items) => {
                        for item in items {
                            if let Ok(name) = item.as_name() {
                                filters.push(String::from_utf8_lossy(name).into_owned());
                            }
                        }
                    }
                    _ => {}
                }
            }
            let content = if filters.iter().any(|filter| filter == "DCTDecode") {
                stream.content.clone()
            } else {
                stream
                    .decompressed_content()
                    .unwrap_or_else(|_| stream.content.clone())
            };
            images.push(PageImage {
                width,
                height,
                filters,
                color_space,
                bits,
                content,
            });
        }
    }
    Ok(images)
}

fn decode_image(image: &PageImage) -> Result<(Vec<u8>, u32, u32, png::ColorType), ParseError> {
    if image.filters.iter().any(|filter| filter == "DCTDecode") {
        let mut decoder = jpeg_decoder::Decoder::new(Cursor::new(&image.content));
        let pixels = decoder
            .decode()
            .map_err(|_| ParseError::Message("无法解码 PDF 页面图像".into()))?;
        let info = decoder
            .info()
            .ok_or_else(|| ParseError::Message("无法解码 PDF 页面图像".into()))?;
        let color = match info.pixel_format {
            jpeg_decoder::PixelFormat::RGB24 => png::ColorType::Rgb,
            jpeg_decoder::PixelFormat::L8 => png::ColorType::Grayscale,
            jpeg_decoder::PixelFormat::CMYK32 => {
                return Ok((
                    cmyk_to_rgb(&pixels),
                    u32::from(info.width),
                    u32::from(info.height),
                    png::ColorType::Rgb,
                ));
            }
            _ => return Err(ParseError::Message("无法解码 PDF 页面图像".into())),
        };
        return Ok((pixels, u32::from(info.width), u32::from(info.height), color));
    }
    if image.bits != 8 || image.width == 0 || image.height == 0 {
        return Err(ParseError::Message("无法解码 PDF 页面图像".into()));
    }
    let channels = match image.color_space.as_deref() {
        Some("DeviceGray") => 1,
        _ => 3,
    };
    let expected = image.width as usize * image.height as usize * channels;
    if image.content.len() < expected {
        return Err(ParseError::Message("无法解码 PDF 页面图像".into()));
    }
    let color = if channels == 1 {
        png::ColorType::Grayscale
    } else {
        png::ColorType::Rgb
    };
    Ok((
        image.content[..expected].to_vec(),
        image.width,
        image.height,
        color,
    ))
}

fn encode_png_fitted(
    pixels: &[u8],
    width: u32,
    height: u32,
    color: png::ColorType,
) -> Result<Vec<u8>, ParseError> {
    let (pixels, width, height) = fit_ocr_limits(pixels, width, height, color);
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(color);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|_| ParseError::Message("无法写出 OCR 页面图像".into()))?;
        writer
            .write_image_data(&pixels)
            .map_err(|_| ParseError::Message("无法写出 OCR 页面图像".into()))?;
    }
    Ok(out)
}

fn fit_ocr_limits(
    pixels: &[u8],
    width: u32,
    height: u32,
    color: png::ColorType,
) -> (Vec<u8>, u32, u32) {
    let channels = match color {
        png::ColorType::Grayscale => 1u32,
        _ => 3u32,
    };
    let mut scale: f64 = 1.0;
    let max_side = f64::from(width.max(height));
    if max_side > 0.0 {
        scale = scale.min(f64::from(OCR_MAX_SIDE) / max_side);
    }
    let pixels_count = u64::from(width) * u64::from(height);
    if pixels_count > 0 {
        scale = scale.min((OCR_MAX_PIXELS as f64 / pixels_count as f64).sqrt());
    }
    if width < 1200 && height < 1200 {
        scale = (scale * OCR_RENDER_SCALE).min(f64::from(OCR_MAX_SIDE) / max_side.max(1.0));
        let scaled_pixels =
            (f64::from(width) * scale) as u64 * (f64::from(height) * scale) as u64;
        if scaled_pixels > OCR_MAX_PIXELS {
            scale *= (OCR_MAX_PIXELS as f64 / scaled_pixels as f64).sqrt();
        }
    }
    if (scale - 1.0).abs() < 0.01 {
        return (pixels.to_vec(), width, height);
    }
    let new_w = ((f64::from(width) * scale).floor() as u32).max(1);
    let new_h = ((f64::from(height) * scale).floor() as u32).max(1);
    let mut out = vec![0u8; new_w as usize * new_h as usize * channels as usize];
    for y in 0..new_h {
        let src_y = (u64::from(y) * u64::from(height) / u64::from(new_h)) as u32;
        for x in 0..new_w {
            let src_x = (u64::from(x) * u64::from(width) / u64::from(new_w)) as u32;
            let src = ((src_y * width + src_x) * channels) as usize;
            let dst = ((y * new_w + x) * channels) as usize;
            out[dst..dst + channels as usize]
                .copy_from_slice(&pixels[src..src + channels as usize]);
        }
    }
    (out, new_w, new_h)
}

fn cmyk_to_rgb(input: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(input.len() / 4 * 3);
    for pixel in input.chunks(4) {
        if pixel.len() < 4 {
            break;
        }
        let c = f32::from(pixel[0]) / 255.0;
        let m = f32::from(pixel[1]) / 255.0;
        let y = f32::from(pixel[2]) / 255.0;
        let k = f32::from(pixel[3]) / 255.0;
        output.push(((1.0 - c) * (1.0 - k) * 255.0) as u8);
        output.push(((1.0 - m) * (1.0 - k) * 255.0) as u8);
        output.push(((1.0 - y) * (1.0 - k) * 255.0) as u8);
    }
    output
}

fn string_bytes(object: &Object) -> Option<&[u8]> {
    object.as_str().ok()
}

fn number(object: &Object) -> Option<f64> {
    object
        .as_float()
        .ok()
        .map(f64::from)
        .or_else(|| object.as_i64().ok().map(|value| value as f64))
}

fn matrix_from(operands: &[Object]) -> Option<Matrix> {
    Some(Matrix {
        a: number(operands.first()?)?,
        b: number(operands.get(1)?)?,
        c: number(operands.get(2)?)?,
        d: number(operands.get(3)?)?,
        e: number(operands.get(4)?)?,
        f: number(operands.get(5)?)?,
    })
}

#[derive(Clone, Copy)]
struct Matrix {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
}

impl Matrix {
    fn identity() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            e: 0.0,
            f: 0.0,
        }
    }

    fn translate(tx: f64, ty: f64) -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            e: tx,
            f: ty,
        }
    }

    fn multiply(self, other: Self) -> Self {
        Self {
            a: self.a * other.a + self.b * other.c,
            b: self.a * other.b + self.b * other.d,
            c: self.c * other.a + self.d * other.c,
            d: self.c * other.b + self.d * other.d,
            e: self.e * other.a + self.f * other.c + other.e,
            f: self.e * other.b + self.f * other.d + other.f,
        }
    }
}

pub fn compressed_text_pdf(page_text: &str) -> Vec<u8> {
    build_text_pdf(page_text, true)
}

pub fn build_text_pdf(page_text: &str, compressed: bool) -> Vec<u8> {
    let mut stream = String::from("BT /F1 12 Tf 50 750 Td\n");
    for (index, line) in page_text.split('\n').enumerate() {
        if index > 0 {
            stream.push_str("0 -16 Td\n");
        }
        stream.push_str(&format!("({}) Tj\n", pdf_escape(line)));
    }
    stream.push_str("ET\n");
    let raw = stream.into_bytes();
    let (payload, filter) = if compressed {
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        use std::io::Write;
        encoder.write_all(&raw).expect("compress");
        (encoder.finish().expect("compress"), "/Filter /FlateDecode ")
    } else {
        (raw, "")
    };
    let content = format!(
        "4 0 obj\n<< {filter}/Length {} >>\nstream\n",
        payload.len()
    );
    let mut objects = Vec::new();
    objects.push(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_vec());
    objects.push(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_vec());
    objects.push(
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n"
            .to_vec(),
    );
    let mut content_obj = content.into_bytes();
    content_obj.extend_from_slice(&payload);
    content_obj.extend_from_slice(b"\nendstream\nendobj\n");
    objects.push(content_obj);
    objects.push(
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n"
            .to_vec(),
    );
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![0usize];
    for object in objects {
        offsets.push(out.len());
        out.extend_from_slice(&object);
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n", offsets.len()).as_bytes());
    out.extend_from_slice(b"0000000000 65535 f \n");
    for offset in offsets.iter().skip(1) {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    out
}

fn pdf_escape(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        match ch {
            '(' | ')' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(ch),
        }
    }
    out
}
