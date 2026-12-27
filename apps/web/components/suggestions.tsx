"use client";

import { useState } from "react";
import type { z } from "zod";
import type { suggestionsResponse } from "@/lib/contracts/suggestions";
import { api } from "@/lib/client";

type Data = z.infer<typeof suggestionsResponse>;

// Shown when there is nothing to suggest for right now.
const EXAMPLES = [
  "A vegetarian dinner under ₹350",
  "Something spicy that arrives in 30 minutes",
  "A dessert under ₹150",
  "What is in my cart?",
];

const MEALS: Record<Data["meal"], string> = {
  breakfast: "breakfast",
  lunch: "lunch",
  evening: "an evening snack",
  dinner: "dinner",
  late_night: "a late-night bite",
};

// The weather says it first; on an ordinary day, or without it, the time does.
function greeting({ weather, meal, city }: Data) {
  if (weather === "rainy") return `Looks like it's raining in ${city}`;
  if (weather === "hot") return `Looks like it's hot in ${city}`;
  if (weather === "cold") return `Looks like it's chilly in ${city}`;
  return `Looks like it's time for ${MEALS[meal]} in ${city}`;
}

/** A button on a new chat. Each suggestion it shows sends an ordinary message to Genie. */
export function Suggestions({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (message: string) => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  async function suggest() {
    setLoading(true);
    try {
      setData(await api<Data>("/api/suggestions"));
    } catch {
      setFailed(true);
    }
    setLoading(false);
  }

  if (!data && !failed) {
    return (
      <div className="flex justify-center px-4">
        <button
          type="button"
          className="button rounded-full font-normal"
          disabled={disabled || loading}
          onClick={() => void suggest()}
        >
          {loading ? "Finding something…" : "Suggest something"}
        </button>
      </div>
    );
  }

  const dishes = data?.dishes ?? [];
  const buttons = dishes.length
    ? dishes.map((dish) => ({
        label: `${dish.name} · ₹${dish.price} · ${dish.eta_minutes} min`,
        // Price and time tell apart two dishes of the same name at one restaurant.
        message:
          `Add one ${dish.name} from ${dish.restaurant_name} to my cart, ` +
          `the ₹${dish.price} one that takes ${dish.eta_minutes} minutes`,
      }))
    : EXAMPLES.map((text) => ({ label: text, message: text }));

  return (
    <div className="mx-auto max-w-3xl px-4 text-center">
      {data && dishes.length > 0 && <p className="pb-2 text-sm opacity-70">{greeting(data)}</p>}
      <div className="flex flex-wrap justify-center gap-2">
        {buttons.map((button) => (
          <button
            key={button.label}
            type="button"
            className="button rounded-full font-normal"
            disabled={disabled}
            // The restaurant is not on the button: it would not fit a phone.
            title={button.message}
            onClick={() => onPick(button.message)}
          >
            {button.label}
          </button>
        ))}
      </div>
    </div>
  );
}
