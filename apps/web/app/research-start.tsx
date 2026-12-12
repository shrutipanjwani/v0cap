'use client';

import { useRef, useState } from 'react';
import { describeLabRule, marketBase, marketResearchStarters } from '@market-reps/arena-contract';
import type { ArenaInstrument, ArenaMarket } from '@market-reps/arena-contract';

type MarketSelection = {
  market: ArenaMarket;
  instruments: ArenaInstrument[];
  changeMarket: (market: ArenaMarket) => void;
};

export function MarketPicker({ market, instruments, changeMarket, disabled }: MarketSelection & { disabled: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = instruments.filter(item => [item.market, item.name, item.assetClass, ...item.aliases].some(text => text.toLowerCase().includes(needle)));
  return <>
    <button type="button" className="market-trigger" disabled={disabled || !instruments.length} aria-haspopup="dialog"
      onClick={() => { setQuery(''); dialog.current?.showModal(); }}>{market} ▾</button>
    <dialog className="market-dialog" ref={dialog} aria-label="Phoenix instruments"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); dialog.current?.close(); } }}>
      <div className="market-title"><strong>Phoenix instruments · {instruments.length}</strong><button type="button" onClick={() => dialog.current?.close()}>Close</button></div>
      <input autoFocus type="search" aria-label="Search instruments" placeholder="Search symbol, name or asset class" value={query} onChange={e => setQuery(e.target.value)} />
      <div className="market-results">{matches.map(item => <button type="button" key={item.market} aria-pressed={item.market === market}
        onClick={() => { dialog.current?.close(); changeMarket(item.market); }}>
        <span><strong>{item.market}</strong><small>{item.name}</small></span>
        <small>{item.sharedReplay ? 'Replay available' : item.paperBlocker ? 'View only' : 'Paper recording'}</small>
      </button>)}{!matches.length && <p>No matching instrument.</p>}</div>
    </dialog>
  </>;
}

export default function ResearchStart({ busy, start, market, instruments, changeMarket }: MarketSelection & {
  busy: string;
  start: (title: string, notionalUsd: number, starterId?: string) => void;
}) {
  const instrument = instruments.find(item => item.market === market);
  const starters = marketResearchStarters(market).filter(item => item.id !== 'cross-venue-basis' || instrument?.coinGeckoId);
  const [presetId, setPresetId] = useState<string>();
  const viewOnly = !!instrument?.paperBlocker && !instrument.sharedReplay;
  const [customQuestion, setCustomQuestion] = useState<string>();
  const defaultId = market === 'SOL-PERP' && instrument?.coinGeckoId ? 'cross-venue-basis' : 'book-depth';
  const preset = starters.find(option => option.id === presetId) ?? starters.find(option => option.id === defaultId) ?? starters[0];
  const question = customQuestion ?? preset.question;
  const [size, setSize] = useState('25000');
  const input = useRef<HTMLTextAreaElement>(null);
  const starter = starters.find(candidate => candidate.question === question.trim());

  return <>
    <header className="research-heading">
      <h1 id="thesis-title">What do you want to test?</h1>
      <p>Take a trading idea from a question to a replay you can inspect.</p>
    </header>
    <div className="research-grid">
      <form className="research-form" onSubmit={event => {
        event.preventDefault();
        if (instrument && !viewOnly && question.trim() && Number(size) > 0) start(question.trim(), Number(size), starter?.id);
      }}>
        <div className="research-composer">
          <div className="research-field-title">
            <label htmlFor="research-question">Research question</label>
            <MarketPicker instruments={instruments} market={market} changeMarket={changeMarket} disabled={!!busy} />
          </div>
          <p className="market-capability" role="status">{instrument ? [instrument.assetClass, instrument.sharedReplay ? 'Shared tape available' : 'No shared tape',
            instrument.coinGeckoId ? 'CoinGecko derivatives mapped' : 'Phoenix signals only'].join(' · ') : 'Loading instrument details…'}</p>
          {instrument?.paperBlocker && instrument.sharedReplay && <p className="market-capability">{instrument.paperBlocker}</p>}
          <textarea id="research-question" ref={input} required maxLength={120} rows={2} disabled={!!busy} value={question}
            placeholder={`When does a ${marketBase(market)} selloff turn into a buy?`} onChange={event => setCustomQuestion(event.target.value)} />
          <div className="research-presets" role="group" aria-label="Starting questions">
            {starters.map(option => <button type="button" key={option.id} disabled={!!busy}
              aria-pressed={starter?.id === option.id} onClick={() => { setPresetId(option.id); setCustomQuestion(undefined); }}>{option.label}</button>)}
            <button type="button" disabled={!!busy} onClick={() => { setCustomQuestion(''); input.current?.focus(); }}>Write my own</button>
          </div>
        </div>
        <div className="research-submit">
          <label htmlFor="research-size">Paper order size
            <span className="research-size"><span aria-hidden="true">$</span><input id="research-size" aria-label="Paper order size in USD"
              type="number" min="0.01" step="0.01" inputMode="decimal" value={size} disabled={!!busy} required onChange={event => setSize(event.target.value)} /></span>
          </label>
          <button type="submit" className="research-primary" disabled={!!busy || !question.trim() || !instrument || viewOnly}>
            {busy || (viewOnly ? 'View only' : !starter ? 'Continue to agent' : instrument?.sharedReplay ? 'Run first replay' : 'Record first paper round')}<span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
      {viewOnly ? <aside className="research-plan" aria-label="Recording availability">
        <div className="research-plan-title"><h2>Recording unavailable</h2></div>
        <p className="research-agent-note">{instrument.paperBlocker}</p>
        <p className="research-plan-note">Select another Phoenix instrument to run a paper strategy.</p>
      </aside> : <aside className="research-plan" aria-label="Replay plan">
        <div className="research-plan-title"><h2>{starter ? 'Rules to compare' : 'Your agent'}</h2>
          <span>{starter ? (instrument?.sharedReplay ? 'Recorded replay' : 'Fresh paper round') : 'Claude Code / Codex'}</span></div>
        {starter ? <ol className="research-rules">
          {starter.variants.map((variant, index) => <li key={variant.name}>
            <span>{index === 0 ? 'Baseline' : 'Challenger'}</span>
            <h3>{variant.name}</h3>
            <p>{describeLabRule(variant.draft)}</p>
          </li>)}
        </ol> : <p className="research-agent-note">Connect your agent to inspect recorded Phoenix data and propose rules for this question. Review its proposals before locking a forward round.</p>}
        <p className="research-plan-note">{starter ? (instrument?.sharedReplay ? 'Both rules use the same recorded Phoenix market and order size.' : 'Lock both rules before collecting 3 minutes of fresh Phoenix data. Orders are simulated with a 1s book cutoff.') : 'Your agent can draft and replay. You approve what gets locked.'}</p>
      </aside>}
    </div>
  </>;
}
