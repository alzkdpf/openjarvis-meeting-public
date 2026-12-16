import workletUrl from './pcm.worklet.js?url&no-inline';

export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  data.setUint32(0, 0x52494646); // RIFF
  data.setUint32(4, data.byteLength - 8, true);
  data.setUint32(8, 0x57415645); // WAVE
  data.setUint32(12, 0x666d7420); // fmt
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  data.setUint32(36, 0x64617461); // data
  data.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    data.setInt16(44 + 2 * i, sample * (sample < 0 ? 32768 : 32767), true);
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}

export async function openMeetingMic(
  onChunk: (samples: Float32Array, frames: number, sampleRate: number) => void,
  onFailure: () => void,
  signal: AbortSignal,
) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
    throw new Error('마이크를 지원하는 브라우저에서 HTTPS 또는 localhost로 열어 주세요.');
  }

  const context = new AudioContext({ sampleRate: 16000 });
  let stream: MediaStream | undefined;
  let recorder: AudioWorkletNode | undefined;
  let finish: (() => void) | undefined;
  function dispose() {
    signal.removeEventListener('abort', dispose);
    stream?.getTracks().forEach((track) => track.stop());
    recorder?.port.close();
    recorder?.disconnect();
    void context.close().catch(() => {});
    finish?.();
  }

  signal.addEventListener('abort', dispose, { once: true });
  try {
    // Resume while the start button still provides a browser user gesture.
    await Promise.all([
      context.resume(),
      context.audioWorklet.addModule(workletUrl),
      navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } }).then((input) => {
        if (signal.aborted || context.state === 'closed') {
          input.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = input;
      }),
    ]);
    signal.throwIfAborted();
    const source = context.createMediaStreamSource(stream!);
    recorder = new AudioWorkletNode(context, 'meeting-recorder', {
      channelCount: 1, channelCountMode: 'explicit',
    });
    const node = recorder;
    node.port.onmessage = (event: MessageEvent<{ chunk: Float32Array; frames: number } | null>) => {
      if (event.data === null) finish?.();
      else onChunk(event.data.chunk, event.data.frames, context.sampleRate);
    };
    node.onprocessorerror = onFailure;
    stream!.getAudioTracks().forEach((track) => track.addEventListener('ended', onFailure));
    source.connect(node);
    // The processor only writes to its message port. Its audio output is silent.
    node.connect(context.destination);
    return {
      async stop() {
        try {
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(() => {
              onFailure();
              resolve();
            }, 1000);
            finish = () => { window.clearTimeout(timer); resolve(); };
            node.port.postMessage('flush');
          });
        } finally {
          dispose();
        }
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
