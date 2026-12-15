import { dispersionAttribution } from './dispersion-attribution.ts';
import { DatabaseSync } from 'node:sqlite';
import { labVariantRef, dispersionVariants, type DispersionExperiment, type PerpStrategySpec } from '@market-reps/arena-contract';
import { directionalPaperAccount, minuteExecution } from './continuous-paper.ts';
import { directionalArtifacts } from './directional-artifacts.ts';
import { type DirectionalShadowInput } from './directional-shadow.ts';
import { freezeVariants } from './frozen-variants.ts';

// A constructed market tape. All decisions, fills and account values come from the paper runtime.
export function dispersionReplay(plan: DispersionExperiment, defaults: PerpStrategySpec) {
  const lockedAt = Date.UTC(2026, 0, 1, 12);
  const variants = freezeVariants(dispersionVariants(plan.limitsBps),plan.market);
  const source = {id:'controlled-dispersion-v1', lockedAt, variants, execution:minuteExecution({...defaults,
    market:plan.market, notionalUsd:plan.notionalUsd, bookMaxAgeMs:1000,
    marketRules:{symbol:'SOL',tickSize:100,baseLotsDecimals:2,takerFee:0.00035,source:'Controlled replay',capturedAt:lockedAt}})};
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE directional_artifacts(digest TEXT PRIMARY KEY, content TEXT NOT NULL)');
    const artifacts = directionalArtifacts(db);
    const frozen = artifacts.freeze(source);
    const runtime = artifacts.load(source,frozen);
    const account = directionalPaperAccount(runtime.continuousLock(source),undefined,runtime.startDirectionalShadow);
    const entries = [];
    let sequence = 0;
    function apply(input: DirectionalShadowInput, at: number) {
      sequence++;
      const changes = account.apply(input,at);
      if (Object.values(changes).some(rows=>rows.length)) return {sequence,at,changes};
    }
    for (let minute = 0; minute <= 56; minute++) {
      const at = lockedAt + minute * 60_000 + 1;
      const spread = minute < 36 ? 13 : 7;
      const prices = [100,100,100,100,100,100,100,100 + spread / 100];
      apply({kind:'cross-venue-context',market:plan.market,context:{status:'available',source:'CoinGecko',receivedAt:at,
        venues:prices.map((price,i)=>({exchange:'Fixture '+(i+1),price,lastTradeAt:at,basis:null,fundingRate:null,openInterestUsd:null}))}},at);
      const mid = minute < 15 ? 100 : minute < 30 ? 101 : minute < 36 ? 99 : minute === 36 ? 102 : 103;
      for (const delay of [0,250]) {
        const entry = apply({kind:'book',book:{slot:sequence+1,timestamp:at+delay,slotIndex:0,bids:[[mid-.01,100]],asks:[[mid+.01,100]]}},at+delay);
        if (entry) entries.push(entry);
      }
    }
    return {run:{id:source.id,market:plan.market,status:'replayed',lockedAt,notionalUsd:plan.notionalUsd,
      attribution:dispersionAttribution(variants.map(v=>labVariantRef(v.draft)),entries),
      strategies:variants.map((v,i)=>({...v,digest:frozen.strategyDigests[i]})),summary:account.summary()},
      ledger:{entries:entries.reverse(),next:null}};
  } finally { db.close(); }
}
