'use client';

import { useEffect, useRef, useState } from 'react';
import { agentPrompt } from './agent-prompt';

const promptDestinations = ['Claude', 'AI', 'Muse', 'ChatGPT', 'Grok', 'Hermes'];

function PromptHeading() {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: no-preference)');
    let timer: number;
    function sync() {
      window.clearInterval(timer);
      if (motion.matches && !document.hidden) {
        timer = window.setInterval(() => setActive((index) => (index + 1) % promptDestinations.length), 2800);
      }
    }
    sync();
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  return (
    <strong aria-hidden="true">
      Paste this into{' '}
      <span className="prompt-destinations">
        {promptDestinations.map((name, index) => (
          <span key={name} data-active={index === active}>{name}</span>
        ))}
      </span>
    </strong>
  );
}

export default function PromptCopy({
  idea = '',
  host,
  mode = 'example',
}: {
  idea?: string;
  host?: string;
  mode?: 'example' | 'closing' | 'dock';
}) {
  const [origin, setOrigin] = useState('https://v0cap.trade');
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  const fallback = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setOrigin(window.location.origin), []);
  useEffect(() => {
    if (status === 'manual') {
      fallback.current?.focus();
      fallback.current?.select();
    }
    if (status === 'copied') {
      const timer = window.setTimeout(() => setStatus('idle'), 2300);
      return () => window.clearTimeout(timer);
    }
  }, [status]);
  const prompt = mode === 'dock' ? 'Read https://v0cap.trade/ai.txt and paper trade for me.' : agentPrompt(origin, idea, host);
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus('copied');
    } catch {
      setStatus('manual');
      fallback.current?.select();
    }
  }
  const manualCopy = (
    <label className="manual-prompt">
      Select and copy this prompt
      <textarea ref={fallback} readOnly value={prompt} />
    </label>
  );
  if (mode === 'dock') {
    return (
      <aside className="prompt-action prompt-dock" aria-label="Paste this into your AI">
        <div>
          <PromptHeading />
          {status === 'manual' ? manualCopy : <p>{prompt}</p>}
        </div>
        <button type="button" onClick={copy} aria-label="Copy prompt for your AI">
          <span aria-live="polite">{status === 'copied' ? 'Copied' : 'Copy'}</span>
        </button>
      </aside>
    );
  }
  return (
    <div className={'prompt-action prompt-' + mode}>
      {mode === 'closing' && <p>{prompt}</p>}
      <button type="button" onClick={copy} aria-label={mode === 'example' ? 'Copy prompt: ' + idea : undefined}>
        <span aria-live="polite">
          {status === 'copied' ? 'Copied' : 'Copy prompt'}
        </span>
        <span aria-hidden="true">{status === 'copied' ? '✓' : '⧉'}</span>
      </button>
      {status === 'manual' && manualCopy}
    </div>
  );
}
