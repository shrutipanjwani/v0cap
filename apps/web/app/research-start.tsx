'use client';

import { useRef, useState } from 'react';
import { describeLabRule, researchStarters } from '@market-reps/arena-contract';

export default function ResearchStart({ busy, start }: {
  busy: string;
  start: (title: string, notionalUsd: number, starterId?: string) => void;
}) {
  const [question, setQuestion] = useState(researchStarters[0].question);
  const [size, setSize] = useState('25000');
  const input = useRef<HTMLTextAreaElement>(null);
  const starter = researchStarters.find(candidate => candidate.question === question.trim());

  return <>
    <header className="research-heading">
      <h1 id="thesis-title">What do you want to test?</h1>
      <p>Take a trading idea from a question to a replay you can inspect.</p>
    </header>
    <div className="research-grid">
      <form className="research-form" onSubmit={event => {
        event.preventDefault();
        if (question.trim() && Number(size) > 0) start(question.trim(), Number(size), starter?.id);
      }}>
        <div className="research-composer">
          <div className="research-field-title">
            <label htmlFor="research-question">Research question</label>
            <span>Phoenix · SOL-PERP</span>
          </div>
          <textarea id="research-question" ref={input} required maxLength={120} rows={2} disabled={!!busy} value={question}
            placeholder="When does a SOL selloff turn into a buy?" onChange={event => setQuestion(event.target.value)} />
          <div className="research-presets" role="group" aria-label="Starting questions">
            {researchStarters.map(option => <button type="button" key={option.id} disabled={!!busy}
              aria-pressed={starter?.id === option.id} onClick={() => setQuestion(option.question)}>{option.label}</button>)}
            <button type="button" disabled={!!busy} onClick={() => { setQuestion(''); input.current?.focus(); }}>Write my own</button>
          </div>
        </div>
        <div className="research-submit">
          <label htmlFor="research-size">Paper order size
            <span className="research-size"><span aria-hidden="true">$</span><input id="research-size" aria-label="Paper order size in USD"
              type="number" min="0.01" step="0.01" inputMode="decimal" value={size} disabled={!!busy} required onChange={event => setSize(event.target.value)} /></span>
          </label>
          <button type="submit" className="research-primary" disabled={!!busy || !question.trim()}>
            {busy || (starter ? 'Run first replay' : 'Continue to agent')}<span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
      <aside className="research-plan" aria-label="Replay plan">
        <div className="research-plan-title"><h2>{starter ? 'Rules to compare' : 'Your agent'}</h2>
          <span>{starter ? 'Recorded replay' : 'Claude Code / Codex'}</span></div>
        {starter ? <ol className="research-rules">
          {starter.variants.map((variant, index) => <li key={variant.name}>
            <span>{index === 0 ? 'Baseline' : 'Challenger'}</span>
            <h3>{variant.name}</h3>
            <p>{describeLabRule(variant.draft)}</p>
          </li>)}
        </ol> : <p className="research-agent-note">Connect your agent to inspect recorded Phoenix data and propose rules for this question. Review its proposals before locking a forward round.</p>}
        <p className="research-plan-note">{starter ? 'Same market recording, order size, and execution rules for both.' : 'Your agent can draft and replay. You approve what gets locked.'}</p>
      </aside>
    </div>
  </>;
}
