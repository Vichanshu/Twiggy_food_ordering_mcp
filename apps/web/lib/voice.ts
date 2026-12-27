// The browser's part of voice: record, turn into WAV, and read replies aloud.

const SAMPLE_RATE = 16_000;
export const MAX_RECORDING_MS = 30_000;

/** 16-bit mono WAV, the one format every browser can be made to produce. */
export function toWav(samples: Float32Array, rate = SAMPLE_RATE): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (at: number, value: string) =>
    [...value].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true); // size of this part
  view.setUint16(20, 1, true); // plain PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // bytes a second
  view.setUint16(32, 2, true); // bytes a sample
  view.setUint16(34, 16, true); // bits a sample
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    const clipped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + index * 2, clipped * 0x7fff, true);
  });
  return buffer;
}

/** Whatever the browser records (WebM, MP4) as a 16 kHz mono WAV. */
async function convert(recording: Blob): Promise<ArrayBuffer> {
  const context = new AudioContext();
  const decoded = await context.decodeAudioData(await recording.arrayBuffer());
  await context.close();
  const length = Math.min(decoded.duration, MAX_RECORDING_MS / 1000) * SAMPLE_RATE;
  const offline = new OfflineAudioContext(1, Math.max(1, Math.floor(length)), SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return toWav((await offline.startRendering()).getChannelData(0));
}

/**
 * Starts recording, and stops by itself at the limit. `done` gets the WAV once,
 * or null if nothing usable was recorded. Returns the function that stops it.
 */
export async function record(done: (wav: ArrayBuffer | null) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const recorder = new MediaRecorder(stream);
  const parts: Blob[] = [];
  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  const timer = setTimeout(stop, MAX_RECORDING_MS);
  recorder.ondataavailable = (event) => parts.push(event.data);
  recorder.onstop = () => {
    clearTimeout(timer);
    // Releases the microphone, so the browser stops showing it as in use.
    stream.getTracks().forEach((track) => track.stop());
    convert(new Blob(parts, { type: recorder.mimeType })).then(done, () => done(null));
  };
  recorder.start();
  return stop;
}

export function speak(text: string) {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text.replaceAll("*", ""));
  utterance.lang = "en-IN";
  window.speechSynthesis.speak(utterance);
}

export function hush() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}
