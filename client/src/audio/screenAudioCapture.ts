import {
  isTauriApp,
  startNativeScreenAudioCapture,
  stopNativeScreenAudioCapture,
} from '../sync/tauriHost';

export interface NativeScreenAudioCapture {
  track: MediaStreamTrack;
  cleanup: () => Promise<void>;
}

const WORKLET_CODE = `
class PastoScreenAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 48000; // 0.5s stereo interleaved (24000 frames)
    this.ring = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;

    this.port.onmessage = (ev) => {
      const samples = ev.data;
      if (!(samples instanceof Float32Array)) return;
      for (let i = 0; i < samples.length; i++) {
        if (this.available >= this.capacity) {
          this.readIdx = (this.readIdx + 2) % this.capacity;
          this.available -= 2;
        }
        this.ring[this.writeIdx] = samples[i];
        this.writeIdx = (this.writeIdx + 1) % this.capacity;
        this.available++;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const left = out[0];
    const right = out[1] || out[0];
    const frames = left.length;

    for (let i = 0; i < frames; i++) {
      if (this.available >= 2) {
        left[i] = this.ring[this.readIdx];
        right[i] = this.ring[(this.readIdx + 1) % this.capacity];
        this.readIdx = (this.readIdx + 2) % this.capacity;
        this.available -= 2;
      } else {
        left[i] = 0;
        right[i] = 0;
      }
    }
    return true;
  }
}
registerProcessor('pasto-screen-audio-processor', PastoScreenAudioProcessor);
`;

/**
 * Starts native Windows WASAPI Process Loopback audio capture via Tauri
 * and bridges the 48kHz stereo PCM stream into a Web Audio MediaStreamTrack.
 */
export async function startScreenAudioTrack(
  mode: 'system' | 'app',
  targetPid?: number
): Promise<NativeScreenAudioCapture | null> {
  if (!isTauriApp()) return null;

  const port = await startNativeScreenAudioCapture(mode, targetPid);
  const ctx = new AudioContext({ sampleRate: 48000 });
  const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
  const workletUrl = URL.createObjectURL(blob);

  let ws: WebSocket | null = null;
  let destination: MediaStreamAudioDestinationNode | null = null;

  try {
    await ctx.audioWorklet.addModule(workletUrl);
    URL.revokeObjectURL(workletUrl);

    const node = new AudioWorkletNode(ctx, 'pasto-screen-audio-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    destination = ctx.createMediaStreamDestination();
    node.connect(destination);

    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        const samples = new Float32Array(ev.data);
        node.port.postMessage(samples, [samples.buffer]);
      }
    };

    const track = destination.stream.getAudioTracks()[0];
    return {
      track,
      cleanup: async () => {
        try {
          ws?.close();
        } catch {
          // Ignore WS close errors
        }
        track.stop();
        await ctx.close().catch(() => {});
        await stopNativeScreenAudioCapture().catch(() => {});
      },
    };
  } catch (err) {
    URL.revokeObjectURL(workletUrl);
    try {
      ws?.close();
    } catch {
      // Ignore
    }
    await ctx.close().catch(() => {});
    await stopNativeScreenAudioCapture().catch(() => {});
    throw err;
  }
}
