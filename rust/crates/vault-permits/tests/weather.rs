use vault_permits::{
    assess_weather_impact, get_weather_analysis, get_weather_forecast, HttpResponse, ImpactLevel,
    WeatherAlert, WeatherData, WeatherHttp,
};

struct PanicHttp;

impl WeatherHttp for PanicHttp {
    fn get(&self, url: &str) -> Result<HttpResponse, vault_permits::PermitError> {
        panic!("缺密钥时不应请求天气接口: {url}");
    }
}

struct FakeHttp;

impl WeatherHttp for FakeHttp {
    fn get(&self, url: &str) -> Result<HttpResponse, vault_permits::PermitError> {
        let body = if url.contains("/geo/") {
            r#"[{"lat":31.2,"lon":121.5,"name":"Shanghai","local_names":{"zh":"上海"}}]"#
        } else if url.contains("/data/2.5/weather?") {
            r#"{"main":{"temp":36.14,"humidity":40},"wind":{"speed":1.2,"deg":10},"weather":[{"description":"晴","icon":"01d"}],"visibility":0}"#
        } else if url.contains("onecall") {
            return Ok(HttpResponse {
                status: 401,
                status_text: "Unauthorized".into(),
                body: "{}".into(),
            });
        } else if url.contains("/forecast?") {
            r#"{"list":[{"dt_txt":"2030-06-14 09:00:00","main":{"temp":20,"humidity":50},"wind":{"speed":2,"deg":90},"weather":[{"description":"多云","icon":"02d"}]},{"dt_txt":"2030-06-14 12:00:00","main":{"temp":30,"humidity":40},"wind":{"speed":4,"deg":180},"weather":[{"description":"晴","icon":"01d"}],"rain":{"3h":1}}]}"#
        } else {
            "{}"
        };
        Ok(HttpResponse {
            status: 200,
            status_text: "OK".into(),
            body: body.into(),
        })
    }
}

fn calm() -> WeatherData {
    WeatherData {
        location: "厂区".into(),
        date: "2030-06-14".into(),
        temperature: 20.0,
        humidity: 40.0,
        wind_speed: 1.0,
        wind_direction: 0.0,
        weather_condition: "晴".into(),
        weather_icon: "01d".into(),
        precipitation: 0.0,
        visibility: 10.0,
        uv_index: 0.0,
        alerts: Vec::new(),
    }
}

#[test]
fn missing_weather_key_fails_before_any_request() {
    let error = get_weather_analysis("上海", 0, "", &PanicHttp).unwrap_err();
    assert_eq!(error.to_string(), "未配置 OpenWeatherMap API Key");
    let forecast = get_weather_forecast("上海", "", 5, &PanicHttp).unwrap_err();
    assert_eq!(forecast.to_string(), "未配置 OpenWeatherMap API Key");
}

#[test]
fn impact_levels_follow_the_existing_thresholds() {
    let mild = assess_weather_impact(&calm());
    assert_eq!(mild.level, ImpactLevel::Low);
    assert_eq!(mild.description, "天气条件适宜作业");

    let mut warm = calm();
    warm.temperature = 31.0;
    let warm = assess_weather_impact(&warm);
    assert_eq!(warm.level, ImpactLevel::Medium);
    assert!(warm.description.contains("较高温度"));

    let mut wind = calm();
    wind.wind_speed = 7.0;
    let wind = assess_weather_impact(&wind);
    assert_eq!(wind.level, ImpactLevel::High);
    assert!(wind
        .recommendations
        .iter()
        .any(|item| item.contains("高处作业")));

    let mut rain = calm();
    rain.precipitation = 3.0;
    assert_eq!(assess_weather_impact(&rain).level, ImpactLevel::High);

    let mut hot = calm();
    hot.temperature = 36.0;
    hot.wind_speed = 7.0;
    let hot = assess_weather_impact(&hot);
    assert_eq!(hot.level, ImpactLevel::High);
    assert!(hot.description.contains("高温天气"));
    assert!(hot.description.contains("较强风力"));

    let mut alert = calm();
    alert.alerts.push(WeatherAlert {
        sender_name: "台".into(),
        event: "大风".into(),
        description: "注意".into(),
        start: 1,
        end: 2,
    });
    let alert = assess_weather_impact(&alert);
    assert_eq!(alert.level, ImpactLevel::High);
    assert!(alert.description.contains("预警: 大风"));
}

#[test]
fn analysis_uses_the_key_and_keeps_impact_when_alerts_are_unavailable() {
    let result =
        get_weather_analysis("Shanghai", 1_592_092_800_000, "test-key", &FakeHttp).unwrap();
    assert_eq!(result.weather.location, "上海");
    assert!((result.weather.temperature - 36.1).abs() < 0.001);
    assert!((result.weather.visibility - 10.0).abs() < 0.001);
    assert!(result.weather.alerts.is_empty());
    assert_eq!(result.work_impact.level, ImpactLevel::High);
    assert!(result.work_impact.description.contains("高温天气"));
    let forecast = get_weather_forecast("Shanghai", "test-key", 1, &FakeHttp).unwrap();
    assert_eq!(forecast.len(), 1);
    assert_eq!(forecast[0].date, "2030-06-14");
    assert_eq!(forecast[0].weather_condition, "晴");
}
