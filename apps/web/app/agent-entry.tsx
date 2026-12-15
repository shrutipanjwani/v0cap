'use client';

import { useRef, useState } from 'react';
import { agentHosts } from '@market-reps/arena-contract';
import { agentPrompt } from './agent-prompt';
import './agent-entry.css';

const logos = [
  ['Codex', 'codex'],
  ['Claude', 'claude'],
  ['ChatGPT', 'openai'],
  ['Grok', 'grok'],
];

export default function AgentEntry({ label, initialIdea = '', experiment }: { label: string; initialIdea?: string; experiment?: object }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const promptText = useRef<HTMLParagraphElement>(null);
  const [origin, setOrigin] = useState('');
  const [host, setHost] = useState('');
  const [idea, setIdea] = useState(initialIdea);
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  const settings = experiment && idea === initialIdea ? JSON.stringify(experiment) : '';
  const message = agentPrompt(origin, idea, host);
  const prompt = settings ? message+'\nUse this exact paper experiment.\n'+settings : message;

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus('copied');
    } catch {
      if (promptText.current && !settings) {
        const range = document.createRange();
        range.selectNodeContents(promptText.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setStatus('manual');
    }
  }

  return (
    <>
      <button type="button" className="agent-entry" aria-haspopup="dialog" onClick={() => {
        setOrigin(window.location.origin);
        setStatus('idle');
        dialog.current?.showModal();
      }}>{label}</button>
      <dialog ref={dialog} className="agent-prompt-dialog" aria-label="Add v0cap to your agent">
        <button type="button" className="agent-prompt-close" aria-label="Close" onClick={() => dialog.current?.close()}>×</button>
        <h2>Add v0cap to your agent</h2>
        <p className="agent-provider-note">Use Codex, Claude, ChatGPT, Grok, Muse or Hermes with an HTTP connector.</p>
        <div className="agent-prompt-sheet">
          <div className="agent-prompt-heading">
            <span>Your prompt</span>
            <div className="agent-provider-logos" aria-hidden="true">
              {logos.map(([name, file]) => <span key={file} title={name}><img src={'/agents/' + file + '.svg'} alt="" width="17" height="17" /></span>)}
            </div>
          </div>
          <p ref={promptText} className="agent-prompt-text">{message}</p>
          {settings && <details className="agent-prompt-custom">
            <summary>Experiment settings included in copy</summary>
            <pre>{JSON.stringify(experiment, null, 2)}</pre>
          </details>}
          <details className="agent-prompt-custom">
            <summary>Customize prompt</summary>
            <label>Agent
              <select aria-label="Agent host" value={host} onChange={(event) => { setHost(event.target.value); setStatus('idle'); }}>
                <option value="">Any compatible agent</option>
                {agentHosts.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            {experiment && <p>Editing the idea removes the preset settings from the copied prompt.</p>}
            <label>Strategy idea
              <textarea rows={2} value={idea} placeholder="What would you like to test on Phoenix?"
                onChange={(event) => { setIdea(event.target.value); setStatus('idle'); }} />
            </label>
          </details>
          <button type="button" onClick={copy}><span aria-live="polite">{status === 'copied' ? 'Copied' : 'Copy prompt'}</span></button>
          {status === 'manual' && (settings
            ? <textarea aria-label="Copy this prompt manually" readOnly value={prompt} onFocus={event=>event.target.select()} />
            : <small role="status">Select and copy the prompt above.</small>)}
        </div>
        <ol className="agent-prompt-steps">
          <li>Copy the prompt</li>
          <li>Paste into your agent</li>
          <li>Approve the connection on v0cap</li>
        </ol>
      </dialog>
    </>
  );
}
