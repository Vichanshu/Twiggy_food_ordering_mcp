import { expect, test } from "vitest";
import { toWav } from "@/lib/voice";

test("samples become a 16 kHz 16-bit mono WAV, clipped to its range", () => {
  const view = new DataView(toWav(new Float32Array([0, 1, -1, 2])));
  const text = (at: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4));

  expect([text(0), text(8), text(36)]).toEqual(["RIFF", "WAVE", "data"]);
  expect([view.getUint32(24, true), view.getUint16(22, true)]).toEqual([16_000, 1]);
  expect(view.byteLength).toBe(44 + 8);
  const samples = [44, 46, 48, 50].map((at) => view.getInt16(at, true));
  expect(samples).toEqual([0, 32767, -32767, 32767]);
});
