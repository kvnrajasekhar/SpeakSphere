export const TARGET_INPUT_RATE = 16000;
export const DEFAULT_OUTPUT_RATE = 24000;
export const MAX_WS_AUDIO_FRAME_BYTES = 32000;
export const MAX_SESSION_INPUT_BYTES = 9600000;

export function parsePcmSampleRate(mimeType, fallback = DEFAULT_OUTPUT_RATE) {
  if (!mimeType || typeof mimeType !== 'string') return fallback;
  const match = mimeType.match(/rate=(\d+)/i);
  const parsed = match ? Number(match[1]) : NaN;
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000 ? parsed : fallback;
}

/**
 * Downsamples mono Float32 PCM from device sampleRate to 16kHz signed 16-bit LE bytes.
 */
export function downsampleToInt16Pcm(input, inputRate, targetRate = TARGET_INPUT_RATE) {
  if (!input || input.length === 0) {
    return { pcmBytes: new Uint8Array(0), rms: 0 };
  }

  let sumSq = 0;
  for (let i = 0; i < input.length; i += 1) {
    const s = input[i];
    sumSq += s * s;
  }
  const rms = Math.min(1, Math.sqrt(sumSq / input.length));

  let resampled;
  if (inputRate === targetRate) {
    resampled = input;
  } else {
    const ratio = inputRate / targetRate;
    const newLength = Math.max(1, Math.floor(input.length / ratio));
    resampled = new Float32Array(newLength);
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < newLength) {
      const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer; i += 1) {
        accum += input[i];
        count += 1;
      }
      resampled[offsetResult] = count > 0 ? accum / count : input[Math.min(offsetBuffer, input.length - 1)];
      offsetResult += 1;
      offsetBuffer = nextOffsetBuffer;
    }
  }

  const buffer = new ArrayBuffer(resampled.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < resampled.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  return { pcmBytes: new Uint8Array(buffer), rms };
}

export function pcm16ToFloat32(arrayBuffer) {
  const byteLength = arrayBuffer.byteLength - (arrayBuffer.byteLength % 2);
  const view = new DataView(arrayBuffer, 0, byteLength);
  const sampleCount = byteLength / 2;
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export function splitEvenChunks(bytes, maxBytes = 6400) {
  const boundedMax = Math.min(MAX_WS_AUDIO_FRAME_BYTES, maxBytes - (maxBytes % 2));
  const chunks = [];
  for (let offset = 0; offset < bytes.byteLength; offset += boundedMax) {
    let end = Math.min(bytes.byteLength, offset + boundedMax);
    if ((end - offset) % 2 !== 0) end -= 1;
    if (end > offset) {
      chunks.push(bytes.subarray(offset, end));
    }
  }
  return chunks;
}

export function createWorkletProcessorBlobUrl() {
  const source = `
    class SpeakSphereCaptureProcessor extends AudioWorkletProcessor {
      process(inputs) {
        const input = inputs[0];
        if (input && input[0] && input[0].length > 0) {
          this.port.postMessage(new Float32Array(input[0]));
        }
        return true;
      }
    }
    registerProcessor('speaksphere-capture-processor', SpeakSphereCaptureProcessor);
  `;
  const blob = new Blob([source], { type: 'application/javascript' });
  return URL.createObjectURL(blob);
}
