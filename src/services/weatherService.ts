/**
 * OpenWeatherMap 天气服务
 * 用于获取指定地点和日期的天气预报数据
 */

// OpenWeatherMap API 配置
const OPENWEATHER_API_BASE = 'https://api.openweathermap.org/data/2.5';
const OPENWEATHER_GEO_API = 'https://api.openweathermap.org/geo/1.0';

// 天气数据接口
export interface WeatherData {
  location: string;
  date: string;
  temperature: number;      // 温度 (°C)
  humidity: number;         // 湿度 (%)
  windSpeed: number;        // 风速 (m/s)
  windDirection: number;    // 风向 (度)
  weatherCondition: string; // 天气状况描述
  weatherIcon: string;      // 天气图标代码
  precipitation: number;    // 降水量 (mm)
  visibility: number;       // 能见度 (km)
  uvIndex: number;          // 紫外线指数
  alerts: WeatherAlert[];   // 天气预警
}

export interface WeatherAlert {
  senderName: string;
  event: string;
  description: string;
  start: number;
  end: number;
}

// 天气分析结果
export interface WeatherAnalysisResult {
  weather: WeatherData;
  workImpact: {
    level: 'low' | 'medium' | 'high';
    description: string;
    recommendations: string[];
  };
}

/**
 * 通过城市名称获取地理坐标
 */
async function getCoordinatesByCity(city: string, apiKey: string, signal?: AbortSignal): Promise<{ lat: number; lon: number; name: string }> {
  const url = `${OPENWEATHER_GEO_API}/direct?q=${encodeURIComponent(city)}&limit=1&appid=${apiKey}`;

  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`地理编码请求失败: ${response.status}`);
  }

  const data = await response.json();
  if (!data || data.length === 0) {
    throw new Error(`未找到城市: ${city}`);
  }

  return {
    lat: data[0].lat,
    lon: data[0].lon,
    name: data[0].local_names?.zh || data[0].name,
  };
}

/**
 * 获取当前天气数据
 */
async function getCurrentWeather(lat: number, lon: number, apiKey: string, signal?: AbortSignal): Promise<any> {
  const url = `${OPENWEATHER_API_BASE}/weather?lat=${lat}&lon=${lon}&units=metric&lang=zh_cn&appid=${apiKey}`;

  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`天气数据请求失败: ${response.status}`);
  }

  return response.json();
}

/**
 * 获取天气预报数据（5天/3小时）
 */
async function getForecast(lat: number, lon: number, apiKey: string, signal?: AbortSignal): Promise<any> {
  const url = `${OPENWEATHER_API_BASE}/forecast?lat=${lat}&lon=${lon}&units=metric&lang=zh_cn&appid=${apiKey}`;

  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`天气预报请求失败: ${response.status}`);
  }

  return response.json();
}

/**
 * 获取天气预警数据（One Call API 3.0）
 * 注意：此 API 需要订阅
 */
async function getWeatherAlerts(lat: number, lon: number, apiKey: string, signal?: AbortSignal): Promise<WeatherAlert[]> {
  try {
    const url = `${OPENWEATHER_API_BASE}/onecall?lat=${lat}&lon=${lon}&exclude=minutely,hourly,daily&units=metric&lang=zh_cn&appid=${apiKey}`;

    const response = await fetch(url, { signal });
    if (!response.ok) {
      // 预警 API 可能需要付费订阅，失败时返回空数组
      return [];
    }

    const data = await response.json();
    return (data.alerts || []).map((alert: any) => ({
      senderName: alert.sender_name,
      event: alert.event,
      description: alert.description,
      start: alert.start,
      end: alert.end,
    }));
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  }
}

/**
 * 解析天气状况描述
 */
function getWeatherCondition(weather: any): string {
  if (weather.weather && weather.weather.length > 0) {
    return weather.weather[0].description || '未知';
  }
  return '未知';
}

/**
 * 获取天气图标代码
 */
function getWeatherIcon(weather: any): string {
  if (weather.weather && weather.weather.length > 0) {
    return weather.weather[0].icon || '01d';
  }
  return '01d';
}

/**
 * 评估天气对危险作业的影响
 */
function assessWeatherImpact(weather: WeatherData): WeatherAnalysisResult['workImpact'] {
  const recommendations: string[] = [];
  let level: 'low' | 'medium' | 'high' = 'low';
  const issues: string[] = [];

  // 温度评估
  if (weather.temperature > 35) {
    issues.push('高温天气');
    level = 'high';
    recommendations.push('准备防暑降温物资');
    recommendations.push('安排轮换作业，避免长时间暴露');
    recommendations.push('准备充足的饮用水');
  } else if (weather.temperature > 30) {
    issues.push('较高温度');
    if (level === 'low') level = 'medium';
    recommendations.push('注意防暑，适当休息');
  } else if (weather.temperature < -10) {
    issues.push('极寒天气');
    level = 'high';
    recommendations.push('准备防寒保暖物资');
    recommendations.push('注意设备防冻');
  } else if (weather.temperature < 0) {
    issues.push('低温天气');
    if (level === 'low') level = 'medium';
    recommendations.push('注意防滑防冻');
  }

  // 风速评估
  if (weather.windSpeed > 10) {
    issues.push('大风天气');
    level = 'high';
    recommendations.push('停止高处作业和吊装作业');
    recommendations.push('加固临时设施');
  } else if (weather.windSpeed > 6) {
    issues.push('较强风力');
    if (level === 'low') level = 'high';
    recommendations.push('高处作业需加强安全措施');
    recommendations.push('检查吊装设备稳定性');
  } else if (weather.windSpeed > 4) {
    issues.push('有风天气');
    if (level === 'low') level = 'medium';
  }

  // 降水评估
  if (weather.precipitation > 10) {
    issues.push('强降水');
    level = 'high';
    recommendations.push('停止室外作业');
    recommendations.push('检查排水系统');
    recommendations.push('注意防雷');
  } else if (weather.precipitation > 2) {
    issues.push('降雨');
    if (level === 'low') level = 'high';
    recommendations.push('注意防滑');
    recommendations.push('电气作业需特别小心');
  } else if (weather.precipitation > 0) {
    issues.push('小雨');
    if (level === 'low') level = 'medium';
  }

  // 能见度评估
  if (weather.visibility < 1) {
    issues.push('极低能见度');
    if (level === 'low') level = 'high';
    recommendations.push('停止需要高能见度的作业');
    recommendations.push('加强现场照明');
  } else if (weather.visibility < 5) {
    issues.push('低能见度');
    if (level === 'low') level = 'medium';
  }

  // 紫外线评估
  if (weather.uvIndex > 8) {
    recommendations.push('准备防晒用品');
    recommendations.push('避免长时间户外作业');
  }

  // 天气预警评估
  if (weather.alerts.length > 0) {
    level = 'high';
    weather.alerts.forEach(alert => {
      issues.push(`预警: ${alert.event}`);
    });
    recommendations.push('密切关注天气预警信息');
    recommendations.push('根据预警级别调整作业计划');
  }

  // 生成描述
  let description = '天气条件适宜作业';
  if (level === 'high') {
    description = `天气条件存在较大风险，需采取额外安全措施。${issues.join('、')}`;
  } else if (level === 'medium') {
    description = `天气条件存在一定风险，需注意安全。${issues.join('、')}`;
  } else if (issues.length > 0) {
    description = `天气条件基本适宜，${issues.join('、')}`;
  }

  return {
    level,
    description,
    recommendations,
  };
}

/**
 * 获取指定地点和日期的天气分析
 */
export async function getWeatherAnalysis(
  location: string,
  date: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<WeatherAnalysisResult> {
  if (!apiKey) {
    throw new Error('未配置 OpenWeatherMap API Key');
  }

  // 获取地理坐标
  const coords = await getCoordinatesByCity(location, apiKey, signal);

  // 获取当前天气
  const currentWeather = await getCurrentWeather(coords.lat, coords.lon, apiKey, signal);

  // 获取天气预警
  const alerts = await getWeatherAlerts(coords.lat, coords.lon, apiKey, signal);

  // 构建天气数据
  const weather: WeatherData = {
    location: coords.name || location,
    date: new Date(date).toISOString().split('T')[0],
    temperature: Math.round(currentWeather.main.temp * 10) / 10,
    humidity: currentWeather.main.humidity,
    windSpeed: currentWeather.wind.speed,
    windDirection: currentWeather.wind.deg,
    weatherCondition: getWeatherCondition(currentWeather),
    weatherIcon: getWeatherIcon(currentWeather),
    precipitation: currentWeather.rain?.['3h'] || 0,
    visibility: (currentWeather.visibility || 10000) / 1000,
    uvIndex: 0, // 需要 One Call API
    alerts,
  };

  // 评估天气影响
  const workImpact = assessWeatherImpact(weather);

  return {
    weather,
    workImpact,
  };
}

/**
 * 获取天气预报（用于未来几天的作业计划）
 */
export async function getWeatherForecast(
  location: string,
  apiKey: string,
  days: number = 5,
  signal?: AbortSignal,
): Promise<WeatherData[]> {
  if (!apiKey) {
    throw new Error('未配置 OpenWeatherMap API Key');
  }

  // 获取地理坐标
  const coords = await getCoordinatesByCity(location, apiKey, signal);

  // 获取天气预报
  const forecast = await getForecast(coords.lat, coords.lon, apiKey, signal);

  // 按天聚合预报数据
  const dailyForecasts: Map<string, any[]> = new Map();

  forecast.list.forEach((item: any) => {
    const date = item.dt_txt.split(' ')[0];
    if (!dailyForecasts.has(date)) {
      dailyForecasts.set(date, []);
    }
    dailyForecasts.get(date)!.push(item);
  });

  // 转换为 WeatherData 数组
  const result: WeatherData[] = [];
  let count = 0;

  for (const [date, items] of dailyForecasts) {
    if (count >= days) break;

    // 计算当天的平均值
    const avgTemp = items.reduce((sum: number, item: any) => sum + item.main.temp, 0) / items.length;
    const avgHumidity = items.reduce((sum: number, item: any) => sum + item.main.humidity, 0) / items.length;
    const avgWindSpeed = items.reduce((sum: number, item: any) => sum + item.wind.speed, 0) / items.length;
    const totalPrecipitation = items.reduce((sum: number, item: any) => sum + (item.rain?.['3h'] || 0), 0);

    // 使用中午的数据作为天气状况
    const noonItem = items.find((item: any) => item.dt_txt.includes('12:00')) || items[0];

    result.push({
      location: coords.name || location,
      date,
      temperature: Math.round(avgTemp * 10) / 10,
      humidity: Math.round(avgHumidity),
      windSpeed: Math.round(avgWindSpeed * 10) / 10,
      windDirection: noonItem.wind.deg,
      weatherCondition: getWeatherCondition(noonItem),
      weatherIcon: getWeatherIcon(noonItem),
      precipitation: Math.round(totalPrecipitation * 10) / 10,
      visibility: (noonItem.visibility || 10000) / 1000,
      uvIndex: 0,
      alerts: [],
    });

    count++;
  }

  return result;
}
