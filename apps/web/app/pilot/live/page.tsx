'use client';

import { useEffect, useState } from 'react';
import { getWallets } from '@wallet-standard/app';
import type { SolanaSignTransactionFeature } from '@solana/wallet-standard-features';
import { verifyReviewedSignature } from '../../order-signature';
import '../pilot.css';

type Wallet = ReturnType<ReturnType<typeof getWallets>['get']>[number];
type Account = Wallet['accounts'][number];
type Sign = SolanaSignTransactionFeature['solana:signTransaction'];
type Intent = { clientOrderId: string; side: 'buy' | 'sell'; requestedBaseLots: string; limitPriceQuoteLotsPerSol: string };
type Approval = { id: string; kind: 'place' | 'cancel' | 'close'; expiresAt: number; transaction: string; signerPublicKey: string; networkFeeLamports: string };
type Seen = Intent & { observed: { status: string; orderSequenceNumber: string | null; filledBaseLots: string | null;
  releasedBaseLots: string | null; fills: unknown[] } };
type Comparison = { clientOrderId: string; actualMinusModelLowerBaseLots: string | null; actualMinusModelUpperBaseLots: string | null };
const deliveryStatus = {
  observed: 'Observed on Solana', 'rpc-accepted': 'Accepted by RPC, awaiting onchain status', 'awaiting-rpc': 'Checking the reviewed signature',
  'approval-expired': 'Approval expired, checking onchain status', 'blockhash-expired': 'Blockhash expired with no observed transaction',
  'risk-blocked': 'Delivery paused pending fresh venue checks',
};
type Status = { wallet: string; round: number; trader: string; detail: string; settled: boolean; canCancel: boolean; canClose: boolean; closeStatus: string; closeSignature?: string;
  orderJournal: { positionBaseLots: string }; placementSignature?: string;
  lastPlacementBlock?: string; placementDelivery?: keyof typeof deliveryStatus; cancellationDelivery?: keyof typeof deliveryStatus;
  cancelSignature?: string; observation?: { report: { orders: Seen[]; summary: { matchedFillInventoryChangeBaseLots: string | null } } };
  calibration: Comparison[] };
type Review = { approval: Approval; intents?: Intent[]; lastValidSlot?: string; sequences?: string[]; makerFeeUsd?: number; closeFeeUsd?: number;
  close?: { side: string; price: string; estimatedFeeUsd: number; lastValidSlot: string } };

const api = '/api/maker-pilot';
const chain = 'solana:mainnet';
const decode = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0));
const encode = (bytes: ArrayLike<number>) => btoa(String.fromCharCode(...Array.from(bytes)));
const sol = (lots: string | null) => lots === null ? '—' : (Number(lots) / 100).toFixed(2) + ' SOL';

async function request<T>(path = '', body?: object): Promise<T> {
  const response = await fetch(api + path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => undefined);
  if (!response.ok || !result) throw new Error(result?.error ?? 'Start the local Phoenix pilot to open this page.');
  return result;
}

export default function PilotPage() {
  const [state, setState] = useState<Status>();
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [review, setReview] = useState<Review>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [clock, setClock] = useState(0);

  useEffect(() => {
    let live = true;
    let session = '';
    const refresh = async () => {
      try {
        const status = await request<Status>();
        if (live) {
          const next = status.wallet + '/' + status.round;
          if (session !== next) {
            setReview(undefined);
            setError('');
            session = next;
          }
          setState(status);
        }
      } catch {
        if (live) setState(undefined);
      }
    };
    void refresh();
    const refreshTimer = window.setInterval(refresh, 2_000);
    const clockTimer = window.setInterval(() => setClock(Date.now()), 500);
    const registry = getWallets();
    const update = () => setWallets(registry.get().filter(wallet => wallet.chains.includes(chain) &&
      (wallet.features['solana:signTransaction'] as Sign | undefined)?.supportedTransactionVersions.includes(0)));
    update();
    const offRegister = registry.on('register', update);
    const offUnregister = registry.on('unregister', update);
    return () => { live = false; clearInterval(refreshTimer); clearInterval(clockTimer); offRegister(); offUnregister(); };
  }, []);

  async function prepare(path: '/prepare' | '/prepare-cancel' | '/prepare-close') {
    setWorking(true);
    setError('');
    setReview(undefined);
    try { setReview(await request<Review>(path, {})); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Pilot review failed.'); }
    finally { setWorking(false); }
  }

  async function approve(wallet: Wallet) {
    if (!state || !review || review.approval.expiresAt <= Date.now()) return;
    setWorking(true);
    setError('');
    try {
      const connect = wallet.features['standard:connect'] as { connect: () => Promise<{ accounts: readonly Account[] }> } | undefined;
      const signing = wallet.features['solana:signTransaction'] as Sign;
      const connected = connect ? (await connect.connect()).accounts : wallet.accounts;
      const account = connected.find(row => row.address === state.wallet && row.chains.includes(chain));
      if (!account) throw new Error('Select the configured pilot wallet in your extension.');
      const unsigned = decode(review.approval.transaction);
      const publicKey = decode(review.approval.signerPublicKey);
      const [signed] = await signing.signTransaction({ chain, account, transaction: unsigned.slice() });
      if (!signed) throw new Error('The wallet returned no signature.');
      await verifyReviewedSignature(unsigned, signed.signedTransaction, publicKey);
      if (review.approval.expiresAt <= Date.now()) throw new Error('Review expired while the wallet was open. Prepare again.');
      await request('/submit', { approvalId: review.approval.id, signed: encode(signed.signedTransaction) });
      setReview(undefined);
      setState(await request<Status>());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not verify the wallet approval.');
    } finally { setWorking(false); }
  }

  const expired = Boolean(review && review.approval.expiresAt <= clock);
  const result = state?.observation?.report;
  const exposure = result?.summary.matchedFillInventoryChangeBaseLots ?? null;

  return <main className="pilot-page">
    <a className="brand pilot-brand" href="/">v0cap</a>
    <header><p className="pilot-kicker">Phoenix · SOL-PERP · Mainnet{state?.round && ' · Round ' + state.round}</p><h1>Maker pilot</h1>
      <p>Two post-only quotes. One wallet approval to place them.</p></header>
    <dl className="pilot-limits">
      <div><dt>Per quote</dt><dd>0.01 SOL</dd></div>
      <div><dt>Net inventory cap</dt><dd>±0.01 SOL</dd></div>
      <div><dt>Notional cap</dt><dd>$10 / quote</dd></div>
    </dl>
    <p>A fill can leave an open perp position after the quotes expire. Use this wallet for the pilot only while orders are active.</p>
    {!state ? <p role="status">Waiting for the local pilot runner.</p> : <>
      <p className="pilot-wallet"><span>Wallet</span> <code>{state.wallet}</code></p>
      {state.closeStatus && <p role="status">{state.closeStatus}</p>}
      {state.detail && !state.closeStatus && <p role="status">{state.detail}</p>}
      {state.placementDelivery && <p>Placement · {deliveryStatus[state.placementDelivery]}</p>}
      {state.lastPlacementBlock && <p>Last placement check that paused delivery · {state.lastPlacementBlock}</p>}
      {state.cancellationDelivery && <p>Cancellation · {deliveryStatus[state.cancellationDelivery]}</p>}
      {error && <p role="alert" className="order-error">{error}</p>}
      {review && !expired && <section className="pilot-review" aria-labelledby="pilot-review">
        <h2 id="pilot-review">{review.approval.kind === 'place' ? 'Review exact quotes' : review.approval.kind === 'close' ? 'Review reduce-only close' : 'Review cancellation'}</h2>
        {review.intents?.map(order => <p key={order.clientOrderId}><strong>{order.side === 'buy' ? 'Bid' : 'Ask'}</strong>
          {' · '}{sol(order.requestedBaseLots)} at {(Number(order.limitPriceQuoteLotsPerSol) / 1e6).toFixed(2)} USDC
          <br /><code>{order.clientOrderId}</code></p>)}
        {review.makerFeeUsd !== undefined && review.closeFeeUsd !== undefined && <p>Estimated fees at these prices are {review.makerFeeUsd.toFixed(6)} USDC for one maker fill and {review.closeFeeUsd.toFixed(6)} USDC for a taker close.</p>}
        {review.close && <p>{review.close.side === 'buy' ? 'Buy' : 'Sell'} 0.01 SOL · Reduce-only · Full fill or cancel
          <br />Limit {Number(review.close.price) / 1e6} USDC · Estimated taker fee at limit {review.close.estimatedFeeUsd.toFixed(6)} USDC
          <br />Valid through slot {review.close.lastValidSlot}</p>}
        {review.approval.kind === 'cancel' && <p>Cancellation adds no trading fee.</p>}
        {review.approval.kind === 'place' && <p>Placement, cancellation and close each have a 0.000010 SOL network fee cap. Three transactions budget 0.000030 SOL. Retrying a failed transaction can cost extra.</p>}
        {review.sequences && <p>Venue orders <code>{review.sequences.join(', ')}</code></p>}
        <p>Network fee {Number(review.approval.networkFeeLamports) / 1e9} SOL
          {review.lastValidSlot ? ' · Expires after slot ' + review.lastValidSlot : ''}</p>
        {wallets.length ? wallets.map(wallet => <button type="button" key={wallet.name} className="primary" disabled={working}
          onClick={() => void approve(wallet)}>{working ? 'Waiting…' : review.approval.kind === 'place' ?
            'Approve and place with ' + wallet.name : (review.approval.kind === 'close' ? 'Approve close with ' : 'Approve cancellation with ') + wallet.name}</button>) :
          <p role="status">Open in a browser with a Solana Wallet Standard extension.</p>}
      </section>}
      {expired && <p role="status">Review expired. Prepare a fresh review.</p>}
      {!state.placementSignature && (!review || expired) && <button type="button" className="primary" disabled={working}
        onClick={() => void prepare('/prepare')}>{working ? 'Checking Phoenix…' : 'Prepare pilot quotes'}</button>}
      {state.canCancel && (!review || expired) && <button type="button" className="primary" disabled={working}
        onClick={() => void prepare('/prepare-cancel')}>Review cancellation</button>}
      {state.canClose && (!review || expired) && <button type="button" className="primary" disabled={working}
        onClick={() => void prepare('/prepare-close')}>Review reduce-only close</button>}
      {state.closeSignature && <p><a href={'https://explorer.solana.com/tx/' + state.closeSignature}>Close transaction</a></p>}
      {state.placementSignature && <p><a href={'https://explorer.solana.com/tx/' + state.placementSignature}>{state.placementDelivery === 'blockhash-expired' ? 'Reviewed placement signature' : 'Placement transaction'}</a>
        {state.cancelSignature && <> · <a href={'https://explorer.solana.com/tx/' + state.cancelSignature}>Cancellation transaction</a></>}</p>}
      {result && <section className="pilot-review" aria-labelledby="pilot-evidence">
        <h2 id="pilot-evidence">Order evidence</h2>
        <p>Maker fills {sol(exposure)} · Current journal position {sol(state.orderJournal.positionBaseLots)}</p>
        {result.orders.map(row => {
          const model = state.calibration.find(item => item.clientOrderId === row.clientOrderId);
          return <div className="pilot-order" key={row.clientOrderId}>
            <strong>{row.side === 'buy' ? 'Bid' : 'Ask'} · {row.observed.status}</strong>
            <p><code>{row.clientOrderId}</code></p>
            <p>{sol(row.observed.filledBaseLots)} filled · {sol(row.observed.releasedBaseLots)} released</p>
            {model && <p>{model.actualMinusModelLowerBaseLots === null ? 'Model comparison unavailable for this window.' :
              'Actual minus modeled fill ' + sol(model.actualMinusModelLowerBaseLots) + ' to ' + sol(model.actualMinusModelUpperBaseLots)}</p>}
          </div>;
        })}
      </section>}
    </>}
  </main>;
}
