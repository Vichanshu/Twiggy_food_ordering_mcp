// The weather in a city, from Open-Meteo (free for non-commercial use, CC BY 4.0).
// Only the middle of the city is sent: never a user's address or identity.
import { type Weather, weatherKind } from "@/lib/rules/moment";

const URL = "https://api.open-meteo.com/v1/forecast";
const TIMEOUT_MS = 2000;
const KEEP_MS = 30 * 60_000;
// A failure is remembered too, so an outage does not slow every request.
const KEEP_FAILURE_MS = 5 * 60_000;

// One answer per city, shared by everyone there. Per server instance.
const cache = new Map<string, { until: number; weather: Promise<Weather | null> }>();

export const clearWeatherCache = () => cache.clear();

async function fetchWeather(lat: number, lng: number): Promise<Weather | null> {
  const query = new URLSearchParams({
    latitude: lat.toFixed(2),
    longitude: lng.toFixed(2),
    current: "temperature_2m,weather_code",
  });
  try {
    const response = await fetch(`${URL}?${query}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const { current } = await response.json();
    const { weather_code, temperature_2m } = current ?? {};
    if (typeof weather_code !== "number" || typeof temperature_2m !== "number") return null;
    return weatherKind(weather_code, temperature_2m);
  } catch {
    return null;
  }
}

/** Null when the weather cannot be had. Never throws. */
export function cityWeather(city: string, centre: { lat: number; lng: number }) {
  const held = cache.get(city);
  if (held && held.until > Date.now()) return held.weather;

  const entry = { until: Date.now() + KEEP_MS, weather: fetchWeather(centre.lat, centre.lng) };
  cache.set(city, entry);
  void entry.weather.then((weather) => {
    if (weather === null) entry.until = Date.now() + KEEP_FAILURE_MS;
  });
  return entry.weather;
}
