import { apiError, route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { MAX_AUDIO_BYTES } from "@/lib/contracts/voice";
import { rateLimit } from "@/lib/rate-limit";

// Turns a recording into text. Nothing is sent to Genie here: the user reads the
// text and sends it themselves, so a misheard word cannot order anything.
export const POST = route(async (request) => {
  const { userId } = await requireSession(request);
  // Each recording costs money, and anyone may sign up.
  rateLimit(`voice:${userId}`, 10, 1);
  rateLimit(`voice-day:${userId}`, 100, 24 * 60);
  if (request.headers.get("content-type") !== "audio/wav") {
    throw apiError("validation_error", "Send a WAV recording");
  }
  const audio = await request.arrayBuffer();
  if (!audio.byteLength || audio.byteLength > MAX_AUDIO_BYTES) {
    throw apiError("validation_error", "Record between a moment and 30 seconds");
  }

  const response = await fetch(`${process.env.AI_SERVICE_URL ?? "http://localhost:8000"}/agent/transcribe`, {
    method: "POST",
    headers: {
      "Content-Type": "audio/wav",
      "X-Service-Key": process.env.INTERNAL_SERVICE_KEY ?? "",
      "X-Request-Id": request.headers.get("x-request-id") ?? "",
    },
    body: audio,
    signal: AbortSignal.timeout(40_000),
  });
  if (response.status === 429) throw apiError("rate_limited", "Voice input is busy. Please type instead.");
  if (!response.ok) throw apiError("internal_error", "Could not hear that. Please type instead.");
  const { text } = await response.json();
  return Response.json({ text });
});
