import { useEffect, useRef, useState } from 'react';
import { Mic, Square, Download, Copy } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { MeetingChat } from '../components/MeetingChat';
import { Button } from '../components/ui/button';
import { fetchSpeechHealth } from '../lib/api';
import { useAppStore } from '../lib/store';
import { useMeeting } from '../hooks/useMeeting';
import { timestamp } from '../lib/meeting/notes';

const status = {
  ready: '시작 대기',
  starting: '마이크 연결 중',
  recording: '녹음 중',
  finishing: '마지막 발언을 받아쓰는 중',
  summarizing: '회의록 작성 중',
  finished: '회의 종료',
};

export function MeetingPage() {
  const meeting = useMeeting();
  const { phase, entries, notes, error, gaps } = meeting;
  const models = useAppStore((state) => state.models);
  const selectedModel = useAppStore((state) => state.selectedModel);
  const [modelOverride, setModelOverride] = useState('');
  const model = modelOverride || selectedModel || models[0]?.id || '';
  const [speech, setSpeech] = useState<'checking' | 'ready' | 'unavailable'>('checking');
  const [copyNotice, setCopyNotice] = useState('');
  const [speechBackend, setSpeechBackend] = useState('');
  const transcript = useRef<HTMLOListElement>(null);
  const follow = useRef(true);
  const busy = !['ready', 'finished'].includes(phase);

  function checkSpeech() {
    setSpeech('checking');
    void fetchSpeechHealth()
      .then(({ available, backend }) => {
        setSpeech(available ? 'ready' : 'unavailable');
        setSpeechBackend(available ? backend ?? '' : '');
      })
      .catch(() => setSpeech('unavailable'));
  }
  useEffect(checkSpeech, []);

  useEffect(() => {
    if (follow.current && transcript.current) {
      transcript.current.scrollTop = transcript.current.scrollHeight;
    }
  }, [entries]);

  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const transcriptLines = entries.map((entry) => `[${timestamp(entry.seconds)}] ${entry.text}`);

  async function copyTranscript() {
    try {
      await navigator.clipboard.writeText(transcriptLines.join('\n'));
      setCopyNotice('받아쓰기 원문을 복사했습니다.');
    } catch {
      setCopyNotice('복사하지 못했습니다. 저장 버튼에서 Markdown으로 내려받을 수 있습니다.');
    }
  }

  function download() {
    const lines = transcriptLines.map((line) => `- ${line}`).join('\n');
    const warning = gaps ? `\n\n받아쓰지 못한 구간 ${gaps}개\n` : '';
    const content = `# 회의록\n\n${notes}${warning}\n\n## 받아쓰기\n\n${lines}\n`;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '회의록.md';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div lang="ko" className="h-full overflow-y-auto text-foreground">
      <div className="mx-auto flex max-w-[1500px] flex-col gap-6 px-6 py-8 md:px-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">회의 모드</h1>
            <p className="mt-2 text-sm text-muted-foreground">마이크로 한국어를 받아쓰고 회의가 끝나면 결정 사항과 할 일을 정리합니다.</p>
          </div>
          <div className="flex gap-2">
            {phase === 'recording' ? (
              <Button variant="destructive" onClick={() => void meeting.stop(model)}>
                <Square size={16} /> 회의 종료
              </Button>
            ) : (
              <Button disabled={busy || speech !== 'ready'} onClick={() => {
                follow.current = true;
                setCopyNotice('');
                void meeting.start(model);
              }}>
                <Mic size={16} /> 회의 시작
              </Button>
            )}
          </div>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
          <p role="status" className="flex items-center gap-2">
            <span aria-hidden="true" className={`size-2 rounded-full ${phase === 'recording' ? 'bg-red-500' : 'bg-muted-foreground'}`} />
            {status[phase]}
          </p>
          <label className="flex items-center gap-2 text-muted-foreground">
            회의록 모델
            <select
              value={model}
              disabled={busy}
              onChange={(event) => setModelOverride(event.target.value)}
              className="max-w-48 rounded-md border bg-background px-2 py-1 text-foreground"
            >
              {!model && <option value="">사용 가능한 모델 없음</option>}
              {model && !models.some((item) => item.id === model) && <option value={model}>{model}</option>}
              {models.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
            </select>
          </label>
        </div>

        {speech === 'unavailable' && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            음성 인식 백엔드에 연결할 수 없습니다.
            <Button variant="outline" size="sm" onClick={checkSpeech}>다시 확인</Button>
          </div>
        )}
        {gaps > 0 && <p role="status" className="text-sm text-muted-foreground">받아쓰지 못한 구간이 {gaps}개 있습니다. 회의록에는 인식된 발언을 사용합니다.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(290px,1fr)]">
          <div className="grid min-w-0 gap-4 lg:grid-cols-2 xl:grid-cols-1">
          <section className="rounded-xl border bg-card text-card-foreground">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4">
              <h2 className="text-lg font-semibold">한국어 받아쓰기</h2>
              {speechBackend && <span className="text-xs text-muted-foreground">
                {speechBackend === 'fun-asr' ? 'Fun-ASR MLT Nano' : speechBackend}
              </span>}
            </div>
            <ol
              ref={transcript}
              onScroll={(event) => {
                const list = event.currentTarget;
                follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
              }}
              className="min-h-52 max-h-[55vh] space-y-3 overflow-y-auto px-5 py-4 text-sm"
            >
              {entries.length === 0 && <li className="text-muted-foreground">인식된 발언이 여기에 표시됩니다.</li>}
              {entries.map((entry) => (
                <li key={entry.seconds} className="flex items-baseline gap-3">
                  <time className="font-mono text-xs text-muted-foreground">{timestamp(entry.seconds)}</time>
                  <span className="min-w-0 break-words leading-relaxed">{entry.text}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="rounded-xl border bg-card text-card-foreground">
            <div className="flex min-h-[61px] flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
              <h2 className="text-lg font-semibold">회의록</h2>
              {!busy && entries.length > 0 && (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => void copyTranscript()}><Copy size={16} /> 원문 복사</Button>
                  <Button variant="outline" size="sm" onClick={download}><Download size={16} /> 저장</Button>
                </div>
              )}
            </div>
            <div className="min-h-52 max-h-[55vh] overflow-y-auto px-5 py-4 text-sm leading-relaxed">
              {copyNotice && <p role="status" className="mb-3 text-xs text-muted-foreground">{copyNotice}</p>}
              {notes ? (
                <div className="space-y-3 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5">
                  <ReactMarkdown>{notes}</ReactMarkdown>
                </div>
              ) : (
                <p className="text-muted-foreground">회의가 끝나면 결정 사항과 할 일이 표시됩니다.</p>
              )}
              {phase === 'finished' && !notes && entries.length > 0 && (
                <Button className="mt-3" variant="outline" onClick={() => void meeting.summarize(model)}>회의록 다시 작성</Button>
              )}
            </div>
          </section>
          </div>
          <MeetingChat model={model} entries={entries} notes={notes} />
        </div>
      </div>
    </div>
  );
}
