import { useEffect, useRef, useState } from 'react';
import { RichText } from './RichText';

export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  error?: boolean;
}

interface Props {
  messages: ChatMsg[];
  busy: boolean;
  aiReady: boolean;
  onSend: (text: string) => void;
}

const SUGGESTIONS = ['Find the current in R2 using mesh analysis', 'Why do we need a supernode here?', 'Explain the first step more simply', 'R1 should be 5 ohm'];

export function Chat({ messages, busy, aiReady, onSend }: Props) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(aiReady);
  useEffect(() => setOpen(aiReady), [aiReady]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);
  const send = (t: string) => {
    if (!t.trim() || busy) return;
    onSend(t.trim());
    setText('');
  };
  return (
    <div className={`chat ${open ? 'open' : 'closed'}`}>
      <button className="chat-head" onClick={() => setOpen(!open)}>
        <span>{open ? '▾' : '▸'} Tutor chat</span> <span className="muted small">ask anything, or tell it what to find</span>
      </button>
      {open && (
        <>
      <div className="chat-list" ref={list}>
        {!messages.length && (
          <div className="chat-empty">
            {aiReady ? (
              <>
                <p>Try:</p>
                {SUGGESTIONS.map((s) => (
                  <button key={s} className="chip" onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </>
            ) : (
              <p className="muted">
                Chat and image reading need an Anthropic API key (see README). The editor and solver work without it.
              </p>
            )}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role} ${m.error ? 'err' : ''}`}>
            <RichText text={m.content} />
          </div>
        ))}
        {busy && <div className="msg assistant typing">Thinking…</div>}
      </div>
      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <textarea
          value={text}
          placeholder={aiReady ? 'e.g. "find voltage across R3 by nodal analysis"' : 'Add an API key to enable chat'}
          disabled={!aiReady}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
        />
        <button type="submit" className="primary" disabled={!aiReady || busy || !text.trim()}>
          Send
        </button>
      </form>
        </>
      )}
    </div>
  );
}
