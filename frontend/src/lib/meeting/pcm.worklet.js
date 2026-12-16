class MeetingRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(sampleRate * 4);
    this.written = 0;
    this.recording = true;
    this.silentFrames = 0;
    this.heardSpeech = false;
    this.port.onmessage = () => {
      this.recording = false;
      this.sendChunk();
      this.port.postMessage(null);
    };
  }

  sendChunk() {
    if (!this.written) return;
    const chunk = this.heardSpeech ? this.samples.slice(0, this.written) : new Float32Array();
    this.port.postMessage({ chunk, frames: this.written }, [chunk.buffer]);
    this.written = 0;
    this.silentFrames = 0;
    this.heardSpeech = false;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel || !this.recording) return true;
    let power = 0;
    for (const sample of channel) power += sample * sample;
    const quiet = power / channel.length < 0.000016;
    this.silentFrames = quiet ? this.silentFrames + channel.length : 0;
    this.heardSpeech ||= !quiet;

    let offset = 0;
    while (offset < channel.length) {
      const length = Math.min(channel.length - offset, this.samples.length - this.written);
      this.samples.set(channel.subarray(offset, offset + length), this.written);
      offset += length;
      this.written += length;
      if (this.written === this.samples.length) {
        this.sendChunk();
        this.heardSpeech = offset < channel.length && !quiet;
      }
    }
    if (this.heardSpeech && this.written >= sampleRate * 2 && this.silentFrames >= sampleRate * 0.45) {
      this.sendChunk();
    }
    return true;
  }
}

registerProcessor('meeting-recorder', MeetingRecorder);
