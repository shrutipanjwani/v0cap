'use client';

import MarketLotPreview from './market-lot-preview';
import { useEffect,useRef, useState } from 'react';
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

export default function ResearchStart({ agentFirst, busy, start, market, instruments, changeMarket }: MarketSelection & {
  agentFirst: boolean;
  busy: string;
  start: (title: string, notionalUsd: number, starterId?: string, visibility?: 'public'|'private') => void;
}) {
  const instrument = instruments.find(item => item.market === market);
  const starters = marketResearchStarters(market).filter(item => item.id !== 'cross-venue-basis' || instrument?.coinGeckoId);
  const [presetId, setPresetId] = useState<string>();
  const viewOnly = !!instrument?.paperBlocker && !instrument.sharedReplay;
  const [customQuestion, setCustomQuestion] = useState<string>();
  useEffect(()=>{const idea=new URLSearchParams(location.search).get('idea');if(idea)setCustomQuestion(idea.slice(0,120));},[]);
  const defaultId = market === 'SOL-PERP' && instrument?.coinGeckoId ? 'cross-venue-basis' : 'book-depth';
  const preset = starters.find(option => option.id === presetId) ?? starters.find(option => option.id === defaultId) ?? starters[0];
  const question = customQuestion ?? preset.question;
  const [visibility,setVisibility]=useState<'private'|'public'>('private');
  const [size, setSize] = useState('25000');
  const input = useRef<HTMLTextAreaElement>(null);
  const starter = starters.find(candidate => candidate.question === question.trim());
  const suggested = customQuestion && !starter ? starters.find(candidate => candidate.id === (
    /coingecko|cross.venue|venue.*disagree/i.test(customQuestion) ? 'cross-venue-basis' :
    /breakout|range high/i.test(customQuestion) ? 'range-breakout' :
    /taker|trade flow|aggressive buy/i.test(customQuestion) ? 'taker-flow' :
    /depth|liquidity|momentum/i.test(customQuestion) ? 'book-depth' : '')) : undefined;


  return <>
    <header className="research-heading">
      <h1 id="thesis-title">{agentFirst ? 'What should your agent test?' : 'What do you want to test?'}</h1>
      {agentFirst && <p>Save the market and question to connect Claude Code or Codex to this private round.</p>}

    </header>
    <div className="research-entry">
      <form className="research-form" onSubmit={event => {
        event.preventDefault();
        if (instrument && !viewOnly && question.trim() && Number(size) > 0) start(question.trim(), Number(size), agentFirst ? undefined : starter?.id, visibility);
      }}>
        <div className="research-composer">
          <div className="research-field-title">
            <label htmlFor="research-question">Research question</label>
            <MarketPicker instruments={instruments} market={market} changeMarket={changeMarket} disabled={!!busy} />
          </div>
          <p className="market-capability" role="status">{instrument ? (instrument.sharedReplay ? 'Recorded Phoenix tape' : viewOnly ? 'View only' : '3-minute paper recording') : 'Loading instrument details…'}</p>
          {instrument?.paperBlocker && instrument.sharedReplay && <p className="market-capability">{instrument.paperBlocker}</p>}
          <textarea id="research-question" ref={input} required maxLength={120} rows={2} disabled={!!busy} value={question}
            placeholder={`When does a ${marketBase(market)} selloff turn into a buy?`} onChange={event => setCustomQuestion(event.target.value)} />
          {suggested&&!agentFirst&&<button type="button" className="agent-entry" onClick={()=>{setPresetId(suggested.id);setCustomQuestion(undefined);}}>Use the {suggested.label.toLowerCase()} starter ↗</button>}
          <details className="research-options"><summary>Choose a starting question</summary><div className="research-presets" role="group" aria-label="Starting questions">
            {starters.map(option => <button type="button" key={option.id} disabled={!!busy}
              aria-pressed={starter?.id === option.id} onClick={() => { setPresetId(option.id); setCustomQuestion(undefined); }}>{option.label}</button>)}
            <button type="button" disabled={!!busy} onClick={() => { setCustomQuestion(''); input.current?.focus(); }}>Write my own</button>
          </div></details>
        </div>
        <label id="visibility-choice" className="visibility-choice">Simulation visibility <select value={visibility} disabled={!!busy} onChange={e=>setVisibility(e.target.value==='public'?'public':'private')}>
          <option value="private">Private workspace</option><option value="public">Public Arena results</option></select></label>
        {visibility==='public'&&<p className="market-capability">Publishes variant names, market, P&amp;L and trade counts from this workspace. Rules stay owner-scoped.</p>}
        <div className="research-submit">
          <label htmlFor="research-size">Paper order size
            <span className="research-size"><span aria-hidden="true">$</span><input id="research-size" aria-label="Paper order size in USD"
              type="number" min="0.01" step="0.01" inputMode="decimal" value={size} disabled={!!busy} required onChange={event => setSize(event.target.value)} /></span>
          </label>
          <button type="submit" className="research-primary" disabled={!!busy || !question.trim() || !instrument || viewOnly}>
            {busy || (viewOnly ? 'View only' : agentFirst || !starter ? 'Continue to agent' : instrument?.sharedReplay ? 'Run first replay' : 'Record first paper round')}<span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
      {viewOnly ? <p role="status">{instrument.paperBlocker}</p> : !agentFirst && starter && <details className="research-options">
        <summary>Review the two rules</summary>
        <ol className="research-rules">{starter.variants.map(variant =>
          <li key={variant.name}><strong>{variant.name}</strong><p>{describeLabRule(variant.draft)}</p></li>)}</ol>
      </details>}
      <MarketLotPreview key={market} market={market} />
    </div>
  </>;
}
