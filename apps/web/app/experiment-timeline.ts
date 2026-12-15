export type LedgerEntry = {
  sequence: number;
  at: number;
  changes: {
    decisions: {reference:string; at:number; action:string; dispersionBps?:number}[];
    windows?: {slot:number; decision_at:number; actions:('enter'|'exit'|'hold')[]}[];
    accounts: {reference:string; leg:string; filledBaseLots:string; positionBaseLots:string; quoteLots:string; feeQuoteLots:string}[];
    funding: {reference:string; paymentQuoteLots:string}[];
  };
};
export type Sample = {at:number; value:number};
export type Decision = {at:number; sequence:number; readings:{reference:string; reason:string; action:string; dispersion?:number}[]};
export type Timeline = {series:Sample[][]; decisions:Decision[]};

// The same settlement convention as the paper account: recognize the trade when flat,
// deduct fees once, and apply funding at receipt. Keep the packet time on each change.
export function experimentTimeline(references:string[], start:number) {
  const series = references.map(()=>[{at:start,value:0}]);
  const decisions:Decision[] = [];
  const accounts = new Map(references.map((ref,i)=>[ref,{i,cash:0n,fees:0n,closed:0n,funding:0n}]));
  function mark(row:NonNullable<ReturnType<typeof accounts.get>>, at:number) {
    const points=series[row.i];
    const value=Number(row.closed+row.funding)/1e6;
    if (points[points.length-1].value!==value) points.push({at,value});
  }
  return {
    append(entries:LedgerEntry[]) {
      for (const e of entries) {
        for (const f of e.changes.accounts) {
          const a=accounts.get(f.reference);
          if (!a) continue;
          a.cash+=(f.leg==='entry'?-1n:1n)*BigInt(f.quoteLots);
          a.fees+=BigInt(f.feeQuoteLots);
          if (f.leg==='exit' && BigInt(f.filledBaseLots)>0n && f.positionBaseLots==='0') {
            a.closed=a.cash-a.fees;
            mark(a,e.at);
          }
        }
        for (const f of e.changes.funding) {
          const a=accounts.get(f.reference);
          if (a) { a.funding+=BigInt(f.paymentQuoteLots); mark(a,e.at); }
        }
        for (const d of e.changes.decisions) {
          const at=d.at ?? e.at;
          let point=decisions[decisions.length-1];
          if (!point || point.sequence!==e.sequence || point.at!==at) {
            point={at,sequence:e.sequence,readings:[]};
            decisions.push(point);
          }
          const index=accounts.get(d.reference)?.i;
          const window=e.changes.windows?.find(w=>w.decision_at===at);
          const leg=index===undefined ? undefined : window?.actions[index];
          const exceeded=d.action.startsWith('Price dispersion above ');
          const action=leg==='enter'?'Enter':leg==='exit'?'Exit':exceeded?'Skip':leg==='hold'?'Hold':'';
          point.readings.push({reference:d.reference,reason:exceeded?'Dispersion exceeded the limit':d.action,action,dispersion:d.dispersionBps});
        }
      }
      return {series,decisions};
    },
  };
}
