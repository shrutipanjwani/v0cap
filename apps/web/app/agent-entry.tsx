'use client';
import { useRef, useState } from 'react';
export default function AgentEntry() {
  const dialog = useRef<HTMLDialogElement>(null),
    [copied, setCopied] = useState(false),
    [prompt, setPrompt] = useState('');
  return (
    <>
      <button
        className="agent-entry"
        onClick={() => {
          setCopied(false);
          setPrompt(
            'Read ' +
              location.origin +
              '/agents.md and help me simulate my perp strategy on Phoenix. Compare variants at my size and explain what actually fills.',
          );
          dialog.current?.showModal();
        }}
      >
        Use my own AI ↗
      </button>
      <dialog ref={dialog} className="product-dialog">
        <button aria-label="Close" className="dialog-close" onClick={() => dialog.current?.close()}>
          ×
        </button>
        <h2>Connect your agent</h2>
        <p>
          Paste this into Claude Code or Codex. Save your thesis, then connect with the scoped key from your workspace.
        </p>
        <textarea aria-label="Agent setup prompt" value={prompt} readOnly onFocus={(e) => e.target.select()} />
        <button
          onClick={() =>
            void navigator.clipboard
              .writeText(prompt)
              .then(() => setCopied(true))
              .catch(() => dialog.current?.querySelector('textarea')?.select())
          }
        >
          {copied ? 'Copied' : 'Copy prompt'}
        </button>
        <a href="/workspace?start=agent">Open agent setup ↗</a>
      </dialog>
    </>
  );
}
