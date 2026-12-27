// The browser's part of voice: record until the user pauses, turn it into WAV,
// and read replies aloud as they arrive.

const SAMPLE_RATE = 16_000;
export const MAX_RECORDING_MS = 30_000;

// How often the microphone's loudness is measured, and what counts as speech.
const TICK_MS = 100;
const SPEECH_LEVEL = 0.02;
const SPEECH_TICKS = 2; // shorter than this is a click, not a word
const PAUSE_TICKS = 12; // the user has finished
const NOTHING_TICKS = 80; // nobody is speaking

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
 * Fed one loudness reading per tick. "spoke": the user said something and then
 * paused. "nothing": no speech at all. null: keep listening.
 */
export function pauseDetector() {
  let loud = 0;
  let quiet = 0;
  return (level: number): "spoke" | "nothing" | null => {
    if (level > SPEECH_LEVEL) {
      loud += 1;
      quiet = 0;
      return null;
    }
    quiet += 1;
    if (loud >= SPEECH_TICKS) return quiet >= PAUSE_TICKS ? "spoke" : null;
    return quiet >= NOTHING_TICKS ? "nothing" : null;
  };
}

/**
 * Listens until the user pauses. `done` gets the WAV once, or null if nothing
 * was said. Returns a function that throws the recording away.
 */
export async function listen(
  done: (wav: ArrayBuffer | null) => void,
  failed: () => void,
): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const context = new AudioContext();
  await context.resume();
  const meter = context.createAnalyser();
  context.createMediaStreamSource(stream).connect(meter);
  const samples = new Float32Array(meter.fftSize);
  const recorder = new MediaRecorder(stream);
  const parts: Blob[] = [];
  const detect = pauseDetector();
  let said = true;
  let cancelled = false;

  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  const ticker = setInterval(() => {
    meter.getFloatTimeDomainData(samples);
    const level = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
    const heard = detect(level);
    if (!heard) return;
    said = heard === "spoke";
    stop();
  }, TICK_MS);
  const limit = setTimeout(stop, MAX_RECORDING_MS);

  recorder.ondataavailable = (event) => parts.push(event.data);
  recorder.onstop = () => {
    clearInterval(ticker);
    clearTimeout(limit);
    // Releases the microphone, so the browser stops showing it as in use.
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
    if (cancelled) return;
    if (!said) return done(null);
    convert(new Blob(parts, { type: recorder.mimeType })).then(done, failed);
  };
  recorder.start();
  return () => {
    cancelled = true;
    stop();
  };
}

/** The whole sentences at the start of a reply, and what is left over. */
export function takeSentences(text: string) {
  // A full stop counts only before a space, so "4.8" stays whole.
  const end = /[\s\S]*(?:[.!?](?=\s)|\n)/.exec(text)?.[0].length ?? 0;
  return { ready: text.slice(0, end).trim(), rest: text.slice(end) };
}

// Raised by hush(), so a reply that was interrupted says nothing more.
let turn = 0;

export function hush() {
  turn += 1;
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

/** Some browsers only speak later if they have already spoken during a tap. */
export function unlockSpeech() {
  if ("speechSynthesis" in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(""));
}

/** Without the marks and order ids, which are noise when heard. */
export function spokenText(text: string) {
  return text.replace(/[*⚠]|\b[a-z0-9]{20,}\b,?/g, "");
}

function say(text: string) {
  return new Promise<void>((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    const utterance = new SpeechSynthesisUtterance(spokenText(text));
    utterance.lang = "en-IN";
    // Not every browser reports the end, and listening must not wait for ever.
    const giveUp = setTimeout(resolve, 3000 + text.length * 100);
    utterance.onend = utterance.onerror = () => {
      clearTimeout(giveUp);
      resolve();
    };
    window.speechSynthesis.speak(utterance);
  });
}

/** Reads one reply aloud, sentence by sentence, while it is still arriving. */
export function speaker() {
  const mine = turn;
  const spoken: Promise<void>[] = [];
  let waiting = "";
  const queue = (text: string) => {
    if (text && mine === turn) spoken.push(say(text));
  };
  return {
    add(token: string) {
      const { ready, rest } = takeSentences(waiting + token);
      waiting = rest;
      queue(ready);
    },
    /** Resolves when everything has been said: false if it was interrupted. */
    async finish() {
      queue(waiting.trim());
      waiting = "";
      await Promise.all(spoken);
      return mine === turn;
    },
  };
}
