'use client';

import { useEffect, useRef } from 'react';
import type { LabKind, LabReport } from '@market-reps/arena-contract';

export const labColors: Record<LabKind, string> = {
  momentum: '#f7f2e8', rebound: '#ffac7b', breakout: '#79d7b0', imbalance: '#b7a7f1', flow: '#83b9ef', 'momentum-flow': '#efcc76',
};

const outlineLeft = 54;
const outlineRight = 18;
const axisDollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export default function StrategyLabChart({ report, selected, index, onIndex }: {
  report: LabReport; selected: LabKind; index: number; onIndex: (index: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const chart = ref.current;
    if (!chart) return;
    const draw = () => {
      const { width, height } = chart.getBoundingClientRect();
      if (!width || !height) return;
      const dpr = window.devicePixelRatio || 1;
      chart.width = Math.round(width * dpr);
      chart.height = Math.round(height * dpr);
      const ctx = chart.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      const right = width - outlineRight;
      const top = 14;
      const bottom = height - 30;
      const last = report.windows.length;
      const values = report.series.flatMap(series => series.cumulativeUsd);
      const ceiling = Math.max(0, ...values);
      const floor = Math.min(0, ...values);
      const pad = Math.max(5, (ceiling - floor) * 0.12);
      const range = ceiling - floor + 2 * pad;
      const x = (point: number) => outlineLeft + point / Math.max(last, 1) * (right - outlineLeft);
      const y = (value: number) => top + (ceiling + pad - value) / range * (bottom - top);
      ctx.font = '10px ui-monospace, monospace';
      ctx.strokeStyle = '#343833';
      ctx.fillStyle = '#a9afa7';
      for (let level = 0; level <= 4; level++) {
        const value = ceiling + pad - range * level / 4;
        ctx.beginPath();
        ctx.moveTo(outlineLeft, y(value));
        ctx.lineTo(right, y(value));
        ctx.stroke();
        ctx.fillText(axisDollars.format(value), 0, y(value) + 3);
      }
      ctx.fillText('Start', outlineLeft, height - 7);
      ctx.fillText(`Window ${last}`, Math.max(outlineLeft, right - 62), height - 7);
      if (!report.comparableWindows) return;
      ctx.strokeStyle = '#a0a69a';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(x(index + 1), top);
      ctx.lineTo(x(index + 1), bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      const ordered = [...report.series].sort((a, b) => Number(a.draft.kind === selected) - Number(b.draft.kind === selected));
      for (const series of ordered) {
        const active = series.draft.kind === selected;
        ctx.globalAlpha = active ? 1 : 0.55;
        ctx.strokeStyle = labColors[series.draft.kind];
        ctx.lineWidth = active ? 2.2 : 1.3;
        ctx.beginPath();
        ctx.moveTo(x(0), y(0));
        series.cumulativeUsd.forEach((value, point) => {
          ctx.lineTo(x(point + 1), y(series.cumulativeUsd[point - 1] ?? 0));
          ctx.lineTo(x(point + 1), y(value));
        });
        ctx.stroke();
        if (active) {
          ctx.fillStyle = labColors[selected];
          ctx.beginPath();
          ctx.arc(x(index + 1), y(series.cumulativeUsd[index] ?? 0), 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(chart);
    return () => observer.disconnect();
  }, [report, selected, index]);

  return <canvas ref={ref} className="lab-curve" role="img" aria-label="Realized paper P&L by strategy on shared windows"
    onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      const n = report.windows.length;
      if (n) onIndex(Math.max(0, Math.min(n - 1, Math.round((event.clientX - rect.left - outlineLeft) * n / (rect.width - outlineLeft - outlineRight)) - 1)));
    }} />;
}
