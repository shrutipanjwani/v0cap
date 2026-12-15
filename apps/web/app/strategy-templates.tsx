'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import AgentEntry from './agent-entry';
import ReplayLink from './replay-link';
import replays from './prompt-replays.json';
import './strategy-templates.css';

const examples = [
  { id:'sol', title:'SOL breakout', parameter:'Limit', unit:'bps',
    prompt:'Buy SOL above its 15-minute high. Skip if CoinGecko venues differ by more than |12 bps|. Test five other limits.' },
  { id:'ema', title:'EMA crossover', parameter:'Slow EMA', unit:'bars',
    prompt:'Buy BTC when the 3-bar EMA crosses above the |7-bar EMA|. Exit on the reverse cross. Try five other slow averages.' },
  { id:'grid', title:'Price grid', parameter:'Spacing', unit:'ticks',
    prompt:'Quote both sides of BTC with three levels |2 ticks| apart. Test five other grid spacings.' },
  { id:'twap', title:'Timed entry', parameter:'Slices', unit:'',
    prompt:'Split a BTC buy into |5 slices| over 30 seconds. Compare execution costs across five other schedules.' },
  { id:'rsi', title:'RSI recovery', parameter:'RSI entry', unit:'',
    prompt:'Buy BTC when 5-bar RSI crosses above |30|. Exit above 70. Try five other entry levels.' },
] as const;

const breakout = 13;
const money = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', signDisplay:'exceptZero'});
const paper = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD',maximumFractionDigits:0});

function Prompt({ text }: {text:string}) {
  const words = text.replaceAll('|','').split(' ');
  const [before,setting] = text.split('|');
  const start = before.trim().split(' ').length;
  const end = start + setting.split(' ').length;
  return <p className="prompt-quote">{words.map((word,i) =>
    <span key={i} className={i>=start && i<end ? 'prompt-setting' : undefined}
      style={{animationDelay:i*32+'ms'}}>{word}{' '}</span>)}</p>;
}

function ReplayRows({example, dispersion}: {example:typeof examples[number]; dispersion:number}) {
  const {id, parameter, unit} = example;
  const {rows} = replays[id];
  const hypothetical = id==='sol' && dispersion!==breakout;
  const execution = id==='twap';
  const values = rows.flatMap(row=>row.points.map(point=>point[1]));
  const max = Math.max(0,...values), min = Math.min(0,...values);
  const y = (value:number) => 29 - (value-min)*26/(max-min || 1);
  return <div className="prompt-results">
    <svg className="prompt-branches" aria-hidden="true" viewBox="0 0 100 240" preserveAspectRatio="none">
      {rows.map(({setting},i)=><path key={setting} style={{animationDelay:550+i*85+'ms'}}
        d={'M0 120 C44 120 52 '+(20+i*40)+' 100 '+(20+i*40)}/>)}
    </svg>
    <div className="prompt-columns">
      <span>{parameter}</span>
      <span>{id==='sol' ? 'First entry' : execution ? 'Filled' : 'Fills'}</span>
      <span className="prompt-history">{!hypothetical && (execution ? 'Cost' : 'Equity')}</span>
      <span>{hypothetical ? 'vs. limit' : execution ? 'Shortfall' : 'Net P&L'}</span>
    </div>
    {rows.map(({setting, points, fills},i)=>{
      const [duration, amount] = points[points.length-1];
      const entered = dispersion<=setting;
      const tone = hypothetical || execution || !amount ? '' : amount>0 ? 'gain' : 'loss';
      return <div className="prompt-result" key={setting} style={{'--delay':900+i*85+'ms'} as CSSProperties}>
        <span>{setting}{unit && ' '+(setting===1 ? unit.slice(0,-1) : unit)}
          {i===0 && <small> Original</small>}</span>
        <span>{id==='sol' ? (entered ? 'Enter' : 'Skip') : execution ? fills+' / '+setting : fills}</span>
        <span className="prompt-history">
          {!hypothetical && <svg viewBox="0 0 120 32" preserveAspectRatio="none" aria-hidden="true">
            <path d={'M0 '+y(0)+'H120'} stroke="#424242" strokeDasharray="2 3"/>
            <polyline points={points.map(([at,n])=>120*at/(duration||1)+','+y(n)).join(' ')} className={tone} />
          </svg>}
        </span>
        <span className={tone}>{hypothetical ? (dispersion>setting ? '+' : '')+(dispersion-setting)+' bps'
          : execution ? '$'+amount.toFixed(3) : money.format(amount)}</span>
      </div>;
    })}
  </div>;
}

export function StrategyTemplates() {
  const panel = useRef<HTMLDivElement>(null);
  const [index,setIndex] = useState(0);
  const [auto,setAuto] = useState(false);
  const [visible,setVisible] = useState(false);
  const [dispersion,setDispersion] = useState(breakout);
  const example = examples[index];
  const {id,prompt} = example;
  const {plan} = replays[id];
  const sol = id==='sol';
  const partial = id==='twap' && replays.twap.rows.find(r=>r.fills<r.setting);
  const href = sol ? '/arena?replay=dispersion&selection=0&limits='+replays.sol.plan.limitsBps.join(',') : '/strategies?replay=btc-'+id;
  const idea = prompt.replaceAll('|','')+' Use '+paper.format(plan.notionalUsd)+' paper per strategy. '+
    'Run all six together on Phoenix and send me the private Arena link.';

  useEffect(()=>{
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const preference = () => setAuto(!motion.matches);
    preference();
    motion.addEventListener('change',preference);
    let inView = false;
    const update = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry])=>{
      inView = entry.intersectionRatio>=0.35;
      update();
    },{threshold:0.35});
    observer.observe(panel.current!);
    document.addEventListener('visibilitychange',update);
    return ()=>{
      observer.disconnect();
      document.removeEventListener('visibilitychange',update);
      motion.removeEventListener('change',preference);
    };
  },[]);

  function select(next:number) {
    setIndex(next);
    setDispersion(breakout);
  }
  const stop = () => setAuto(false);
  const running = visible && auto;
  return <section id="prompts" className="strategy-templates" aria-labelledby="templates-heading">
    <header className="prompt-intro">
      <h2 id="templates-heading">Your prompt is the strategy.</h2>
      <p>Give your agent a simple rule or a wild idea to test in private. If it holds up on paper, you decide whether to put real money behind it.</p>
    </header>
    <div ref={panel} className="prompt-lab" data-visible={visible}>
      <div className="prompt-picker" role="group" aria-label="Strategy examples">
        {examples.map(({title,id},i)=><button key={id} type="button" aria-pressed={index===i}
          onClick={()=>{stop();select(i);}}>{title}
          {index===i && running && <span onAnimationEnd={()=>select((index+1)%examples.length)}/>}
        </button>)}
        <button type="button" className="prompt-auto" aria-label="Rotate prompts" aria-pressed={auto}
          onClick={()=>{setAuto(!auto);setDispersion(breakout);}}>Auto</button>
      </div>
      <div className="prompt-stage" key={id} aria-live={auto ? 'off' : 'polite'}>
        <div className="prompt-idea">
          <div className="prompt-market">{plan.market} <span>·</span> {paper.format(plan.notionalUsd)} paper each</div>
          <Prompt text={prompt}/>
        </div>
        <ReplayRows example={example} dispersion={dispersion}/>
      </div>
      <div className="prompt-context" onFocus={stop} onPointerDown={stop}>
        {sol ? <>
          <span>{dispersion===breakout ? 'Controlled replay · 56 min' : 'What if · First signal only'}</span>
          <label>Dispersion at breakout
            <input type="range" min="0" max="25" value={dispersion} aria-valuetext={dispersion+' bps'}
              onChange={event=>{stop();setDispersion(Number(event.target.value));}}/>
            <output>{dispersion} bps</output>
          </label>
          {dispersion!==breakout && <button type="button" onClick={()=>setDispersion(breakout)}>Reset</button>}
        </> : <>
          <span>Recorded Phoenix replay · {id==='twap' ? '30 sec' : '64 sec'}</span>
          <span>{id==='twap' ? 'Lower is better.'+(partial ? ' Only '+partial.fills+' of '+partial.setting+' slices filled.' : '') :
            id==='grid' ? 'Three levels per side · Inventory capped at the paper budget' : 'One-second bars · Open positions marked at the final price'}</span>
        </>}
      </div>
    </div>
    <div id="your-agent" className="prompt-actions" onFocus={stop} onPointerDown={stop} onClickCapture={stop}>
      <AgentEntry key={id} initialIdea={idea} experiment={plan} label="Run with my agent"/>
      <ReplayLink href={href}>Try in replay</ReplayLink>
      <Link href="/strategies">Browse strategy library</Link>
    </div>
  </section>;
}
