'use client';

import { useEffect, useRef } from 'react';
import type { MarketBar } from './arena-api';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

function drawChart(chart: HTMLCanvasElement, bars: MarketBar[]) {
  const { width, height } = chart.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  chart.width = Math.round(width * dpr);
  chart.height = Math.round(height * dpr);
  const ctx = chart.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  const left = 3;
  const right = width - 62;
  const top = 20;
  const bottom = height - 28;
  const prices = bars.map(bar => bar.close);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const pad = Math.max((high - low) * 0.16, 0.025);
  const range = high - low + pad * 2;
  const last = bars[bars.length - 1];
  const elapsed = last.time - bars[0].time;
  const x = (time: number) => left + (right - left) * (time - bars[0].time) / Math.max(elapsed, 1);
  const y = (price: number) => bottom - (price - low + pad) / range * (bottom - top);
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(x(bars[0].time), y(prices[0]));
    for (const bar of bars.slice(1)) ctx.lineTo(x(bar.time), y(bar.close));
  };
  ctx.font = `11px ${getComputedStyle(chart).fontFamily}`;
  ctx.fillStyle = '#bed0c7';
  ctx.strokeStyle = '#47635b';
  for (let i = 0; i < 5; i += 1) {
    const fraction = i / 4;
    const level = top + (bottom - top) * fraction;
    ctx.beginPath();
    ctx.moveTo(left, level);
    ctx.lineTo(right + 8, level);
    ctx.stroke();
    ctx.fillText(dollars.format(high + pad - range * fraction), right + 15, level + 4);
  }
  for (let i = 0; i < 4; i += 1) {
    const fraction = i / 3;
    const label = clock.format(bars[0].time + elapsed * fraction);
    ctx.fillText(label, left + (right - left - ctx.measureText(label).width) * fraction, height - 4);
  }
  const gradient = ctx.createLinearGradient(0, top, 0, bottom);
  gradient.addColorStop(0, 'rgba(250, 198, 150, .25)');
  gradient.addColorStop(1, 'rgba(250, 198, 150, .01)');
  trace();
  ctx.lineTo(right, bottom);
  ctx.lineTo(left, bottom);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();
  trace();
  ctx.strokeStyle = '#fac696';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(right, y(last.close), 4, 0, 2 * Math.PI);
  ctx.fillStyle = '#fac696';
  ctx.fill();
}

export default function MarketChart({ bars }: { bars?: MarketBar[] }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !bars || bars.length < 2) return;
    const redraw = () => drawChart(canvas, bars);
    redraw();
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    let mounted = true;
    void document.fonts.ready.then(() => { if (mounted) redraw(); });
    return () => { mounted = false; observer.disconnect(); };
  }, [bars]);

  const first = bars?.[0];
  const last = bars?.at(-1);
  const label = first && last
    ? `Phoenix minute closes from ${dollars.format(first.close)} at ${clock.format(first.time)} UTC to ${dollars.format(last.close)} at ${clock.format(last.time)} UTC.`
    : 'Phoenix minute close chart';

  return <div className="chart-wrap"><canvas ref={ref} id="chart" role="img" aria-label={label} /></div>;
}
