import { useEffect, useRef, useState } from 'react';
import { transcribeAudio } from '../lib/api';
import { encodeWav, openMeetingMic } from '../lib/meeting/audio';
import { createMeetingNotes, type TranscriptEntry } from '../lib/meeting/notes';

type Phase = 'ready' | 'starting' | 'recording' | 'finishing' | 'summarizing' | 'finished';

interface Session {
  controller: AbortController;
  queue: Promise<void>;
  seconds: number;
  transcript: TranscriptEntry[];
  mic?: Awaited<ReturnType<typeof openMeetingMic>>;
}

export function useMeeting() {
  const active = useRef<Session | null>(null);
  const [phase, setPhase] = useState<Phase>('ready');
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [gaps, setGaps] = useState(0);

  useEffect(() => () => {
    active.current?.controller.abort();
    active.current = null;
  }, []);

  async function summarize(model: string) {
    const session = active.current;
    if (!session) return;
    if (!session.transcript.length) {
      setError('인식된 발언이 없어 회의록을 작성할 수 없습니다.');
      setPhase('finished');
      return;
    }
    if (!model) {
      setError('회의록을 작성할 모델을 선택해 주세요.');
      setPhase('finished');
      return;
    }

    setError('');
    setPhase('summarizing');
    const { signal } = session.controller;
    try {
      const result = await createMeetingNotes(session.transcript, model, signal);
      if (!signal.aborted) setNotes(result);
    } catch (cause) {
      if (!signal.aborted) {
        setError(cause instanceof Error ? cause.message : '회의록을 작성하지 못했습니다.');
      }
    } finally {
      if (!signal.aborted) setPhase('finished');
    }
  }

  async function start(model: string) {
    if (active.current && !['ready', 'finished'].includes(phase)) return;
    const session: Session = {
      controller: new AbortController(),
      queue: Promise.resolve(),
      seconds: 0,
      transcript: [],
    };
    const previous = active.current;
    active.current = session;
    const { signal } = session.controller;
    setError('');
    setPhase('starting');
    const markGap = () => {
      if (!signal.aborted) setGaps((count) => count + 1);
    };

    try {
      session.mic = await openMeetingMic((samples, frames, rate) => {
        const seconds = session.seconds;
        session.seconds += frames / rate;
        if (!samples.length) return;
        session.queue = session.queue.then(async () => {
          if (signal.aborted) return;
          try {
            const result = await transcribeAudio(encodeWav(samples, rate), 'meeting.wav', {
              language: 'ko', signal,
            });
            const text = result.text.trim();
            if (!signal.aborted && text) {
              const entry = { seconds, text };
              session.transcript.push(entry);
              setEntries((current) => [...current, entry]);
            }
          } catch {
            markGap();
          }
        });
      }, () => {
        markGap();
        if (!signal.aborted) void stop(model);
      }, signal);
      if (signal.aborted) return;
      previous?.controller.abort();
      setEntries([]);
      setNotes('');
      setGaps(0);
      setPhase('recording');
    } catch (cause) {
      if (signal.aborted) return;
      active.current = previous;
      setError(cause instanceof DOMException && cause.name === 'NotAllowedError'
        ? '브라우저에서 마이크 권한을 허용한 뒤 다시 시작해 주세요.'
        : cause instanceof Error ? cause.message : '마이크를 열지 못했습니다.');
      setPhase(previous ? 'finished' : 'ready');
    }
  }

  async function stop(model: string) {
    const session = active.current;
    const mic = session?.mic;
    if (!session || !mic) return;
    session.mic = undefined;
    setPhase('finishing');
    try {
      await mic.stop();
    } catch {
      setGaps((count) => count + 1);
    }
    await session.queue;
    if (!session.controller.signal.aborted) await summarize(model);
  }

  return { phase, entries, notes, error, gaps, start, stop, summarize };
}
