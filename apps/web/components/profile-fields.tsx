// The city, diet and allergy inputs that signup and the profile page share.
import { ALLERGENS, DIETS } from "@/lib/contracts/common";
import { CITIES } from "@/lib/rules/normalise";

const DIET_NAMES = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };

type Values = { city?: string; diet?: string; allergens?: string[] };

export function ProfileFields({ city, diet, allergens = [] }: Values) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="label">
          City
          <select name="city" className="field" required defaultValue={city ?? ""}>
            <option value="" disabled>
              Choose your city
            </option>
            {CITIES.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label className="label">
          Diet
          <select name="diet" className="field" required defaultValue={diet ?? ""}>
            <option value="" disabled>
              Choose your diet
            </option>
            {DIETS.map((value) => (
              <option key={value} value={value}>
                {DIET_NAMES[value]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Allergies</legend>
        <div className="flex flex-wrap gap-2">
          {ALLERGENS.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-2 rounded-full border border-foreground/15 px-3 py-1.5 text-sm capitalize has-checked:border-orange-600 has-checked:bg-orange-600/10"
            >
              <input
                type="checkbox"
                className="accent-orange-600"
                name="allergens"
                value={value}
                defaultChecked={allergens.includes(value)}
              />
              {value.replace("_", " ")}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}
