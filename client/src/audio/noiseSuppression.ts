import { loadRnnoise, RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor';
import rnnoiseWorkletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import rnnoiseWasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';

export interface ProcessedAudioCapture {
  track: MediaStreamTrack;
  rnnoiseActive: boolean;
  setVolume: (volume: number) => void;
  setSensitivity: (sensitivity: number) => void;
  cleanup: () => Promise<void>;
}

export interface CaptureMicrophoneOptions {
  enableRnnoise: boolean;
  deviceId?: string;
  micVolume?: number; // 0.0 to 2.0 (default 1.0)
  micSensitivity?: number; // 0 to 100 (0 = no gate)
}

let cachedWasmBinary: Promise<ArrayBuffer> | null = null;

function getRnnoiseBinary(): Promise<ArrayBuffer> {
  if (!cachedWasmBinary) {
    cachedWasmBinary = loadRnnoise({
      url: rnnoiseWasmUrl,
      simdUrl: rnnoiseSimdWasmUrl,
    });
  }
  return cachedWasmBinary;
}

/**
 * Captures the user's microphone and optionally routes it through RNNoise WASM
 * (AudioWorklet at 48kHz) for low-CPU, high-quality background noise suppression.
 */
export async function captureMicrophoneWithNoiseSuppression(
  options: CaptureMicrophoneOptions | boolean
): Promise<ProcessedAudioCapture> {
  const {
    enableRnnoise,
    deviceId,
    micVolume = 1,
    micSensitivity = 0,
  } = typeof options === 'boolean' ? { enableRnnoise: options } : options;

  const audioConstraints: MediaTrackConstraints = {
    channelCount: 1,
    sampleRate: 48000,
    echoCancellation: true,
    autoGainControl: true,
    noiseSuppression: !enableRnnoise,
  };
  if (deviceId && deviceId !== 'default') {
    audioConstraints.deviceId = { exact: deviceId };
  }

  const rawStream = await navigator.mediaDevices.getUserMedia({
    audio: audioConstraints,
    video: false,
  });

  const rawTrack = rawStream.getAudioTracks()[0];

  let ctx: AudioContext | null = null;
  let rnnoiseNode: RnnoiseWorkletNode | null = null;
  let gainNode: GainNode | null = null;
  let gateGainNode: GainNode | null = null;
  let gateInterval: number | null = null;
  let currentSensitivity = Math.max(0, Math.min(100, micSensitivity));

  try {
    ctx = new AudioContext({ sampleRate: 48000 });
    const source = ctx.createMediaStreamSource(rawStream);
    gainNode = ctx.createGain();
    gainNode.gain.value = Math.max(0, Math.min(2, micVolume));

    gateGainNode = ctx.createGain();
    gateGainNode.gain.value = currentSensitivity === 0 ? 1 : 0;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    const dataArray = new Uint8Array(analyser.frequencyBinCount);

    const destination = ctx.createMediaStreamDestination();

    let rnnoiseActive = false;
    if (enableRnnoise) {
      try {
        await ctx.audioWorklet.addModule(rnnoiseWorkletUrl);
        const wasmBinary = await getRnnoiseBinary();
        rnnoiseNode = new RnnoiseWorkletNode(ctx, {
          maxChannels: 1,
          wasmBinary,
        });
        // Force mono downmix before RNNoise so stereo mics don't leave the right channel silent
        rnnoiseNode.channelCount = 1;
        rnnoiseNode.channelCountMode = 'explicit';
        source.connect(rnnoiseNode);
        rnnoiseNode.connect(gainNode);
        rnnoiseActive = true;
      } catch (err) {
        console.warn('[Pasto Audio] Falha ao iniciar RNNoise, usando supressão nativa:', err);
        source.connect(gainNode);
      }
    } else {
      source.connect(gainNode);
    }

    gainNode.connect(analyser);
    gainNode.connect(gateGainNode);
    gateGainNode.connect(destination);

    let holdUntil = 0;
    gateInterval = window.setInterval(() => {
      if (!ctx || !gateGainNode) return;
      if (currentSensitivity <= 0) {
        gateGainNode.gain.setTargetAtTime(1, ctx.currentTime, 0.015);
        return;
      }
      analyser.getByteTimeDomainData(dataArray);
      let sumSquares = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sumSquares += normalized * normalized;
      }
      const rms = Math.sqrt(sumSquares / dataArray.length);
      const level = Math.min(100, rms * 350);
      const now = performance.now();
      if (level >= currentSensitivity) {
        holdUntil = now + 180; // 180ms hold to avoid choppy speech
        gateGainNode.gain.setTargetAtTime(1, ctx.currentTime, 0.01);
      } else if (now > holdUntil) {
        gateGainNode.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      }
    }, 25);

    const processedTrack = destination.stream.getAudioTracks()[0];
    return {
      track: processedTrack,
      rnnoiseActive,
      setVolume: (vol: number) => {
        if (gainNode) {
          gainNode.gain.value = Math.max(0, Math.min(2, vol));
        }
      },
      setSensitivity: (sensitivity: number) => {
        currentSensitivity = Math.max(0, Math.min(100, sensitivity));
        if (currentSensitivity <= 0 && ctx && gateGainNode) {
          gateGainNode.gain.setTargetAtTime(1, ctx.currentTime, 0.015);
        }
      },
      cleanup: async () => {
        if (gateInterval !== null) {
          clearInterval(gateInterval);
          gateInterval = null;
        }
        processedTrack.stop();
        rawStream.getTracks().forEach((t) => t.stop());
        rnnoiseNode?.destroy();
        await ctx?.close();
      },
    };
  } catch (err) {
    console.warn('[Pasto Audio] Falha ao iniciar AudioContext, usando stream bruto:', err);
    if (gateInterval !== null) {
      clearInterval(gateInterval);
    }
    await ctx?.close().catch(() => {});
    return {
      track: rawTrack,
      rnnoiseActive: false,
      setVolume: () => {},
      setSensitivity: () => {},
      cleanup: async () => {
        rawStream.getTracks().forEach((t) => t.stop());
      },
    };
  }
}
