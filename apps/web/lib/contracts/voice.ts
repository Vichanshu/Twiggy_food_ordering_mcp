import { z } from "zod";

/** The body is the recording itself: a WAV file, at most this large. */
export const MAX_AUDIO_BYTES = 1_000_000;

export const voiceResponse = z.strictObject({ text: z.string() });
