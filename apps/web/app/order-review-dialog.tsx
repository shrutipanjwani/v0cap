'use client';

import { useEffect, useRef, useState } from 'react';
import { getWallets } from '@wallet-standard/app';
import type { SolanaSignTransactionFeature } from '@solana/wallet-standard-features';
import type { OrderReview, OrderReviewRequest, OrderSimulation } from '@market-reps/arena-contract';
import { getOrderReview, simulateOrderReview } from './arena-api';
import { verifyReviewedSignature } from './order-signature';

type Wallet = ReturnType<ReturnType<typeof getWallets>['get']>[number];
type WalletAccount = Wallet['accounts'][number];
type Connect = { connect: () => Promise<{ accounts: readonly WalletAccount[] }> };
type SigningFeature = SolanaSignTransactionFeature['solana:signTransaction'];

const chain = 'solana:mainnet';
const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 9 });
const utcTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', timeStyle: 'medium' });

function signingFeature(wallet: Wallet) {
  const feature = wallet.features['solana:signTransaction'] as SigningFeature | undefined;
  return feature?.supportedTransactionVersions.includes(0) ? feature : undefined;
}

function supportsReview(wallet: Wallet) {
  return wallet.chains.includes(chain) && Boolean(wallet.features['standard:connect'] && signingFeature(wallet));
}

function bytesFromBase64(value: string) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

async function verifyApproval(wallet: Wallet, prepared: OrderSimulation) {
  const signing = signingFeature(wallet);
  const account = wallet.accounts.find(candidate => candidate.address === prepared.authority && candidate.chains.includes(chain));
  if (!signing || !account) throw new Error('The wallet account changed. Check the new account before signing.');
  const publicKey = bytesFromBase64(prepared.signerPublicKey);
  if (account.publicKey.length !== publicKey.length || !publicKey.every((byte, index) => byte === account.publicKey[index])) {
    throw new Error('The wallet key differs from the reviewed signer. Check the account before signing.');
  }
  const transaction = bytesFromBase64(prepared.transaction);
  const [signed] = await signing.signTransaction({ chain, account, transaction: transaction.slice() });
  if (!signed) throw new Error('The wallet returned no signature.');
  await verifyReviewedSignature(transaction, signed.signedTransaction, publicKey);
}

export default function OrderReviewDialog({ input, onClose }: { input: OrderReviewRequest; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<OrderReview>();
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [wallet, setWallet] = useState<Wallet>();
  const [prepared, setPrepared] = useState<OrderSimulation>();
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    const controller = new AbortController();
    getOrderReview(input, controller.signal).then(setReview).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not open this order review.');
    });
    return () => controller.abort();
  }, [input]);

  useEffect(() => {
    if (!review?.expiresAt) return;
    const expiry = setTimeout(() => setExpired(true), Math.max(0, review.expiresAt - Date.now()));
    const registry = getWallets();
    const update = () => setWallets(registry.get().filter(supportsReview));
    const offRegister = registry.on('register', update);
    const offUnregister = registry.on('unregister', update);
    update();
    return () => { clearTimeout(expiry); offRegister(); offUnregister(); };
  }, [review]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  async function checkWallet(candidate: Wallet) {
    if (!review || expired || busy) return;
    setBusy(true);
    setError('');
    setPrepared(undefined);
    try {
      const connect = candidate.features['standard:connect'] as Connect;
      const { accounts } = await connect.connect();
      const account = accounts.find(value => value.chains.includes(chain) && value.features.includes('solana:signTransaction'));
      if (!account) throw new Error('Select a Solana mainnet account in the wallet.');
      const simulation = await simulateOrderReview({ ...input, authority: account.address, reviewId: review.id });
      setWallet(candidate);
      setPrepared(simulation);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not simulate with this wallet.');
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!prepared || !wallet || !review?.expiresAt || expired || busy || approved) return;
    setBusy(true);
    setError('');
    try {
      if (Date.now() >= review.expiresAt) throw new Error('This order expired. Load a fresh snapshot.');
      await verifyApproval(wallet, prepared);
      if (Date.now() >= review.expiresAt) throw new Error('This order expired while the wallet was open. Approval was discarded.');
      setApproved(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not verify this approval.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="order-dialog" aria-labelledby="review-title" onCancel={event => { event.preventDefault(); close(); }}>
      <header className="order-dialog-heading">
        <div>
          <p>{review?.source === 'live' ? 'Live snapshot' : 'Order review'}</p>
          <h2 id="review-title">{review?.source === 'recorded' ? 'Review paper order' : 'Review order'}</h2>
        </div>
        <button type="button" className="order-close" onClick={close} aria-label="Close order review">×</button>
      </header>
      {!review && !error && <p role="status" className="order-status">Loading Phoenix order terms…</p>}
      {review && <>
        <div className="order-instrument"><strong>Buy · SOL-PERP</strong><span>Phoenix / cross margin</span></div>
        <dl className="order-terms">
          <div><dt>Order size</dt><dd>{amount.format(Number(review.sizeSol))} SOL</dd></div>
          <div><dt>Maximum price</dt><dd>{amount.format(Number(review.capUsdc))} USDC</dd></div>
          <div><dt>Notional at cap</dt><dd>{amount.format(Number(review.maxNotionalUsdc))} USDC</dd></div>
          <div><dt>Estimated taker fee at cap</dt><dd>{amount.format(Number(review.estimatedTakerFeeUsdc))} USDC</dd></div>
          {prepared && <div><dt>Estimated network fee</dt><dd>{amount.format(Number(prepared.networkFeeLamports) / 1e9)} SOL</dd></div>}
        </dl>
        <p className="order-note">Immediate or cancel. Fills can be as small as {review.minimumFillSol} SOL, and any remainder is cancelled. The taker fee uses Phoenix’s standard rate.</p>
        <p className="order-evidence">Book slot {review.bookSlot.toLocaleString('en-US')} at {utcTime.format(review.bookCapturedAt)} UTC · rules checked at {utcTime.format(review.rulesCapturedAt)} UTC</p>
        {review.source === 'recorded' && <p className="order-status">Paper preview using recorded depth and captured Phoenix rules. Switch to a live snapshot to check a wallet.</p>}
      </>}
      {error && <p role="alert" className="order-error">{error}</p>}
      {review?.source === 'live' && <div className="order-wallet">
        {approved ? <p role="status" className="order-status">Wallet signature verified locally. Submission is disabled in this build.</p>
          : expired ? <p role="status" className="order-status">Review expired. Return to Arena and load a live snapshot.</p>
            : prepared ? <>
              <p className="order-status">Simulation passed at slot {prepared.simulationSlot} for <code>{prepared.authority}</code>.</p>
              <button className="primary" type="button" onClick={approve} disabled={busy}>{busy ? 'Waiting for wallet…' : 'Sign order'} <span aria-hidden="true">↗</span></button>
              <p className="order-note">Market Reps verifies your signature in this browser. Submission is disabled.</p>
            </> : <>
              <p className="order-note">Check the exact transaction with a wallet that has a funded Phoenix account.</p>
              {wallets.length ? wallets.map(candidate => <button key={candidate.name} className="primary" type="button" onClick={() => checkWallet(candidate)} disabled={busy}>
                {busy ? 'Checking wallet…' : `Simulate with ${candidate.name}`} <span aria-hidden="true">↗</span>
              </button>) : <p className="order-status">Connect a Solana Wallet Standard wallet that supports transaction signing.</p>}
            </>}
      </div>}
    </dialog>
  );
}
