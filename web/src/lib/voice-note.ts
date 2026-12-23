// Voice notes for texts. Browsers record in different formats, some of which
// phones cannot play, so a recording is turned into an MP3 here, which every
// phone plays. Small enough for one text: 32 kbps, two minutes at most
// (Twilio's limit for sound is 500 KB; api/src/sms/send.ts).

export const MAX_SECONDS = 120;
const RATE = 22_050; // what the encoder makes at this size, so it does not convert again
const KBPS = 32;

export const canRecord = () => typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof OfflineAudioContext !== 'undefined';

export interface Recording {
  // null: nothing was recorded
  stop: () => Promise<File | null>;
  cancel: () => void;
}

// Asks for the microphone and starts. onEnd: the microphone went away.
export async function startRecording(onEnd: () => void): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    const name = (err as Error).name;
    throw new Error(name === 'NotAllowedError' ? 'The browser is not allowed to use the microphone. Allow it for this site, then try again.'
      : name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone could not be started. Another app may be using it.');
  }
  const release = () => stream.getTracks().forEach((t) => t.stop());
  let recorder: MediaRecorder;
  const parts: Blob[] = [];
  let stopped: Promise<void>;
  try {
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    stopped = new Promise((done) => { recorder.onstop = () => done(); });
    recorder.start();
  } catch {
    release();
    throw new Error('This browser cannot record a voice note.');
  }
  stream.getAudioTracks()[0]?.addEventListener('ended', onEnd);
  const finish = async () => {
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
    release();
  };
  return {
    cancel: () => void finish(),
    stop: async () => {
      await finish();
      const blob = new Blob(parts, { type: recorder.mimeType });
      return blob.size ? toMp3(await blob.arrayBuffer()) : null;
    }
  };
}

async function toMp3(recorded: ArrayBuffer): Promise<File | null> {
  let samples: Float32Array;
  try {
    const audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(recorded);
    const length = Math.min(Math.ceil(audio.duration * RATE), MAX_SECONDS * RATE);
    if (length < RATE / 4) return null; // a click, not a voice note
    // one channel, at the rate the MP3 has
    const mix = new OfflineAudioContext(1, length, RATE);
    const source = mix.createBufferSource();
    source.buffer = audio;
    source.connect(mix.destination);
    source.start();
    samples = (await mix.startRendering()).getChannelData(0);
  } catch {
    throw new Error('This browser could not read the recording.');
  }
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  return new File(await encode(samples, new Mp3Encoder(1, RATE, KBPS)), 'voice-note.mp3', { type: 'audio/mpeg' });
}

interface Encoder { encodeBuffer: (left: Int16Array) => Uint8Array | Int8Array; flush: () => Uint8Array | Int8Array }
// In short turns, so the page keeps working: a long note takes seconds.
export async function encode(samples: Float32Array, encoder: Encoder): Promise<BlobPart[]> {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-1, Math.min(1, samples[i]!)) * 32767;
  const out: BlobPart[] = [];
  const add = (b: Uint8Array | Int8Array) => { if (b.length) out.push(new Uint8Array(b)); };
  let turn = performance.now();
  for (let i = 0; i < pcm.length; i += 1152) {
    add(encoder.encodeBuffer(pcm.subarray(i, i + 1152)));
    if (performance.now() - turn > 25) {
      await new Promise((r) => setTimeout(r));
      turn = performance.now();
    }
  }
  add(encoder.flush());
  return out;
}
