use std::io::{Read, Write};

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;

pub fn write_zip(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut body = Vec::new();
    let mut central = Vec::new();
    let mut count = 0u16;
    for (name, data) in entries {
        let name_bytes = name.as_bytes();
        let compressed = deflate(data);
        let method: u16 = 8;
        let crc = crc32(data);
        let local_offset = body.len() as u32;
        write_u32(&mut body, 0x0403_4b50);
        write_u16(&mut body, 20);
        write_u16(&mut body, 0x0800);
        write_u16(&mut body, method);
        write_u16(&mut body, 0);
        write_u16(&mut body, 0);
        write_u32(&mut body, crc);
        write_u32(&mut body, compressed.len() as u32);
        write_u32(&mut body, data.len() as u32);
        write_u16(&mut body, name_bytes.len() as u16);
        write_u16(&mut body, 0);
        body.extend_from_slice(name_bytes);
        body.extend_from_slice(&compressed);

        write_u32(&mut central, 0x0201_4b50);
        write_u16(&mut central, 20 | (3 << 8));
        write_u16(&mut central, 20);
        write_u16(&mut central, 0x0800);
        write_u16(&mut central, method);
        write_u16(&mut central, 0);
        write_u16(&mut central, 0);
        write_u32(&mut central, crc);
        write_u32(&mut central, compressed.len() as u32);
        write_u32(&mut central, data.len() as u32);
        write_u16(&mut central, name_bytes.len() as u16);
        write_u16(&mut central, 0);
        write_u16(&mut central, 0);
        write_u16(&mut central, 0);
        write_u16(&mut central, 0);
        write_u32(&mut central, 0o100644 << 16);
        write_u32(&mut central, local_offset);
        central.extend_from_slice(name_bytes);
        count += 1;
    }
    let central_offset = body.len() as u32;
    body.extend_from_slice(&central);
    write_u32(&mut body, 0x0605_4b50);
    write_u16(&mut body, 0);
    write_u16(&mut body, 0);
    write_u16(&mut body, count);
    write_u16(&mut body, count);
    write_u32(&mut body, central.len() as u32);
    write_u32(&mut body, central_offset);
    write_u16(&mut body, 0);
    body
}

pub fn read_zip(bytes: &[u8]) -> Result<Vec<(String, Vec<u8>)>, String> {
    if bytes.len() < 22 {
        return Err("ZIP 太小".into());
    }
    let mut eocd = None;
    let start = bytes.len().saturating_sub(65_557);
    let mut index = bytes.len() - 22;
    loop {
        if index < start {
            break;
        }
        if u32::from_le_bytes(bytes[index..index + 4].try_into().unwrap()) == 0x0605_4b50 {
            let comment = u16::from_le_bytes(bytes[index + 20..index + 22].try_into().unwrap()) as usize;
            if index + 22 + comment == bytes.len() {
                eocd = Some(index);
                break;
            }
        }
        if index == 0 {
            break;
        }
        index -= 1;
    }
    let eocd = eocd.ok_or("ZIP 中央目录缺失")?;
    let count = u16::from_le_bytes(bytes[eocd + 10..eocd + 12].try_into().unwrap()) as usize;
    let central_size = u32::from_le_bytes(bytes[eocd + 12..eocd + 16].try_into().unwrap()) as usize;
    let central_offset = u32::from_le_bytes(bytes[eocd + 16..eocd + 20].try_into().unwrap()) as usize;
    let central = bytes.get(central_offset..central_offset + central_size).ok_or("ZIP 中央目录损坏")?;
    let mut offset = 0;
    let mut out = Vec::new();
    for _ in 0..count {
        if offset + 46 > central.len() || u32::from_le_bytes(central[offset..offset + 4].try_into().unwrap()) != 0x0201_4b50 {
            return Err("ZIP 中央目录损坏".into());
        }
        let method = u16::from_le_bytes(central[offset + 10..offset + 12].try_into().unwrap());
        let compressed_size = u32::from_le_bytes(central[offset + 20..offset + 24].try_into().unwrap()) as usize;
        let uncompressed_size = u32::from_le_bytes(central[offset + 24..offset + 28].try_into().unwrap()) as usize;
        let name_len = u16::from_le_bytes(central[offset + 28..offset + 30].try_into().unwrap()) as usize;
        let extra_len = u16::from_le_bytes(central[offset + 30..offset + 32].try_into().unwrap()) as usize;
        let comment_len = u16::from_le_bytes(central[offset + 32..offset + 34].try_into().unwrap()) as usize;
        let local_offset = u32::from_le_bytes(central[offset + 42..offset + 46].try_into().unwrap()) as usize;
        let name = std::str::from_utf8(&central[offset + 46..offset + 46 + name_len]).map_err(|_| "ZIP 文件名不是 UTF-8".to_string())?.to_string();
        if name.split(['/', '\\']).any(|part| part == "..") {
            return Err("ZIP 路径越界".into());
        }
        let local = bytes.get(local_offset..).ok_or("ZIP 本地头损坏")?;
        if local.len() < 30 || u32::from_le_bytes(local[0..4].try_into().unwrap()) != 0x0403_4b50 {
            return Err("ZIP 本地头损坏".into());
        }
        let local_name_len = u16::from_le_bytes(local[26..28].try_into().unwrap()) as usize;
        let local_extra_len = u16::from_le_bytes(local[28..30].try_into().unwrap()) as usize;
        let data_start = 30 + local_name_len + local_extra_len;
        let compressed = local.get(data_start..data_start + compressed_size).ok_or("ZIP 数据损坏")?;
        let data = if name.ends_with('/') {
            Vec::new()
        } else if method == 0 {
            compressed.to_vec()
        } else if method == 8 {
            inflate(compressed, uncompressed_size)?
        } else {
            return Err("ZIP 压缩方式不受支持".into());
        };
        if !name.ends_with('/') && data.len() != uncompressed_size {
            return Err("ZIP 解压规模不一致".into());
        }
        out.push((name, data));
        offset += 46 + name_len + extra_len + comment_len;
    }
    Ok(out)
}

fn deflate(data: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::new(6));
    encoder.write_all(data).expect("deflate");
    encoder.finish().expect("deflate finish")
}

fn inflate(data: &[u8], expected: usize) -> Result<Vec<u8>, String> {
    let mut decoder = DeflateDecoder::new(data);
    let mut out = Vec::with_capacity(expected);
    decoder.read_to_end(&mut out).map_err(|error| error.to_string())?;
    Ok(out)
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn write_u16(buf: &mut Vec<u8>, value: u16) {
    buf.extend_from_slice(&value.to_le_bytes());
}

fn write_u32(buf: &mut Vec<u8>, value: u32) {
    buf.extend_from_slice(&value.to_le_bytes());
}
