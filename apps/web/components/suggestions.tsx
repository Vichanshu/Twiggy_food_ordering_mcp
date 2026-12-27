"use client";

import { useEffect, useState } from "react";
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
  breakfast: "morning",
  lunch: "lunch",
  evening: "evening",
  dinner: "dinner",
  late_night: "late night",
};

/** The first buttons of a new chat. Each one sends an ordinary message to Genie. */
export function Suggestions({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (message: string) => void;
}) {
  // Null until the answer is in, so the examples do not flash first.
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<Data>("/api/suggestions").then(
      (answer) => !cancelled && setData(answer),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data && !failed) return null;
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
  const weather = data?.weather && data.weather !== "mild" ? `${data.weather} ` : "";

  return (
    <div className="mx-auto max-w-3xl px-4 text-center">
      {data && dishes.length > 0 && (
        <p className="pb-2 text-sm opacity-70">
          Picked for {weather}
          {MEALS[data.meal]} in {data.city}
        </p>
      )}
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
      {/* Required by Open-Meteo's licence (CC BY 4.0) wherever its data is shown. */}
      {data?.weather && (
        <p className="pt-2 text-xs opacity-50">
          <a className="underline" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Weather data by Open-Meteo.com
          </a>{" "}
          (
          <a
            className="underline"
            href="https://creativecommons.org/licenses/by/4.0/"
            target="_blank"
            rel="noreferrer"
          >
            CC BY 4.0
          </a>
          )
        </p>
      )}
    </div>
  );
}
