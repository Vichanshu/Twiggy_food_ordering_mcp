import { expect, test } from "vitest";
import { pauseDetector, spokenText, takeSentences, toWav } from "@/lib/voice";

test("samples become a 16 kHz 16-bit mono WAV, clipped to its range", () => {
  const view = new DataView(toWav(new Float32Array([0, 1, -1, 2])));
  const text = (at: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4));

  expect([text(0), text(8), text(36)]).toEqual(["RIFF", "WAVE", "data"]);
  expect([view.getUint32(24, true), view.getUint16(22, true)]).toEqual([16_000, 1]);
  expect(view.byteLength).toBe(44 + 8);
  const samples = [44, 46, 48, 50].map((at) => view.getInt16(at, true));
  expect(samples).toEqual([0, 32767, -32767, 32767]);
});

const feed = (detect: ReturnType<typeof pauseDetector>, level: number, ticks: number) =>
  Array.from({ length: ticks }, () => detect(level)).find(Boolean) ?? null;

test("a turn ends only after speech and then a pause", () => {
  const detect = pauseDetector();
  expect(feed(detect, 0.1, 5)).toBeNull();
  expect(feed(detect, 0, 11)).toBeNull();
  expect(detect(0)).toBe("spoke");
});

test("silence and a single click are not speech", () => {
  const detect = pauseDetector();
  expect(detect(0.5)).toBeNull();
  expect(feed(detect, 0, 79)).toBeNull();
  expect(detect(0)).toBe("nothing");
});

test("only whole sentences are spoken early", () => {
  expect(takeSentences("Rating 4.8 hai. Aur")).toEqual({ ready: "Rating 4.8 hai.", rest: " Aur" });
  expect(takeSentences("Total: ₹286")).toEqual({ ready: "", rest: "Total: ₹286" });
  expect(takeSentences("Your order\n- 1 x Dosa")).toEqual({ ready: "Your order", rest: "- 1 x Dosa" });
});

test("marks and order ids are not read aloud", () => {
  expect(spokenText("Order placed: cmy5y4g6j000urerafehnt9pl, ₹286")).toBe("Order placed:  ₹286");
  expect(spokenText("Reply **yes** ⚠")).toBe("Reply yes ");
});
