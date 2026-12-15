import type { Field } from './hero-field';

const spotlight = 2000;
export const duration = 4 * spotlight;
const hold = 1600;
export const fadeOut = 380;
export const labelFade = 155;
export const cycle = duration + hold;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
export const progress = (time: number) => clamp(time / duration);
// Open and finish on the leader. Rotate through the other rows across laps.
export function autoFocus(time: number, count: number, lap: number) {
  const slot = Math.floor(time / spotlight);
  if (slot === 0 || time >= duration || count <= 1) return 0;
  if (count === 2) return slot % 2;
  return 1 + (3 * lap + slot - 1) % (count - 1);
}

export function spotlightOpacity(time: number) {
  const phase = time % spotlight;
  return Math.min(1, phase / labelFade, time < duration ? (spotlight - phase) / labelFade : 1);
}

type Vertex = { x: number; y: number };
type Tip = Vertex & { value: number; alpha: number };
export type Scene = ReturnType<typeof createScene>;

// Choose evenly spaced labels around zero in the same units as the lane samples.
function scaleFor(field: Field) {
  const range = Math.max(.01, field.high - field.low);
  const unit = 10 ** Math.floor(Math.log10(range / 4));
  const step = Math.max(.01, unit * [1, 2, 2.5, 5, 10].find(n => n * unit >= range / 4)!);
  const first = Math.floor(field.low / step);
  const last = Math.ceil(field.high / step);
  const labels = [];
  const format = new Intl.NumberFormat('en-US', {
    style: field.returns ? 'decimal' : 'currency',
    currency: 'USD', signDisplay: 'exceptZero', minimumFractionDigits: 0, maximumFractionDigits: 3,
  });
  for (let i = first; i <= last; i++) {
    const value = i * step;
    labels.push({ value, text: format.format(value) + (field.returns ? '%' : '') });
  }
  return { high: last * step, span: Math.max(1, last - first) * step, labels };
}

export function createScene(canvas: HTMLCanvasElement, field: Field) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const ratio = Math.min(2, window.devicePixelRatio, 3200 / Math.max(w, 1));
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(ratio, ratio);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const { lanes } = field;
  const { high, span, labels } = scaleFor(field);
  ctx.font = (w < 680 ? '10' : '12') + 'px "DM Sans Variable", sans-serif';
  ctx.textBaseline = 'middle';
  const gutter = Math.max(...labels.map(label => ctx.measureText(label.text).width)) + 12;
  const plotWidth = w - gutter - Math.min(70, .045 * w);
  const fade = ctx.createLinearGradient(0, 0, w, 0);
  fade.addColorStop(0, 'black');
  fade.addColorStop(.22, 'transparent');
  // Perspective projection. Distance shrinks both the time axis and the
  // return scale. Each tick joins the same value across all lane depths.
  function project(t: number, depth: number, value: number): Vertex {
    const scale = 1 / (1 + .46 * depth);
    return {
      x: plotWidth * (1 - .105 * depth - (1 - t) * (1.04 + .36 * depth) * scale),
      y: h * (.49 + (.04 - .48 * depth + .07 * (1 - t) +
        .38 * (high - value) / span) * scale),
    };
  }
  // Build the end plane once per resize or standings change.
  const rail = new Path2D();
  const zero = new Path2D();
  const ticks = labels.map(({ value, text }) => {
    const back = project(1, 1, value);
    const front = project(1, 0, value);
    const line = value === 0 ? zero : rail;
    line.moveTo(back.x, back.y);
    line.lineTo(front.x, front.y);
    return { ...front, value, text };
  });
  rail.moveTo(plotWidth, ticks[0].y);
  rail.lineTo(plotWidth, ticks[ticks.length - 1].y);

  function drawScale() {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#ffffff35';
    ctx.stroke(rail);
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = '#ffffff70';
    ctx.stroke(zero);
    for (const tick of ticks) {
      ctx.fillStyle = tick.value === 0 ? '#d3d3d6' : '#99999e';
      ctx.fillText(tick.text, tick.x + 9, tick.y);
    }
    ctx.restore();
  }

  const depthOf = (i: number) => lanes.length === 1 ? 0 : 1 - i / (lanes.length - 1);
  // Fade through the same recorded field at the lap boundary. The new tips
  // sweep this outline away, so the chart never blanks or doubles its lines.
  const outline = new Path2D();
  lanes.forEach(({points}, i) => {
    const depth = depthOf(i);
    points.forEach((value, n) => {
      const p = project(n / Math.max(1, points.length - 1), depth, value);
      if (n === 0) outline.moveTo(p.x, p.y);
      else outline.lineTo(p.x, p.y);
    });
  });
  const paths: Vertex[][] = [];
  function nearest(x: number, y: number) {
    let best = 18, index = -1;
    for (const [i, vertices] of paths.entries()) {
      for (const p of vertices) {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < best) { best = d; index = i; }
      }
    }
    return index;
  }

  function draw(time: number, focus: number, moving: boolean) {
    ctx.clearRect(0, 0, w, h);
    drawScale();
    const exit = moving ? clamp((cycle - time) / fadeOut) : 1;
    paths.length = 0;
    let tip: Tip | undefined;
    const heads: Tip[] = [];
    const play = progress(time);
    const intro = clamp(1 - time / spotlight);
    if (moving && (intro || exit < 1)) {
      ctx.globalAlpha = .38 * (intro || 1 - exit);
      ctx.lineWidth = 1.1;
      const front = (1 - intro) * w;
      const sweep = ctx.createLinearGradient(front - .12 * w, 0, front + .18 * w, 0);
      sweep.addColorStop(0, 'transparent');
      sweep.addColorStop(1, '#c4c7ce');
      ctx.strokeStyle = intro ? sweep : '#c4c7ce';
      ctx.stroke(outline);
    }
    for (const [i, lane] of lanes.entries()) {
      const depth = depthOf(i);
      const delay = lanes.length > 1 ? (1 - depth) * .14 : 0;
      const fraction = clamp((play - delay) / (1 - delay));
      const alpha = exit * (moving ? clamp((play - delay) * 32) : 1);
      if (alpha <= 0) continue;
      const { points } = lane;
      const cursor = fraction * (points.length - 1);
      const end = Math.floor(cursor);
      const now = points[end], next = points[end + 1];
      const value = next == null ? now : now + (next - now) * (cursor - end);
      // Expand the first samples into view, then pull the camera back.
      const remaining = 1 - fraction;
      const scale = 1 + .8 * (remaining + remaining ** 2 + remaining ** 3 + remaining ** 4);
      const at = (n: number) => n / Math.max(1, points.length - 1) * scale;
      const head = project(fraction * scale, depth, value);
      const vertices: Vertex[] = [];
      paths[i] = vertices;
      const line = new Path2D();
      const active = i === focus;
      const winner = i === 0 && now > 0;
      const curtain = active || winner ? new Path2D() : null;
      for (let n = 0; n <= end; n++) {
        const p = project(at(n), depth, points[n]);
        vertices.push(p);
        line.lineTo(p.x, p.y);
        curtain?.lineTo(p.x, p.y);
      }
      line.lineTo(head.x, head.y);
      curtain?.lineTo(head.x, head.y);
      vertices.push(head);
      if (curtain) {
        curtain.lineTo(head.x, h);
        curtain.lineTo(vertices[0].x, h);
        curtain.closePath();
        const tone = winner ? '116,243,175' : '230,233,241';
        const shade = ctx.createLinearGradient(0, head.y - .04*h, 0, head.y + .13*h);
        shade.addColorStop(0, 'rgba(' + tone + ',.21)');
        shade.addColorStop(1, 'rgba(' + tone + ',0)');
        ctx.globalAlpha = alpha;
        ctx.fillStyle = shade;
        ctx.fill(curtain);
      }
      ctx.globalAlpha = alpha * (active || winner ? 1 : .42 + .26 * depth);
      ctx.strokeStyle = winner ? '#77f0ae' : active ? '#fff' : '#c4c7ce';
      ctx.lineWidth = active ? 2 : winner ? 1.7 : 1.1;
      ctx.stroke(line);
      heads.push({ ...head, value: now, alpha });
      if (active) tip = heads[i];
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    for (const [i, p] of heads.entries()) {
      const active = focus === i;
      const color = i === 0 && p.value > 0 ? '#77f0ae' : '#ffffff';
      ctx.globalAlpha = p.alpha * (active ? 1 : .6);
      if (active) {
        const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 20);
        glow.addColorStop(0, color + '80');
        glow.addColorStop(1, color + '00');
        ctx.fillStyle = glow;
        ctx.fillRect(p.x - 20, p.y - 20, 40, 40);
      }
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, active ? 4 : 2, 0, Math.PI * 2);
      ctx.fill();
    }
    return tip;
  }
  return { draw, nearest, plotWidth };
}
