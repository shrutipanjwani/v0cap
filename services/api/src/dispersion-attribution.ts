// Reconcile closed trades by the packet that proposed their entry. Funding stays on the account ledger.
type Changes = {
  decisions:{reference:string;action:string}[];
  intents:{reference:string;leg:string;orderId:number}[];
  accounts:{reference:string;leg:string;orderId:number;filledBaseLots:string;positionBaseLots:string;quoteLots:string;feeQuoteLots:string}[];
};
type Trade = {entry:number;exit:number;net:bigint;fees:bigint};
export function dispersionAttribution(references:string[], entries:Iterable<{sequence:number;changes:Changes}>, after = 0) {
  const gateSkips = new Map<number,Set<string>>();
  const proposals = new Map<string,number>();
  const open = new Map<string,Trade>();
  const trades = new Map<number,Map<string,Trade>>();
  for (const {sequence,changes} of entries) {
    if (changes.intents.some(i=>i.leg==='entry')) gateSkips.set(sequence,new Set(changes.decisions
      .filter(d=>d.action.startsWith('Price dispersion above ')).map(d=>d.reference)));
    for (const i of changes.intents) if (i.leg==='entry') proposals.set(i.reference+':'+i.orderId,sequence);
    for (const fill of changes.accounts) {
      const key = fill.reference+':'+fill.orderId;
      const entry = proposals.get(key);
      proposals.delete(key);
      if (BigInt(fill.filledBaseLots)===0n) continue;
      const trade = open.get(fill.reference) ?? (entry!==undefined && fill.leg==='entry' ? {entry,exit:0,net:0n,fees:0n} : undefined);
      if (!trade) continue;
      const fee = BigInt(fill.feeQuoteLots);
      trade.fees += fee;
      trade.net += (fill.leg==='entry' ? -1n : 1n)*BigInt(fill.quoteLots)-fee;
      open.set(fill.reference,trade);
      if (fill.leg==='exit' && fill.positionBaseLots==='0') {
        trade.exit=sequence;
        const window = trades.get(trade.entry) ?? new Map<string,Trade>();
        window.set(fill.reference,trade);
        trades.set(trade.entry,window);
        open.delete(fill.reference);
      }
    }
  }
  const dollars = (n:bigint) => Number(n)/1e6;
  return references.map(reference=>{
    let avoided=0n, missed=0n, additional=0n, shared=0n;
    const windows = [];
    for (const [sequence,legs] of trades) {
      const base=legs.get(references[0]), selected=legs.get(reference);
      if (!base && !selected) continue;
      // A counterpart still open at this entry cannot be treated as a skipped trade.
      if (open.get(reference)?.entry===sequence || open.get(references[0])?.entry===sequence) continue;
      const originalNet=base && base.exit>after ? base.net : 0n;
      const variationNet=selected && selected.exit>after ? selected.net : 0n;
      const delta=variationNet-originalNet;
      if (base && selected) shared+=delta;
      else if (selected || !gateSkips.get(sequence)?.has(reference)) additional+=delta;
      else if (delta>0n) avoided+=delta;
      else missed-=delta;
      if (delta!==0n) windows.push({sequence,exitSequence:(selected ?? base)!.exit,differenceUsd:dollars(delta),
        originalUsd:dollars(originalNet),variationUsd:dollars(variationNet)});
    }
    return {reference,avoidedLossesUsd:dollars(avoided),missedWinnersUsd:dollars(missed),additionalTradesUsd:dollars(additional),
      sharedTradesDeltaUsd:dollars(shared),closedDifferenceUsd:dollars(avoided-missed+additional+shared),
      differingWindows:windows.length,windows:windows.slice(-20).reverse()};
  });
}
