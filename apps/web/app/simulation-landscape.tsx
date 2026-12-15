'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type { ArenaSimulation } from '@market-reps/arena-contract';
import { heroField, type Field } from './hero-field';
import { autoFocus, createScene, cycle, duration, fadeOut, labelFade, spotlightOpacity, type Scene } from './hero-scene';
import { money, percent } from './arena-equity';

export const activeRun = (r: ArenaSimulation) => ['Running', 'running', 'Recording', 'Awaiting book'].includes(r.status);
export const paperUsd = new Intl.NumberFormat('en-US', { style:'currency', currency:'USD' });

export default function SimulationLandscape({rows,feedStatus}:{
  rows:ArenaSimulation[];feedStatus:'ready'|'loading'|'unavailable'|'recorded';
}) {
  const recorded = feedStatus === 'recorded';
  const latest = useMemo(() => heroField(rows, recorded), [rows, recorded]);
  if (!latest.lanes.length) return <p className="run-plot-empty">Awaiting a scored paper simulation.</p>;
  return <Race latest={latest} recorded={recorded} offline={feedStatus === 'unavailable'} />;
}

function Race({ latest, recorded, offline }: { latest: Field; recorded: boolean; offline: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const badge = useRef<HTMLDivElement>(null);
  const metric = useRef<HTMLElement>(null);
  const scene = useRef<Scene | null>(null);
  const time = useRef(0);
  const lap = useRef(0);
  const pending = useRef(latest);
  const manual = useRef<number | null>(null);
  const [field, setField] = useState(latest);
  const [focus, setFocus] = useState(0);
  const [paused, setPaused] = useState(false);
  const redraw = useRef<() => void>(() => {});
  const { lanes, returns } = field;
  const { run } = lanes[focus] ?? lanes[0];
  // A display preview, scoped to public research runs. Keep the same identities
  // when the leaderboard changes. Real score-only publications have no curve.
  const [previewIds] = useState(() => new Set(latest.lanes
    .filter(lane => lane.run.agent?.name === 'v0cap Research' && !lane.run.fork)
    .filter((_, index) => index === 1 || index === 3)
    .map(lane => lane.run.id)));
  const masked = previewIds.has(run.id);
  const format = returns ? percent : money;
  const metricName = returns ? 'Paper return' : 'Realized paper P&L';
  const href = recorded ? '/arena?replay=recorded-sol' : '/arena?simulation=' + encodeURIComponent(run.id);

  // Keep each lap immutable while the live feed delivers new standings.
  useEffect(() => { pending.current = latest; }, [latest]);
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    function reduce() {
      if (preference.matches) {
        time.current = duration;
        setPaused(true);
      }
    }
    reduce();
    preference.addEventListener('change', reduce);
    return () => preference.removeEventListener('change', reduce);
  }, []);

  useEffect(() => {
    const element = canvas.current!;
    const label = badge.current!;
    let raf = 0, previous = 0, visible = false, selected = -1;
    function draw() {
      const index = manual.current ?? autoFocus(time.current, lanes.length, lap.current);
      if (index !== selected) {
        selected = index;
        setFocus(index);
      }
      const tip = scene.current?.draw(time.current, index, !paused);
      const rotating = !paused && manual.current == null && lanes.length > 1;
      label.style.opacity = String((tip?.alpha ?? 0) * (rotating ? spotlightOpacity(time.current) : 1));
      label.dataset.leader = String(index === 0 && time.current >= duration && lanes.length > 1 && lanes[0].score > lanes[1].score);
      if (!tip) return;
      const text = format(tip.value);
      if (metric.current!.textContent !== text) metric.current!.textContent = text;
      metric.current!.dataset.positive = String(tip.value > 0);
      // Place the tag on the open side of the moving point, within the canvas.
      label.style.setProperty('--head-x', tip.x + 'px');
      label.style.setProperty('--head-y', tip.y + 'px');
    }
    function tick(timestamp: number) {
      raf = 0;
      const before = time.current;
      if (previous) time.current += Math.min(100, timestamp - previous);
      previous = timestamp;
      if (time.current >= cycle) {
        time.current = 0;
        lap.current++;
        manual.current = null;
        if (field !== pending.current) {
          setField(pending.current);
          setFocus(0);
          return;
        }
      }
      // Let the leader fade in fully before skipping idle frames.
      if (before < duration + labelFade || time.current < duration || time.current >= cycle - fadeOut ||
          selected !== (manual.current ?? 0)) draw();
      raf = requestAnimationFrame(tick);
    }
    function sync() {
      if (raf) cancelAnimationFrame(raf);
      previous = 0;
      if (visible && !document.hidden && !paused) raf = requestAnimationFrame(tick);
    }
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    visibility.observe(element);
    document.addEventListener('visibilitychange', sync);
    redraw.current = draw;
    const resize = new ResizeObserver(() => {
      scene.current = createScene(element, field);
      label.style.setProperty('--plot-width', scene.current.plotWidth + 'px');
      draw();
    });
    resize.observe(element);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', sync);
      visibility.disconnect();
      resize.disconnect();
    };
  }, [field, lanes, format, paused]);

  function choose(index: number | null) {
    if (manual.current === index) return;
    manual.current = index;
    if (paused) redraw.current();
  }
  function toggle() {
    if (paused) {
      manual.current = null;
      if (time.current >= duration) time.current = 0;
    } else {
      time.current = Math.min(time.current, duration);
    }
    setPaused(!paused);
  }
  return <section className="landscape hero-race" aria-label="Strategy replay">
    <header>
      <h2>Strategy arena</h2>
      <span className="race-description" title="Paper performance by observed sample. Periods without a price are skipped.">{offline ? 'Feed disconnected' : recorded ? 'Recorded round' : 'Paper replay'}</span>
      <button className="race-motion" aria-pressed={paused} type="button" onClick={toggle}>{paused ? 'Resume motion' : 'Pause motion'}</button>
    </header>
    <div className="race-stage" onPointerLeave={() => choose(null)}>
      <canvas ref={canvas} tabIndex={0} role="group" aria-label={metricName + ' by strategy. Showing ' + lanes.length + ' of ' + field.count + '. Use arrow keys to explore, space to pause or resume.'}
        onKeyDown={event => {
          if (event.key === ' ') {
            event.preventDefault();
            toggle();
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            choose((focus + lanes.length + (event.key === 'ArrowRight' ? 1 : -1)) % lanes.length);
          }
        }}
        onPointerDown={event => {
          const index = scene.current?.nearest(event.nativeEvent.offsetX, event.nativeEvent.offsetY) ?? -1;
          if (index >= 0) choose(index);
        }}
        onPointerMove={e => {
          if (e.pointerType !== 'mouse') return;
          const index = scene.current?.nearest(e.nativeEvent.offsetX, e.nativeEvent.offsetY) ?? -1;
          choose(index < 0 ? null : index);
        }} />
      <div ref={badge} className="race-tag" title={masked ? 'Privacy preview using a public v0cap Research simulation' : undefined}>
        <small>Leader</small>
        {masked ? <span className="race-private" key={run.id} aria-label="Private display preview">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35">
            <rect x="2.7" y="7" width="10.6" height="7.5" rx="1.5"/><path d="M5 7V4.75a3 3 0 0 1 6 0V7"/>
          </svg>Private
        </span> : <Link href={href} onFocus={() => choose(focus)} onBlur={() => choose(null)}>
          <span key={run.id}>{run.label}</span>
        </Link>}
        <strong ref={metric} />
      </div>
    </div>
  </section>;
}
