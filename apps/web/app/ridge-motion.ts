import { useLayoutEffect, useRef } from 'react';
import type { ArenaSimulation } from '@market-reps/arena-contract';
export const width = 1000,
  height = 300;
type Point = { x: number; y: number };
export type Inspection = { id: string; sample: number | null };

function tangent(points: Point[], i: number) {
  const before = points[i].y - (points[i - 1]?.y ?? points[i].y);
  const after = (points[i + 1]?.y ?? points[i].y) - points[i].y;
  if (i === 0) return after;
  if (i === points.length - 1) return before;
  return before * after > 0 ? (2 * before * after) / (before + after) : 0;
}

function curvePath(points: Point[]) {
  if (!points.length) return '';
  const n = (value: number) => value.toFixed(2);
  let path = `M${n(points[0].x)},${n(points[0].y)}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      dx = (b.x - a.x) / 3;
    path += ` C${n(a.x + dx)},${n(a.y + tangent(points, i - 1) / 3)} ${n(b.x - dx)},${n(b.y - tangent(points, i) / 3)} ${n(b.x)},${n(b.y)}`;
  }
  return path;
}

export function project(rows: ArenaSimulation[]) {
  let scale = 0;
  for (const run of rows) for (const value of run.curve) scale = Math.max(scale, Math.abs(value));
  const layers = rows.map((run, index) => {
    const depth = rows.length === 1 ? 0.5 : index / (rows.length - 1);
    const start = -12 + 56 * depth,
      end = 810 + 88 * depth,
      base = 82 + 112 * depth;
    const points = run.curve.map((value, i) => ({
      x: run.curve.length === 1 ? end : start + ((end - start) * i) / (run.curve.length - 1),
      y: base - (68 * value) / (scale || 1),
    }));
    const last = points.at(-1) ?? { x: end, y: base };
    const path = curvePath(points);
    return { run, points, path, last, start, end, base, depth, floor: 230 + 63 * depth, scale, labelY: last.y };
  });
  if (layers.length <= 4) {
    const ordered = [...layers].sort((a, b) => a.last.y - b.last.y);
    let next = 23;
    for (const layer of ordered) {
      layer.labelY = Math.max(next, layer.last.y);
      next = layer.labelY + 46;
    }
    next = height - 23;
    for (const layer of ordered.reverse()) {
      layer.labelY = Math.min(next, layer.labelY);
      next = layer.labelY - 46;
    }
  }
  return layers;
}

type Layer = ReturnType<typeof project>[number];
type Frame = {
  target: Layer;
  points: Point[];
  origin: Point[] | null;
  started: number;
  sx: number;
  dx: number;
  dy: number;
  group: SVGGElement;
  area: SVGPathElement;
  line: SVGPathElement;
  drop: SVGPathElement;
  dot: SVGCircleElement;
  leader: SVGPathElement | null;
};

function atFraction(points: Point[], fraction: number) {
  const index = fraction * (points.length - 1);
  const i = Math.floor(index),
    t = index - i,
    a = points[i],
    b = points[Math.ceil(index)];
  if (t === 0) return a;
  const u = 1 - t;
  return {
    x: a.x + (b.x - a.x) * t,
    y:
      u * u * u * a.y +
      3 * u * u * t * (a.y + tangent(points, i) / 3) +
      3 * u * t * t * (b.y - tangent(points, i + 1) / 3) +
      t * t * t * b.y,
  };
}

function drawGeometry(frame: Frame, now: number, reduce: boolean) {
  const { target, origin } = frame;
  if (!origin) return;
  const t = reduce ? 1 : Math.min(1, (now - frame.started) / 560);
  const blend = t * t * (3 - 2 * t);
  frame.points =
    t === 1
      ? target.points
      : target.points.map((p, i) => ({
          x: origin[i].x + (p.x - origin[i].x) * blend,
          y: origin[i].y + (p.y - origin[i].y) * blend,
        }));
  const path = t === 1 ? target.path : curvePath(frame.points);
  const last = frame.points.at(-1) ?? target.last;
  frame.line.setAttribute('d', path || `M${target.start},${target.base} H${target.end}`);
  frame.area.setAttribute(
    'd',
    frame.points.length > 1 ? `${path} L${target.end},${target.floor} L${target.start},${target.floor - 8} Z` : '',
  );
  frame.dot.setAttribute('cx', String(last.x));
  frame.dot.setAttribute('cy', String(last.y));
  frame.drop.setAttribute('d', `M${last.x},${last.y} V${target.floor}`);
  frame.leader?.setAttribute('d', `M${last.x},${last.y} H${last.x + 12} L982,${target.labelY} H1050`);
  if (t === 1) frame.origin = null;
}

export function useRidgeMotion(layers: Layer[], active: string | undefined, inspection: Inspection | null) {
  const stage = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, Frame>());
  const cursor = useRef<{ id: string; fraction: number } | null>(null);
  const elements = useRef<{ axis: SVGGElement | null; marker: SVGCircleElement | null; tooltip: HTMLElement | null }>({
    axis: null,
    marker: null,
    tooltip: null,
  });
  const paint = useRef<(() => void) | null>(null);
  const focus = useRef({ active, inspection });

  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) return;
    const next = new Map<string, Frame>();
    const groups = root.querySelectorAll<SVGGElement>('.ridge-layer');
    for (const [i, target] of layers.entries()) {
      const id = target.run.id,
        prior = frames.current.get(id),
        group = groups[i];
      const changed = prior && prior.target.path !== target.path;
      const origin =
        changed && prior.points.length && target.points.length
          ? target.points.map((_, j) =>
              atFraction(prior.points, target.points.length === 1 ? 1 : j / (target.points.length - 1)),
            )
          : null;
      next.set(id, {
        target,
        group,
        area: group.querySelector('.ridge-area')!,
        line: group.querySelector('.ridge-line')!,
        drop: group.querySelector('.ridge-drop')!,
        dot: group.querySelector('circle')!,
        leader: group.querySelector('.ridge-leader'),
        origin: changed ? origin : (prior?.origin ?? null),
        started: changed ? performance.now() : (prior?.started ?? 0),
        points: origin ?? (!changed && prior?.origin ? prior.points : target.points),
        sx: prior?.sx ?? 1,
        dx: prior?.dx ?? 0,
        dy: prior?.dy ?? 0,
      });
    }
    frames.current = next;
    paint.current?.();
  }, [layers]);

  useLayoutEffect(() => {
    const root = stage.current;
    if (root)
      elements.current = {
        axis: root.querySelector('.ridge-axis'),
        marker: root.querySelector('.ridge-marker'),
        tooltip: root.querySelector('.ridge-tooltip'),
      };
    focus.current = { active, inspection };
    paint.current?.();
  }, [active, inspection, layers]);

  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    let visible = true,
      raf = 0,
      elapsed = 0,
      previous = 0;
    function render(now: number) {
      const wave = reduce.matches ? 0 : Math.sin(elapsed / 4000);
      const lift = reduce.matches ? 0 : Math.sin(elapsed / 4000 + 0.65);
      for (const frame of frames.current.values()) {
        drawGeometry(frame, now, reduce.matches);
        const depth = frame.target.depth;
        frame.sx = 1 + wave * (0.008 + 0.024 * depth);
        frame.dx = wave * (depth - 0.45) * 38;
        frame.dy = lift * (depth - 0.45) * 18;
        frame.group.setAttribute('transform', `matrix(${frame.sx} 0 0 1 ${frame.dx} ${frame.dy})`);
      }
      const { active, inspection } = focus.current;
      const frame = active && frames.current.get(active);
      if (!frame) return;
      const { axis, marker, tooltip } = elements.current;
      axis?.setAttribute('transform', frame.group.getAttribute('transform')!);
      if (!inspection || inspection.id !== active) return;
      const index =
        inspection.sample === null ? frame.points.length - 1 : Math.min(inspection.sample, frame.points.length - 1);
      const hover = cursor.current;
      const point =
        inspection.sample !== null && hover?.id === active && frame.points.length
          ? atFraction(frame.points, hover.fraction)
          : (frame.points[index] ?? frame.target.last);
      const x = point.x * frame.sx + frame.dx,
        y = point.y + frame.dy;
      marker?.setAttribute('cx', String(x));
      marker?.setAttribute('cy', String(y));
      if (!tooltip) return;
      tooltip.style.left = `clamp(0px, calc(${(100 * x) / width}% - var(--tip-width) / 2), calc(100% - var(--tip-width)))`;
      tooltip.style.top = y < height / 2 ? `calc(${(100 * y) / height}% + 10px)` : 'auto';
      tooltip.style.bottom = y < height / 2 ? 'auto' : `calc(${100 * (1 - y / height)}% + 10px)`;
    }
    function tick(now: number) {
      raf = 0;
      if (previous) elapsed += Math.min(64, now - previous);
      previous = now;
      render(now);
      if (visible && !document.hidden && !reduce.matches) raf = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(raf);
      previous = 0;
      render(performance.now());
      if (visible && !document.hidden && !reduce.matches) raf = requestAnimationFrame(tick);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    observer.observe(root);
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', sync);
    paint.current = () => render(performance.now());
    sync();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      reduce.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
      paint.current = null;
    };
  }, []);

  function hit(clientX: number, clientY: number): Inspection | null {
    const rect = stage.current?.querySelector('svg')?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return null;
    const x = ((clientX - rect.left) * width) / rect.width,
      y = ((clientY - rect.top) * height) / rect.height;
    let distance = 18,
      nearest: Inspection | null = null;
    for (const { target, points, dx, dy, sx } of frames.current.values()) {
      const start = points[0]?.x ?? target.start,
        end = points.at(-1)?.x ?? target.end;
      const fraction = Math.min(1, Math.max(0, ((x - dx) / sx - start) / (end - start || 1)));
      const point = points.length
        ? atFraction(points, fraction)
        : { x: start + fraction * (end - start), y: target.base };
      const pixels = Math.hypot(
        ((point.x * sx + dx - x) * rect.width) / width,
        ((point.y + dy - y) * rect.height) / height,
      );
      if (pixels <= distance) {
        distance = pixels;
        cursor.current = { id: target.run.id, fraction };
        nearest = { id: target.run.id, sample: points.length ? Math.round(fraction * (points.length - 1)) : null };
      }
    }
    if (!nearest) cursor.current = null;
    if (nearest && window.matchMedia('(prefers-reduced-motion: reduce)').matches) paint.current?.();
    return nearest;
  }
  return { stage, hit };
}
