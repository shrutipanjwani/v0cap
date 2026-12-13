'use client';

import { useEffect, useRef } from 'react';
import { labVariantRef } from '@market-reps/arena-contract';
import type { LabKind, LabReport } from '@market-reps/arena-contract';

export const labColors: Record<LabKind, string> = {
  momentum: '#f7f2e8', rebound: '#ffac7b', breakout: '#79d7b0', imbalance: '#b7a7f1', flow: '#83b9ef', 'momentum-flow': '#efcc76',
};

const comparisonColors = Object.values(labColors);

export function labSeriesColor(report: Pick<LabReport, 'series'>, index: number) {
  return report.series.some(series => series.draft.variantId)
    ? comparisonColors[index % comparisonColors.length]
    : labColors[report.series[index].draft.kind];
}

const outlineLeft = 54;
const outlineRight = 18;
const axisDollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export default function StrategyLabChart({ report, selected, index, onIndex }: {
  report: LabReport; selected: string; index: number; onIndex: (index: number) => void;
}) {
  return <ReplayCurve windows={report.windows.length} visible={report.protocol === 'strategy-lab-replay-v2'
    ? report.series.some(series => series.netPnlUsd !== null) : report.comparableWindows > 0}
    series={report.series.map((row, position) => ({ reference: labVariantRef(row.draft), values: row.cumulativeUsd, color: labSeriesColor(report, position) }))}
    selected={selected} index={index} onIndex={onIndex} label="Realized paper P&L by strategy on shared windows" />;
}

export function ReplayCurve({ series, windows, visible, selected, index, onIndex, label, endLabel }: {
  series: { reference: string; values: number[]; color: string; dashed?: boolean }[];
  windows: number;
  visible: boolean;
  selected: string;
  index: number;
  onIndex: (index: number) => void;
  label: string;
  endLabel?: string;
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
      const last = windows;
      const values = series.flatMap(row => row.values);
      const ceiling = Math.max(0, ...values);
      const floor = Math.min(0, ...values);
      const pad = Math.max(5, (ceiling - floor) * 0.12);
      const range = ceiling - floor + 2 * pad;
      const x = (point: number) => outlineLeft + point / Math.max(last, 1) * (right - outlineLeft);
      const y = (value: number) => top + (ceiling + pad - value) / range * (bottom - top);
      const theme = getComputedStyle(chart);
      ctx.font = `10px ${getComputedStyle(chart).fontFamily}`;
      ctx.strokeStyle = theme.getPropertyValue('--chart-grid').trim() || '#343833';
      ctx.fillStyle = theme.getPropertyValue('--chart-label').trim() || '#a9afa7';
      for (let level = 0; level <= 4; level++) {
        const value = ceiling + pad - range * level / 4;
        ctx.beginPath();
        ctx.moveTo(outlineLeft, y(value));
        ctx.lineTo(right, y(value));
        ctx.stroke();
        ctx.fillText(axisDollars.format(value), 0, y(value) + 3);
      }
      ctx.fillText('Start', outlineLeft, height - 7);
      const lastLabel = endLabel ?? `Window ${last}`;
      ctx.fillText(lastLabel, Math.max(outlineLeft, right - ctx.measureText(lastLabel).width), height - 7);
      if (!visible) return;
      ctx.strokeStyle = theme.getPropertyValue('--chart-cursor').trim() || '#a0a69a';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(x(index + 1), top);
      ctx.lineTo(x(index + 1), bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      const ordered = series.map(row => ({
        row, active: row.reference === selected,
      })).sort((a, b) => Number(a.active) - Number(b.active));
      for (const { row, active } of ordered) {
        ctx.globalAlpha = active ? 1 : 0.55;
        ctx.strokeStyle = row.color;
        ctx.lineWidth = active ? 2.2 : 1.3;
        ctx.setLineDash(row.dashed ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(x(0), y(0));
        row.values.forEach((value, point) => {
          ctx.lineTo(x(point + 1), y(row.values[point - 1] ?? 0));
          ctx.lineTo(x(point + 1), y(value));
        });
        ctx.stroke();
        if (active) {
          ctx.fillStyle = row.color;
          ctx.beginPath();
          ctx.arc(x(index + 1), y(row.values[index] ?? 0), 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(chart);
    let mounted = true;
    void document.fonts.ready.then(() => { if (mounted) draw(); });
    return () => { mounted = false; observer.disconnect(); };
  }, [series, windows, visible, selected, index, endLabel]);

  return <canvas ref={ref} className="lab-curve" role="img" aria-label={label}
    onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      const n = windows;
      if (n) onIndex(Math.max(0, Math.min(n - 1, Math.round((event.clientX - rect.left - outlineLeft) * n / (rect.width - outlineLeft - outlineRight)) - 1)));
    }} />;
}
