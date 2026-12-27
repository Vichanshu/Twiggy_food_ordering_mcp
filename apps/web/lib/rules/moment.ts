// What time of day and what weather it is, and which dishes suit them. The words
// below only choose what to look for: what is offered comes from the real menus.

export type Meal = "breakfast" | "lunch" | "evening" | "dinner" | "late_night";
export type Weather = "rainy" | "hot" | "cold" | "mild";

const HOT_CELSIUS = 32;
const COLD_CELSIUS = 18;

// The meal that starts at each hour, India time.
const MEAL_STARTS: [number, Meal][] = [
  [23, "late_night"],
  [19, "dinner"],
  [16, "evening"],
  [11, "lunch"],
  [6, "breakfast"],
];

export function mealAt(now: Date): Meal {
  // India is five and a half hours ahead all year.
  const hour = Math.floor(((now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440) / 60);
  return MEAL_STARTS.find(([start]) => hour >= start)?.[1] ?? "late_night";
}

/** `code` is a WMO weather code, as Open-Meteo reports it. */
export function weatherKind(code: number, celsius: number): Weather {
  // Drizzle and rain are 51 to 67, showers 80 to 82, thunderstorms 95 to 99.
  const rain = (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;
  if (rain) return "rainy";
  if (celsius >= HOT_CELSIUS) return "hot";
  if (celsius <= COLD_CELSIUS) return "cold";
  return "mild";
}

const FOR_MEAL: Record<Meal, string[]> = {
  breakfast: ["Idli", "Masala Dosa", "Upma", "Aloo Paratha", "Medu Vada", "Sprouts"],
  lunch: ["Thali", "Biryani", "Dal Makhani", "Lemon Rice", "Jeera Rice", "Chole", "Fried Rice"],
  evening: ["Vada Pav", "Pav Bhaji", "Chaat", "Bhel Puri", "Pani Puri", "Dabeli", "Manchurian", "Roll"],
  dinner: ["Biryani", "Paneer", "Dal Makhani", "Noodles", "Khichdi", "Thali", "Jeera Rice", "Chole"],
  late_night: ["Fried Rice", "Noodles", "Roll", "Biryani", "Brownie", "Jeera Rice", "Pav Bhaji"],
};

const FOR_WEATHER: Record<Weather, string[]> = {
  rainy: ["Medu Vada", "Vada Pav", "Pav Bhaji"],
  hot: ["Fruit Custard", "Salad", "Rasmalai"],
  cold: ["Khichdi", "Gulab Jamun"],
  mild: [],
};

/** Dish words to look for, the weather's first. */
export function dishWords(meal: Meal, weather: Weather | null): string[] {
  return [...new Set([...(weather ? FOR_WEATHER[weather] : []), ...FOR_MEAL[meal]])];
}
