// Current weather from Open-Meteo (free for non-commercial use): https://open-meteo.com

import { cached, getJson } from './http.js';

// Weather codes are a shared standard (WMO). These are the groups worth telling apart.
// The icon names match the files in public/weather.
function describe(code) {
  if (code === 0) return { summary: 'Clear', icon: 'clear' };
  if (code <= 2) return { summary: 'Partly cloudy', icon: 'partly' };
  if (code === 3) return { summary: 'Cloudy', icon: 'cloudy' };
  if (code <= 48) return { summary: 'Fog', icon: 'fog' };
  if ([56, 57, 66, 67].includes(code)) return { summary: 'Freezing rain', icon: 'ice' };
  if (code <= 57) return { summary: 'Drizzle', icon: 'rain' };
  if (code <= 65) return { summary: 'Rain', icon: 'rain' };
  if (code <= 77) return { summary: 'Snow', icon: 'snow' };
  if (code <= 82) return { summary: 'Showers', icon: 'rain' };
  if (code <= 86) return { summary: 'Snow showers', icon: 'snow' };
  return { summary: 'Thunderstorm', icon: 'storm' };
}

const WET_TIPS = { storm: 'Thunderstorms', ice: 'Watch for ice', snow: 'Boots: snow', rain: 'Umbrella: rain' };

// Boston times from Open-Meteo look like "2026-12-27T18:00".
function clock(time, withMinutes) {
  const [hour, minute] = time.slice(11).split(':');
  return `${Number(hour) % 12 || 12}${withMinutes ? `:${minute}` : ''} ${Number(hour) < 12 ? 'AM' : 'PM'}`;
}
const minutesOf = (time) => Number(time.slice(11, 13)) * 60 + Number(time.slice(14, 16));

// One short tip for someone about to walk, or null when there is nothing worth saying.
// The most serious things come first.
export function walkingTip({ current, hourly, daily }) {
  const now = WET_TIPS[describe(current.weather_code).icon];
  if (now) return `${now} now`;

  const wet = hourly.time.findIndex((_, i) => hourly.precipitation_probability[i] >= 50);
  if (wet !== -1) {
    // If that hour's code doesn't say what will fall, the temperature decides.
    const kind = WET_TIPS[describe(hourly.weather_code[wet]).icon] ?? WET_TIPS[hourly.temperature_2m[wet] <= 33 ? 'snow' : 'rain'];
    return wet === 0 ? `${kind} soon` : `${kind} around ${clock(hourly.time[wet])}`;
  }
  if (current.apparent_temperature <= 15) return 'Bundle up: very cold';
  if (current.apparent_temperature >= 95) return 'Bring water: very hot';
  if (current.wind_gusts_10m >= 30) return `Windy: gusts to ${Math.round(current.wind_gusts_10m)} mph`;

  const untilDark = minutesOf(daily.sunset[0]) - minutesOf(current.time);
  if (untilDark > 0 && untilDark <= 90) return `Sunset at ${clock(daily.sunset[0], true)}`;
  return null;
}

export function getWeather({ lat, lon }) {
  // Two decimals is within about a kilometer: plenty for weather, and not your exact address.
  const [roughLat, roughLon] = [lat.toFixed(2), lon.toFixed(2)];
  return cached(`weather:${roughLat},${roughLon}`, 600, async () => {
    const params = new URLSearchParams({
      latitude: roughLat,
      longitude: roughLon,
      current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,is_day',
      hourly: 'precipitation_probability,weather_code,temperature_2m',
      daily: 'temperature_2m_max,temperature_2m_min,sunset',
      forecast_days: 1,
      forecast_hours: 6,
      temperature_unit: 'fahrenheit',
      wind_speed_unit: 'mph',
      timezone: 'America/New_York',
    });
    const { current, hourly, daily } = await getJson(`https://api.open-meteo.com/v1/forecast?${params}`);
    const { summary, icon } = describe(current.weather_code);
    const hasNightIcon = icon === 'clear' || icon === 'partly';
    return {
      temperature: Math.round(current.temperature_2m),
      feelsLike: Math.round(current.apparent_temperature),
      summary,
      icon: hasNightIcon && !current.is_day ? `${icon}-night` : icon,
      tip: walkingTip({ current, hourly, daily }),
      wind: Math.round(current.wind_speed_10m),
      high: Math.round(daily.temperature_2m_max[0]),
      low: Math.round(daily.temperature_2m_min[0]),
      rainChance: Math.max(...hourly.precipitation_probability.map((value) => value ?? 0)),
    };
  });
}
