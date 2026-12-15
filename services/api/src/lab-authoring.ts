import { labMetrics, labSignals } from '@market-reps/arena-contract';
import type { LabCondition, LabDraft, LabKind, LabMetricId, LabMetricQuery } from '@market-reps/arena-contract';

function fields(input: unknown, allowed: string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new Error('Use only supported fields in the Phoenix research request.');
  }
  return input as Record<string, unknown>;
}

function metricQuery(metric: unknown, lookbackMs: unknown): LabMetricQuery {
  if (typeof metric !== 'string' || !Object.hasOwn(labMetrics, metric)) throw new Error('Choose a metric from the Phoenix catalog.');
  const id = metric as LabMetricId;
  const definition = labMetrics[id];
  if (definition.lookbacksMs.length) {
    const lookback = lookbackMs === undefined ? definition.defaultLookbackMs : lookbackMs;
    if (typeof lookback !== 'number' || !(definition.lookbacksMs as readonly number[]).includes(lookback)) {
      throw new Error(`${definition.name} supports lookbacks of ${definition.lookbacksMs.join(', ')} ms.`);
    }
    return { metric: id, lookbackMs: lookback };
  }
  if (lookbackMs !== undefined) throw new Error(`${definition.name} uses the current book and takes no lookback.`);
  return { metric: id };
}

export function parseMetricQueries(input: unknown): LabMetricQuery[] {
  if (!Array.isArray(input) || !input.length || input.length > 8) throw new Error('Inspect one to eight Phoenix metric settings at a time.');
  return input.map(item => {
    const { metric, lookbackMs } = fields(item, ['metric', 'lookbackMs']);
    return metricQuery(metric, lookbackMs);
  });
}

export function parseLabDraft(input: unknown): LabDraft {
  const { kind, threshold, lookbackMs, variantId, conditions } = fields(input, ['kind', 'threshold', 'lookbackMs', 'variantId', 'conditions']);
  if (typeof kind !== 'string' || !Object.hasOwn(labSignals, kind)) throw new Error('Choose a supported base rule.');
  const base = kind as LabKind;
  const range = labSignals[base];
  if (lookbackMs !== undefined && (kind !== 'breakout' || lookbackMs !== 900_000 || threshold !== 0)) throw Error('Use a zero breakout threshold with the 15-minute lookback.');
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || (lookbackMs === undefined && threshold < range.min) || threshold > range.max) {
    throw new Error(`The ${range.name} threshold must be between ${range.min} and ${range.max}.`);
  }
  if (variantId !== undefined && (typeof variantId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(variantId))) {
    throw new Error('Use a lowercase variantId starting with a letter, up to 40 letters, digits or hyphens.');
  }
  const draft: LabDraft = { kind: base, threshold, ...(lookbackMs === 900_000 && {lookbackMs}), ...(typeof variantId === 'string' && { variantId }) };
  if (conditions === undefined) return draft;
  if (!draft.variantId || !Array.isArray(conditions) || !conditions.length || conditions.length > 4) {
    throw new Error('A composed rule requires a variantId and one to four conditions.');
  }
  const bounds = new Map<string, Partial<Record<LabCondition['operator'], number>>>();
  const normalized = conditions.map((item): LabCondition => {
    const { metric, lookbackMs, operator, threshold: value } = fields(item, ['metric', 'lookbackMs', 'operator', 'threshold']);
    const query = metricQuery(metric, lookbackMs);
    const rule = labMetrics[query.metric];
    if ((operator !== 'gte' && operator !== 'lte') || typeof value !== 'number' || !Number.isFinite(value) || value < rule.minimum || value > rule.maximum) {
      throw new Error(`${rule.name} requires gte or lte and a threshold between ${rule.minimum} and ${rule.maximum} ${rule.unit}.`);
    }
    const key = JSON.stringify(query);
    const previous = bounds.get(key) ?? {};
    if (previous[operator] !== undefined ||
        (operator === 'gte' && value > (previous.lte ?? Infinity)) ||
        (operator === 'lte' && value < (previous.gte ?? -Infinity))) {
      throw new Error(`Repeated or conflicting conditions for ${rule.name}.`);
    }
    bounds.set(key, { ...previous, [operator]: value });
    return { ...query, operator, threshold: Object.is(value, -0) ? 0 : value };
  });
  if (draft.lookbackMs && normalized.some(rule => rule.metric !== 'cross_venue_price_dispersion_bps'))
    throw Error('Minute breakout drafts accept eight-venue price dispersion conditions.');
  normalized.sort((left, right) => {
    const a = JSON.stringify(left);
    const b = JSON.stringify(right);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return { ...draft, conditions: normalized };
}
