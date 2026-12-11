export function canonicalJson(value: unknown) {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Replay artifacts require finite numbers.');
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]));
  });
}

export const document = (value: unknown) => canonicalJson(value) + '\n';
export const ndjson = (rows: unknown[]) => rows.map(document).join('');
