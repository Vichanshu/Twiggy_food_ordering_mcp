"use client";

import { useState } from "react";
import type { z } from "zod";
import type { suggestionsResponse } from "@/lib/contracts/suggestions";
import { api, message } from "@/lib/client";

type Data = z.infer<typeof suggestionsResponse>;

// Always offered, beside the suggestions for right now.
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

/** The buttons of a new chat. Each one but the first sends an ordinary message to Genie. */
export function Suggestions({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (message: string) => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");

  async function suggest() {
    setLoading(true);
    setProblem("");
    try {
      const answer = await api<Data>("/api/suggestions");
      setData(answer);
      if (answer.dishes.length === 0) setProblem("Nothing to suggest right now.");
    } catch (error) {
      setProblem(message(error));
    }
    setLoading(false);
  }

  const button = (label: string, sent: string) => (
    <button
      key={label}
      type="button"
      className="button rounded-full font-normal"
      disabled={disabled}
      // The restaurant is not on a dish button: it would not fit a phone.
      title={sent}
      onClick={() => onPick(sent)}
    >
      {label}
    </button>
  );
  const dishes = data?.dishes ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 text-center">
      <div className="flex flex-wrap justify-center gap-2">
        {EXAMPLES.map((text) => button(text, text))}
      </div>

      {dishes.length === 0 && !loading && (
        <button
          type="button"
          className="button rounded-full border-orange-600 text-orange-600"
          disabled={disabled}
          onClick={() => void suggest()}
        >
          Suggest something for the weather
        </button>
      )}

      {loading && (
        <div role="status" aria-label="Finding something" className="space-y-2">
          <p className="text-sm opacity-70">Looking outside…</p>
          <div className="flex flex-wrap justify-center gap-2">
            {["w-44", "w-52", "w-40"].map((width) => (
              <span
                key={width}
                className={`h-9 rounded-full bg-foreground/10 motion-safe:animate-pulse ${width}`}
              />
            ))}
          </div>
        </div>
      )}

      {data && dishes.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm opacity-70">{greeting(data)}</p>
          <div className="flex flex-wrap justify-center gap-2">
            {dishes.map((dish) =>
              button(
                `${dish.name} · ₹${dish.price} · ${dish.eta_minutes} min`,
                // Price and time tell apart two dishes of the same name at one restaurant.
                `Add one ${dish.name} from ${dish.restaurant_name} to my cart, ` +
                  `the ₹${dish.price} one that takes ${dish.eta_minutes} minutes`,
              ),
            )}
          </div>
        </div>
      )}

      {problem && !loading && (
        <p role="alert" className="text-sm opacity-70">
          {problem}
        </p>
      )}
    </div>
  );
}
