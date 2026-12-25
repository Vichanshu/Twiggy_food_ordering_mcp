// Delivery time: preparation plus travel at a fixed speed over a straight line.

const SPEED_KMH = 20;
const EARTH_RADIUS_KM = 6371;

type Point = { lat: number; lng: number };

/**
 * Where to deliver: the saved coordinates, or else the middle of the city's
 * restaurants. Evaluator users have none saved.
 */
export function deliveryPoint(
  profile: { city: string; lat?: number | null; lng?: number | null },
  restaurants: ({ city: string } & Point)[],
): Point & { source: "saved" | "city_centre" } {
  const { lat, lng } = profile;
  if (typeof lat === "number" && typeof lng === "number") return { lat, lng, source: "saved" };

  const inCity = restaurants.filter((restaurant) => restaurant.city === profile.city);
  if (inCity.length === 0) throw new Error(`No restaurants in ${profile.city}`);
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    lat: mean(inCity.map((restaurant) => restaurant.lat)),
    lng: mean(inCity.map((restaurant) => restaurant.lng)),
    source: "city_centre",
  };
}

/** Straight-line (haversine) distance. */
export function distanceKm(from: Point, to: Point): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latHalf = radians(to.lat - from.lat) / 2;
  const lngHalf = radians(to.lng - from.lng) / 2;
  const a =
    Math.sin(latHalf) ** 2 +
    Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(lngHalf) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

/** Not rounded: the ETA rounds once. */
export function travelMinutes(from: Point, to: Point): number {
  return (distanceKm(from, to) / SPEED_KMH) * 60;
}

/**
 * ETA of one dish or a whole cart: dishes are cooked together, so the slowest
 * one counts and quantity adds nothing. Null for an empty cart.
 */
export function etaMinutes(prepMinutes: number[], travel: number): number | null {
  if (prepMinutes.length === 0) return null;
  return Math.ceil(Math.max(...prepMinutes) + travel);
}
