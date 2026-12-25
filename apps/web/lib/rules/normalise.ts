// Turns the words people use into the values in the dataset.
// An unknown word is returned as an error, never dropped: ignoring one allergy
// could put it in someone's food.

import { ALLERGENS, DIETS } from "../contracts/common.ts";

export const CITIES = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"] as const;

export type Diet = (typeof DIETS)[number];
export type Allergen = (typeof ALLERGENS)[number];
export type City = (typeof CITIES)[number];

// Same shape as an API error, so a route handler can return it as it is.
export type ValidationError = { code: "validation_error"; message: string };

export type Normalised<T> = { ok: true; value: T } | { ok: false; error: ValidationError };

// Keys are written the way clean() leaves a word.
const DIET_WORDS: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  jain: "jain",
  eggetarian: "eggetarian",
  nonveg: "nonveg",
  "non veg": "nonveg",
  "non vegetarian": "nonveg",
};

const ALLERGEN_WORDS: Record<string, Allergen[]> = {
  dairy: ["dairy"],
  milk: ["dairy"],
  lactose: ["dairy"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  soy: ["soy"],
  soya: ["soy"],
  peanut: ["peanut"],
  peanuts: ["peanut"],
  groundnut: ["peanut"],
  groundnuts: ["peanut"],
  "tree nut": ["tree_nut"],
  "tree nuts": ["tree_nut"],
  nut: ["peanut", "tree_nut"],
  nuts: ["peanut", "tree_nut"],
  egg: ["egg"],
  eggs: ["egg"],
  shellfish: ["shellfish"],
  prawn: ["shellfish"],
  prawns: ["shellfish"],
  shrimp: ["shellfish"],
  shrimps: ["shellfish"],
  crab: ["shellfish"],
  crabs: ["shellfish"],
};

const CITY_WORDS: Record<string, City> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  chennai: "Chennai",
  madras: "Chennai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  hyderabad: "Hyderabad",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  pune: "Pune",
  poona: "Pune",
};

// "  Non-Veg " and "non_veg" both become "non veg".
function clean(word: string): string {
  return word.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

// Object.hasOwn keeps words such as "constructor" from matching.
function lookUp<T>(words: Record<string, T>, word: string): T | undefined {
  const key = clean(word);
  return Object.hasOwn(words, key) ? words[key] : undefined;
}

function invalid(message: string): { ok: false; error: ValidationError } {
  return { ok: false, error: { code: "validation_error", message } };
}

export function normaliseDiet(word: string): Normalised<Diet> {
  const diet = lookUp(DIET_WORDS, word);
  if (!diet) return invalid(`Unknown diet: ${word}. Supported: ${DIETS.join(", ")}`);
  return { ok: true, value: diet };
}

export function normaliseCity(word: string): Normalised<City> {
  const city = lookUp(CITY_WORDS, word);
  if (!city) return invalid(`Unknown city: ${word}. Supported: ${CITIES.join(", ")}`);
  return { ok: true, value: city };
}

/** Fails as a whole if any word is unknown, naming each one. */
export function normaliseAllergens(words: string[]): Normalised<Allergen[]> {
  const unknown = words.filter((word) => !lookUp(ALLERGEN_WORDS, word));
  if (unknown.length > 0) {
    return invalid(
      `Unknown allergen: ${unknown.join(", ")}. The catalogue only records ${ALLERGENS.join(", ")}`,
    );
  }
  const allergens = words.flatMap((word) => lookUp(ALLERGEN_WORDS, word)!);
  return { ok: true, value: [...new Set(allergens)] };
}
