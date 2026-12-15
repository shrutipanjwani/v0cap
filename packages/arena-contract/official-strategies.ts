import {labSignals, starterLabKinds, type LabDraft, type ArenaMarket} from './strategy-lab.ts';
import type {LabCondition} from './lab-metrics.ts';

type Guard = { id:string; label:string; conditions:LabCondition[] };
const maxSpread:LabCondition={metric:'spread_bps',operator:'lte',threshold:2};
const depth:LabCondition={metric:'entry_depth_to_target_pct',operator:'gte',threshold:100};
const flow:LabCondition={metric:'taker_volume_usd',lookbackMs:20000,operator:'gte',threshold:5000};
const calm:LabCondition={metric:'realized_volatility_bps',lookbackMs:20000,operator:'lte',threshold:12};
const guards:Guard[]=[
  {id:'base',label:'Base rule',conditions:[]},
  {id:'tight',label:'Tight spread',conditions:[maxSpread]},
  {id:'depth',label:'Full entry depth',conditions:[depth]},
  {id:'turnover',label:'Active tape',conditions:[flow]},
  {id:'quiet',label:'Low volatility',conditions:[calm]},
  {id:'active',label:'Volatility floor',conditions:[{metric:'realized_volatility_bps',lookbackMs:10000,operator:'gte',threshold:3}]},
  {id:'bids',label:'Bid depth confirmation',conditions:[{metric:'bid_depth_share_pct',operator:'gte',threshold:75}]},
  {id:'buyers',label:'Short-term buyers',conditions:[{metric:'taker_buy_share_pct',lookbackMs:5000,operator:'gte',threshold:70}]},
  {id:'cap',label:'Chase limit',conditions:[{metric:'mid_return_bps',lookbackMs:8000,operator:'lte',threshold:12}]},
  {id:'liquid',label:'Tight and liquid',conditions:[maxSpread,depth]},
  {id:'steady',label:'Quiet and liquid',conditions:[calm,depth]},
  {id:'volume',label:'Volume and depth',conditions:[flow,depth]},
  {id:'execution',label:'Spread and turnover',conditions:[maxSpread,flow]},
];
export type OfficialStrategy={id:string;name:string;market:ArenaMarket;family:string;draft:LabDraft;control?:LabDraft;hasHoldout?:boolean};
const historicalConfigurations:OfficialStrategy[]=(['SOL-PERP','BTC-PERP'] as const).flatMap(market=>
  starterLabKinds.flatMap(kind=>guards.map(guard=>{
    const signal=labSignals[kind], variantId=kind+'-'+guard.id;
    return {id:market.slice(0,3).toLowerCase()+'-'+variantId, market, family:signal.name,
      name:signal.name+(guard.conditions.length?' · '+guard.label:''),
      draft:{variantId,kind,threshold:signal.threshold,...(guard.conditions.length?{conditions:guard.conditions}:{})}};
  })));
export type RecordedScore={netUsd:number|null;closed:number;unscored:number;windows:number;tapeId:string;startedAt?:number};
export type CatalogScore=RecordedScore & {holdout?:RecordedScore};

// Keep existing replay links stable. The discovery library lists named experiments.
export const libraryStrategies:OfficialStrategy[] = [
  {
    id:'nvda-spread-momentum', name:'Spread-filtered momentum', market:'NVDA-PERP', family:'Liquidity',
    draft:{variantId:'nvda-spread',kind:'momentum',threshold:2,conditions:[maxSpread]},
    control:{kind:'momentum',threshold:2},
  },
  {
    id:'gold-range-breakout', name:'Gold range breakout', market:'GOLD-PERP', family:'Breakout',
    draft:{variantId:'gold-breakout',kind:'breakout',threshold:0.5},
    control:{kind:'momentum',threshold:2},
  },
  {
    id:'spy-bid-imbalance', name:'Bid pressure inside a tight spread', market:'SPY-PERP', family:'Order book',
    draft:{variantId:'spy-bids',kind:'imbalance',threshold:65},
    control:{variantId:'spy-control',kind:'imbalance',threshold:55},
  },
  {
    id:'btc-buyer-momentum',name:'Buyer-confirmed momentum', market:'BTC-PERP',family:'Trade flow',
    draft:{variantId:'btc-buyers',kind:'momentum-flow',threshold:60},control:{kind:'momentum',threshold:2},
  },
  {
    id:'sol-basis-agreement',name:'Momentum with cross-venue basis agreement',market:'SOL-PERP',family:'Cross-venue basis',
    draft:{variantId:'sol-basis',kind:'momentum',threshold:2,conditions:[{metric:'cross_venue_basis_range_bps',operator:'lte',threshold:5}]},
    control:{kind:'momentum',threshold:2},
  },
  {
    id:'eurusd-depth-entry',name:'Depth-qualified FX momentum',market:'EURUSD-PERP',family:'Execution depth',
    draft:{variantId:'fx-depth',kind:'momentum',threshold:2,conditions:[depth]},control:{kind:'momentum',threshold:2},
  },
  {
    id:'btc-index-discount',name:'Index-discount rebound',market:'BTC-PERP',family:'Basis reversion',
    draft:{variantId:'index-rebound',kind:'rebound',threshold:2,conditions:[
      {metric:'mark_to_index_basis_bps',operator:'lte',threshold:-5},depth,
    ]},control:{kind:'rebound',threshold:2},
  },
  {
    id:'sol-venue-discount',name:'Phoenix discount with bid support',market:'SOL-PERP',family:'Cross-venue dislocation',
    draft:{variantId:'venue-discount',kind:'imbalance',threshold:65,conditions:[
      {metric:'phoenix_discount_to_venue_median_bps',operator:'gte',threshold:10},maxSpread,
    ]},control:{variantId:'local-bids',kind:'imbalance',threshold:65,conditions:[maxSpread]},
  },
  {...historicalConfigurations.find(s=>s.id==='btc-rebound-bids')!,hasHoldout:true},
];
export const officialStrategies = [...libraryStrategies,...historicalConfigurations.filter(s=>!libraryStrategies.some(current=>current.id===s.id))];
