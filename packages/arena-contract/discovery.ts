export type ArenaTemplate = { id: string; label: string; limitBps: number; market: 'SOL-PERP' };
export type ArenaDecision = {
  sequence: number;
  at: number;
  market: string;
  readings: { id: string; label: string; action: string; reason: string }[];
};
