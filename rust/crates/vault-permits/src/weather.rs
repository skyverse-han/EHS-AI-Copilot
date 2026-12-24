use serde_json::Value;

use crate::error::PermitError;
use crate::timeutil::{iso_utc, js_round, js_round1};

const OPENWEATHER_API_BASE: &str = "https://api.openweathermap.org/data/2.5";
const OPENWEATHER_GEO_API: &str = "https://api.openweathermap.org/geo/1.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImpactLevel {
    Low,
    Medium,
    High,
}

impl ImpactLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct WeatherAlert {
    pub sender_name: String,
    pub event: String,
    pub description: String,
    pub start: i64,
    pub end: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WeatherData {
    pub location: String,
    pub date: String,
    pub temperature: f64,
    pub humidity: f64,
    pub wind_speed: f64,
    pub wind_direction: f64,
    pub weather_condition: String,
    pub weather_icon: String,
    pub precipitation: f64,
    pub visibility: f64,
    pub uv_index: f64,
    pub alerts: Vec<WeatherAlert>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkImpact {
    pub level: ImpactLevel,
    pub description: String,
    pub recommendations: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WeatherAnalysisResult {
    pub weather: WeatherData,
    pub work_impact: WorkImpact,
}

#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub body: String,
}

pub trait WeatherHttp {
    fn get(&self, url: &str) -> Result<HttpResponse, PermitError>;
}

/// 按现有阈值给出对危险作业的影响等级。等级只会维持或升高，比较顺序与原实现一致。
pub fn assess_weather_impact(weather: &WeatherData) -> WorkImpact {
    let mut recommendations = Vec::new();
    let mut level = ImpactLevel::Low;
    let mut issues = Vec::new();

    if weather.temperature > 35.0 {
        issues.push("高温天气".to_string());
        level = ImpactLevel::High;
        recommendations.push("准备防暑降温物资".to_string());
        recommendations.push("安排轮换作业，避免长时间暴露".to_string());
        recommendations.push("准备充足的饮用水".to_string());
    } else if weather.temperature > 30.0 {
        issues.push("较高温度".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::Medium;
        }
        recommendations.push("注意防暑，适当休息".to_string());
    } else if weather.temperature < -10.0 {
        issues.push("极寒天气".to_string());
        level = ImpactLevel::High;
        recommendations.push("准备防寒保暖物资".to_string());
        recommendations.push("注意设备防冻".to_string());
    } else if weather.temperature < 0.0 {
        issues.push("低温天气".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::Medium;
        }
        recommendations.push("注意防滑防冻".to_string());
    }

    if weather.wind_speed > 10.0 {
        issues.push("大风天气".to_string());
        level = ImpactLevel::High;
        recommendations.push("停止高处作业和吊装作业".to_string());
        recommendations.push("加固临时设施".to_string());
    } else if weather.wind_speed > 6.0 {
        issues.push("较强风力".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::High;
        }
        recommendations.push("高处作业需加强安全措施".to_string());
        recommendations.push("检查吊装设备稳定性".to_string());
    } else if weather.wind_speed > 4.0 {
        issues.push("有风天气".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::Medium;
        }
    }

    if weather.precipitation > 10.0 {
        issues.push("强降水".to_string());
        level = ImpactLevel::High;
        recommendations.push("停止室外作业".to_string());
        recommendations.push("检查排水系统".to_string());
        recommendations.push("注意防雷".to_string());
    } else if weather.precipitation > 2.0 {
        issues.push("降雨".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::High;
        }
        recommendations.push("注意防滑".to_string());
        recommendations.push("电气作业需特别小心".to_string());
    } else if weather.precipitation > 0.0 {
        issues.push("小雨".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::Medium;
        }
    }

    if weather.visibility < 1.0 {
        issues.push("极低能见度".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::High;
        }
        recommendations.push("停止需要高能见度的作业".to_string());
        recommendations.push("加强现场照明".to_string());
    } else if weather.visibility < 5.0 {
        issues.push("低能见度".to_string());
        if level == ImpactLevel::Low {
            level = ImpactLevel::Medium;
        }
    }

    if weather.uv_index > 8.0 {
        recommendations.push("准备防晒用品".to_string());
        recommendations.push("避免长时间户外作业".to_string());
    }

    if !weather.alerts.is_empty() {
        level = ImpactLevel::High;
        for alert in &weather.alerts {
            issues.push(format!("预警: {}", alert.event));
        }
        recommendations.push("密切关注天气预警信息".to_string());
        recommendations.push("根据预警级别调整作业计划".to_string());
    }

    let description = if level == ImpactLevel::High {
        format!(
            "天气条件存在较大风险，需采取额外安全措施。{}",
            issues.join("、")
        )
    } else if level == ImpactLevel::Medium {
        format!("天气条件存在一定风险，需注意安全。{}", issues.join("、"))
    } else if !issues.is_empty() {
        format!("天气条件基本适宜，{}", issues.join("、"))
    } else {
        "天气条件适宜作业".to_string()
    };

    WorkImpact {
        level,
        description,
        recommendations,
    }
}

pub fn get_weather_analysis(
    location: &str,
    date: i64,
    api_key: &str,
    http: &dyn WeatherHttp,
) -> Result<WeatherAnalysisResult, PermitError> {
    if api_key.is_empty() {
        return Err(PermitError::new("未配置 OpenWeatherMap API Key"));
    }
    let coords = coordinates(location, api_key, http)?;
    let current = current_weather(coords.lat, coords.lon, api_key, http)?;
    let alerts = weather_alerts(coords.lat, coords.lon, api_key, http);
    let weather = WeatherData {
        location: if coords.name.is_empty() {
            location.to_string()
        } else {
            coords.name
        },
        date: iso_utc(date).split('T').next().unwrap_or("").to_string(),
        temperature: js_round1(number(&current, &["main", "temp"])),
        humidity: number(&current, &["main", "humidity"]),
        wind_speed: number(&current, &["wind", "speed"]),
        wind_direction: number(&current, &["wind", "deg"]),
        weather_condition: weather_condition(&current),
        weather_icon: weather_icon(&current),
        precipitation: current
            .pointer("/rain/3h")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        visibility: visibility_km(&current),
        uv_index: 0.0,
        alerts,
    };
    let work_impact = assess_weather_impact(&weather);
    Ok(WeatherAnalysisResult {
        weather,
        work_impact,
    })
}

pub fn get_weather_forecast(
    location: &str,
    api_key: &str,
    days: usize,
    http: &dyn WeatherHttp,
) -> Result<Vec<WeatherData>, PermitError> {
    if api_key.is_empty() {
        return Err(PermitError::new("未配置 OpenWeatherMap API Key"));
    }
    let coords = coordinates(location, api_key, http)?;
    let url = format!(
        "{OPENWEATHER_API_BASE}/forecast?lat={}&lon={}&units=metric&lang=zh_cn&appid={}",
        coords.lat,
        coords.lon,
        encode_query(api_key)
    );
    let forecast = json_ok(&url, "天气预报请求失败", http)?;
    let mut grouped: Vec<(String, Vec<Value>)> = Vec::new();
    for item in forecast
        .get("list")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(date) = item
            .get("dt_txt")
            .and_then(Value::as_str)
            .and_then(|text| text.split(' ').next())
        else {
            continue;
        };
        if let Some(bucket) = grouped.iter_mut().find(|(saved, _)| saved == date) {
            bucket.1.push(item.clone());
        } else {
            grouped.push((date.to_string(), vec![item.clone()]));
        }
    }
    let mut result = Vec::new();
    for (date, items) in grouped {
        if result.len() >= days {
            break;
        }
        let count = items.len() as f64;
        let avg_temp = items
            .iter()
            .map(|item| number(item, &["main", "temp"]))
            .sum::<f64>()
            / count;
        let avg_humidity = items
            .iter()
            .map(|item| number(item, &["main", "humidity"]))
            .sum::<f64>()
            / count;
        let avg_wind = items
            .iter()
            .map(|item| number(item, &["wind", "speed"]))
            .sum::<f64>()
            / count;
        let precipitation = items
            .iter()
            .map(|item| {
                item.pointer("/rain/3h")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
            })
            .sum::<f64>();
        let noon = items
            .iter()
            .find(|item| {
                item.get("dt_txt")
                    .and_then(Value::as_str)
                    .map(|text| text.contains("12:00"))
                    .unwrap_or(false)
            })
            .unwrap_or(&items[0]);
        result.push(WeatherData {
            location: if coords.name.is_empty() {
                location.to_string()
            } else {
                coords.name.clone()
            },
            date,
            temperature: js_round1(avg_temp),
            humidity: js_round(avg_humidity),
            wind_speed: js_round1(avg_wind),
            wind_direction: number(noon, &["wind", "deg"]),
            weather_condition: weather_condition(noon),
            weather_icon: weather_icon(noon),
            precipitation: js_round1(precipitation),
            visibility: visibility_km(noon),
            uv_index: 0.0,
            alerts: Vec::new(),
        });
    }
    Ok(result)
}

struct Coordinates {
    lat: f64,
    lon: f64,
    name: String,
}

fn coordinates(
    location: &str,
    api_key: &str,
    http: &dyn WeatherHttp,
) -> Result<Coordinates, PermitError> {
    let url = format!(
        "{OPENWEATHER_GEO_API}/direct?q={}&limit=1&appid={}",
        encode_query(location),
        encode_query(api_key)
    );
    let data = json_ok(&url, "地理编码请求失败", http)?;
    let Some(first) = data.as_array().and_then(|items| items.first()) else {
        return Err(PermitError::new(format!("未找到城市: {location}")));
    };
    let name = first
        .pointer("/local_names/zh")
        .and_then(Value::as_str)
        .or_else(|| first.get("name").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    Ok(Coordinates {
        lat: first.get("lat").and_then(Value::as_f64).unwrap_or(0.0),
        lon: first.get("lon").and_then(Value::as_f64).unwrap_or(0.0),
        name,
    })
}

fn current_weather(
    lat: f64,
    lon: f64,
    api_key: &str,
    http: &dyn WeatherHttp,
) -> Result<Value, PermitError> {
    let url = format!(
        "{OPENWEATHER_API_BASE}/weather?lat={lat}&lon={lon}&units=metric&lang=zh_cn&appid={}",
        encode_query(api_key)
    );
    json_ok(&url, "天气数据请求失败", http)
}

fn weather_alerts(lat: f64, lon: f64, api_key: &str, http: &dyn WeatherHttp) -> Vec<WeatherAlert> {
    let url = format!(
        "{OPENWEATHER_API_BASE}/onecall?lat={lat}&lon={lon}&exclude=minutely,hourly,daily&units=metric&lang=zh_cn&appid={}",
        encode_query(api_key)
    );
    let Ok(data) = json_ok(&url, "天气预警请求失败", http) else {
        return Vec::new();
    };
    data.get("alerts")
        .and_then(Value::as_array)
        .map(|alerts| {
            alerts
                .iter()
                .map(|alert| WeatherAlert {
                    sender_name: alert
                        .get("sender_name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    event: alert
                        .get("event")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    description: alert
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    start: alert.get("start").and_then(Value::as_i64).unwrap_or(0),
                    end: alert.get("end").and_then(Value::as_i64).unwrap_or(0),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn json_ok(url: &str, failure: &str, http: &dyn WeatherHttp) -> Result<Value, PermitError> {
    let response = http.get(url)?;
    if !(200..300).contains(&response.status) {
        return Err(PermitError::new(format!("{failure}: {}", response.status)));
    }
    serde_json::from_str(&response.body).map_err(|error| PermitError::new(error.to_string()))
}

fn number(value: &Value, path: &[&str]) -> f64 {
    let mut current = value;
    for key in path {
        match current.get(*key) {
            Some(next) => current = next,
            None => return 0.0,
        }
    }
    current.as_f64().unwrap_or(0.0)
}

fn weather_condition(value: &Value) -> String {
    value
        .pointer("/weather/0/description")
        .and_then(Value::as_str)
        .unwrap_or("未知")
        .to_string()
}

fn weather_icon(value: &Value) -> String {
    value
        .pointer("/weather/0/icon")
        .and_then(Value::as_str)
        .filter(|icon| !icon.is_empty())
        .unwrap_or("01d")
        .to_string()
}

fn visibility_km(value: &Value) -> f64 {
    let visibility = value
        .get("visibility")
        .and_then(Value::as_f64)
        .filter(|item| *item != 0.0)
        .unwrap_or(10_000.0);
    visibility / 1000.0
}

fn encode_query(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            )
        {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}
