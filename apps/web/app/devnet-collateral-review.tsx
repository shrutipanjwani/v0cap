'use client';

import { useEffect, useState } from 'react';
import { getWallets } from '@wallet-standard/app';
import type { SolanaSignMessageFeature } from '@solana/wallet-standard-features';
import type { CapitalReadiness, DevnetReleaseReview, PhoenixDevnetDestination } from '@market-reps/arena-contract';

type Wallet = ReturnType<ReturnType<typeof getWallets>['get']>[number];
type Connect = { connect: () => Promise<{ accounts: Wallet['accounts'] }> };
type SignMessage = SolanaSignMessageFeature['solana:signMessage'];

async function signWalletMessage(wallet: Wallet, account: Wallet['accounts'][number], text: string) {
  const feature = wallet.features['solana:signMessage'] as SignMessage;
  const message = new TextEncoder().encode(text);
  const [signed] = await feature.signMessage({ account, message });
  if (!signed || signed.signedMessage.length !== message.length || !message.every((byte, index) => byte === signed.signedMessage[index])) {
    throw new Error('The wallet changed the message.');
  }
  return btoa(String.fromCharCode(...signed.signature));
}

async function call<T>(endpoint: string, token: string, body?: unknown): Promise<T> {
  const response = await fetch(endpoint, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(16_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Unable to review devnet collateral.');
  return result;
}

function venueLabel(destination: PhoenixDevnetDestination) {
  if (destination.status === 'verified') return 'Phoenix Perps program and native SOL configuration verified.';
  if (destination.status === 'absent') return 'The Rise beta program or configuration account is absent on Solana devnet.';
  if (destination.status === 'collateral-disabled') return 'Native SOL collateral is disabled on the devnet deployment.';
  return 'The devnet deployment could not be verified.';
}

export default function DevnetCollateralReview({ endpoint, token, readiness, trialCommitment }: {
  endpoint: string; token: string; readiness?: CapitalReadiness; trialCommitment?: string;
}) {
  const [wallet, setWallet] = useState('');
  const [fingerprint, setFingerprint] = useState('');
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [destination, setDestination] = useState<PhoenixDevnetDestination>();
  const [grant, setGrant] = useState<{ state: string; salt: string; run: string }>();
  const [review, setReview] = useState<DevnetReleaseReview>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const authority = wallet || readiness?.boundDevnetWallet || '';
  const candidate = readiness?.variants.find(variant => variant.ruleFingerprint === fingerprint) ?? readiness?.variants[0];

  useEffect(() => {
    const registry = getWallets();
    const update = () => setWallets(registry.get().filter(item => item.chains.includes('solana:devnet') &&
      item.features['standard:connect'] && item.features['solana:signMessage']));
    update();
    const unsubscribers = [registry.on('register', update), registry.on('unregister', update)];
    return () => unsubscribers.forEach(unsubscribe => unsubscribe());
  }, []);

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await work(); }
    catch (error) { setError(error instanceof Error ? error.message : 'The devnet review failed.'); }
    finally { setBusy(false); }
  }

  const displayed = review?.destination ?? destination;
  const terms = review?.terms;
  return (
    <>
      {authority && <p>Verified wallet <code>{authority}</code></p>}
      {wallets.map(item => <button key={item.name} type="button" className="review-link" disabled={busy} onClick={() => void act(async () => {
        const { accounts } = await (item.features['standard:connect'] as Connect).connect();
        const account = accounts.find(value => value.chains.includes('solana:devnet') && value.features.includes('solana:signMessage'));
        if (!account) throw new Error('Select a devnet account that can sign messages.');
        const challenge = await call<{ nonce: string; message: string }>(endpoint + '/privacy-rings/wallet-challenge', token, { wallet: account.address });
        const signature = await signWalletMessage(item, account, challenge.message);
        const verified = await call<{ wallet: string }>(endpoint + '/privacy-rings/verify-wallet', token, { nonce: challenge.nonce, signature });
        setWallet(verified.wallet);
        setReview(undefined);
        setNotice('Devnet wallet verified for this thesis.');
      })}>Verify wallet with {item.name}</button>)}
      {!wallets.length && <p>Connect a Solana devnet wallet that supports message signing.</p>}
      <button type="button" className="review-link" disabled={busy} onClick={() => void act(async () => {
        setDestination(await call(endpoint + '/phoenix-devnet', token));
        setReview(undefined);
      })}>Check Phoenix devnet</button>
      {displayed && <div className="capital-evidence">
        <p>{venueLabel(displayed)} {displayed.slot && `Finalized slot ${displayed.slot.toLocaleString('en-US')}.`}</p>
        <p>Expected program <code>{displayed.program}</code></p>
        {displayed.vault && <p>Guard vault and trader authority <code>{displayed.vault}</code></p>}
        {displayed.trader && <p>Guard-controlled Phoenix trader <code>{displayed.trader}</code></p>}
        {displayed.accountedLamports !== undefined && <p>Accounted collateral before release · {displayed.accountedLamports} lamports</p>}
      </div>}
      {candidate && readiness && trialCommitment && <div className="devnet-release-form">
        <label className="thesis-field">Locked variant<select value={candidate.ruleFingerprint} onChange={event => { setFingerprint(event.target.value); setReview(undefined); }}>
          {readiness.variants.map(variant => <option key={variant.ruleFingerprint} value={variant.ruleFingerprint}>{variant.name}</option>)}
        </select></label>
        <label className="thesis-field">Devnet grant receipt<input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
          const file = event.target.files?.[0];
          setReview(undefined);
          setGrant(undefined);
          if (file) void act(async () => {
            if (file.size > 32_768) throw new Error('Choose the JSON receipt for this devnet grant.');
            const { review: opening } = JSON.parse(await file.text());
            if (opening?.cluster !== 'devnet' || typeof opening.state !== 'string' || typeof opening.salt !== 'string' ||
                typeof opening.frozen?.run !== 'string') throw new Error('Choose a Solana devnet grant receipt with its private commitment opening.');
            setGrant({ state: opening.state, salt: opening.salt, run: opening.frozen.run });
          });
        }} /></label>
        <button type="button" className="review-link" disabled={busy || !authority} onClick={() => void act(async () => {
          setReview(await call(endpoint + '/devnet-release', token, { trialCommitment, ruleFingerprint: candidate.ruleFingerprint,
            evidenceId: readiness.evidenceId, wallet: authority.trim(), grantState: grant?.state, grantSalt: grant?.salt, grantRun: grant?.run }));
        })}>Review 0.004 devnet SOL</button>
      </div>}
      {!!review?.blockers.length && <ul>{review.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul>}
      {review?.frozen && <p>Frozen strategy <code>{review.frozen.artifactDigest}</code></p>}
      {terms && review.message && <div className="capital-evidence">
        <p>Collateral guard <code>{terms.guard.program}</code></p>
        <p>Authorized relay <code>{terms.guard.relay}</code> through slot {terms.guard.expirySlot}.</p>
        <p>Phoenix returns SOL to your public devnet wallet <code>{terms.returnWallet}</code>. A separate Privacy Rings deposit credits your shielded balance.</p>
        <p>Review message for {terms.fundingLamports.toLocaleString('en-US')} lamports, valid until {new Date(terms.expiresAt).toLocaleTimeString()}.</p>
        <details><summary>Inspect signed terms</summary><p><code>{review.message}</code></p></details>
        {wallets.map(item => <button key={item.name} type="button" className="review-link" disabled={busy} onClick={() => void act(async () => {
          const connect = item.features['standard:connect'] as Connect;
          const { accounts } = await connect.connect();
          const account = accounts.find(value => value.address === terms.wallet && value.chains.includes('solana:devnet') && value.features.includes('solana:signMessage'));
          if (!account) throw new Error('Select the exact reviewed account on Solana devnet.');
          const signature = await signWalletMessage(item, account, review.message!);
          await call(endpoint + '/devnet-release/approve', token, { nonce: terms.nonce, signature });
          setReview(undefined);
          setNotice('Wallet approval recorded. Settlement is held.');
        })}>Approve terms with {item.name}</button>)}
        {!wallets.length && <p>Connect a Solana devnet wallet that supports message signing.</p>}
      </div>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
