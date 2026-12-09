import type { BookLevel } from '@market-reps/arena-contract';

export function isBookSide(value: unknown): value is BookLevel[] {
  return Array.isArray(value) && value.every(level => Array.isArray(level) && level.length === 2 &&
    level.every(field => Number.isFinite(field) && field > 0));
}
