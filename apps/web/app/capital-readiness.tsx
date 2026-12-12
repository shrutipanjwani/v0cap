'use client';

import { useEffect, useState } from 'react';
import type { CapitalReadiness, PrivacyRingsStatus, ReadinessCheck } from '@market-reps/arena-contract';
import DevnetCollateralReview from './devnet-collateral-review';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const hours = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function amount(value: number, unit: ReadinessCheck['unit']) {
  if (unit === 'fraction') return percent.format(value);
  if (unit === 'usd') return usd.format(value);
  if (unit === 'hours') return hours.format(value) + 'h';
  return value.toLocaleString('en-US');
}

function target(check: ReadinessCheck) {
  const comparator = check.requirement === 'at-least' ? '≥' : check.requirement === 'at-most' ? '≤' : '>';
  return comparator + ' ' + amount(check.target, check.unit);
}

async function read<T>(endpoint: string, token: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(endpoint, { headers: { Authorization: 'Bearer ' + token }, signal });
  if (!response.ok) throw new Error('Evidence is unavailable.');
  return response.json() as Promise<T>;
}

const sharedCheckIds = new Set(['funding-verified', 'sessions', 'session-span']);

export default function CapitalReadinessPanel({ endpoint, token, version, live, changedRules, trialCommitment, paperOnly }: {
  endpoint: string; token: string; version: number; live: boolean; changedRules: boolean; trialCommitment?: string; paperOnly: boolean;
}) {
  const [readiness, setReadiness] = useState<CapitalReadiness>();
  const [ring, setRing] = useState<PrivacyRingsStatus>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [ringError, setRingError] = useState('');
  const settlement = readiness?.devnetSettlement;
  const checks = readiness?.variants[0]?.checks ?? [];
  const shared = checks.filter(check => sharedCheckIds.has(check.id) && !check.passed);

  useEffect(() => {
    const controller = new AbortController();
    read<CapitalReadiness>(endpoint + '/readiness', token, controller.signal).then(value => {
      setReadiness(value);
      setError('');
    }).catch(() => {
      if (!controller.signal.aborted) setError('Capital Readiness could not load.');
    });
    return () => controller.abort();
  }, [endpoint, token, version, live]);

  async function verifyRing() {
    setChecking(true);
    setRingError('');
    try { setRing(await read(endpoint + '/privacy-rings', token, AbortSignal.timeout(17_000))); }
    catch { setRingError('The Privacy Rings check could not complete.'); }
    finally { setChecking(false); }
  }

  return (
    <section className="thesis-progress capital-readiness" aria-labelledby="capital-heading">
      <div className="capital-header">
        <div><h3 id="capital-heading">What still blocks funding</h3>
          {readiness && <p>{usd.format(readiness.notionalUsd)} locked entry target · {readiness.completedSessions} funding-reconciled {readiness.completedSessions === 1 ? 'session' : 'sessions'} · {readiness.comparableWindows}/{readiness.windows} comparable windows</p>}
        </div>
        <span className="thesis-lock-badge">Funding locked</span>
      </div>
      {error && <p role="alert">{error}</p>}
      {!error && !readiness && <p role="status">Loading forward evidence…</p>}
      {readiness && !readiness.variants.length && <p>Lock a forward trial to begin the qualification record.</p>}
      {changedRules && <p>These checks apply to the frozen rules. Revised proposals need their own forward evidence.</p>}
      {!!readiness?.variants.length && <>
        <p className="thesis-note">Only funding-reconciled forward rounds count toward this gate.</p>
        {!!readiness.awaitingFunding && <p>{readiness.awaitingFunding} locked {readiness.awaitingFunding === 1 ? 'round awaits' : 'rounds await'} funding reconciliation.</p>}
        {shared.length > 0 && <div className="capital-variant">
          <h4>Shared evidence requirements</h4>
          <CheckTable checks={shared} />
        </div>}
        <div className="capital-variants">
          {readiness.variants.map(variant => {
            const specific = variant.checks.filter(check => !sharedCheckIds.has(check.id));
            const open = specific.filter(check => !check.passed);
            const passed = variant.checks.filter(check => check.passed);
            return (
            <article className="capital-variant" key={variant.ruleFingerprint}>
              <h4>{variant.name}</h4>
              <p>{variant.status === 'paper-qualified' ? 'Paper qualified' : 'Building evidence'} · {passed.length}/{variant.checks.length} checks passed</p>
              {open.length > 0 && <div className="open-capital-checks">
                <h5>Open strategy checks</h5><CheckTable checks={open} />
              </div>}
              {passed.length > 0 && <details className="capital-passed-checks">
                <summary>Passed checks</summary><CheckTable checks={passed} />
              </details>}
            </article>
            );
          })}
        </div>
        {readiness.sessions.length > 0 && <details className="evidence strategy-evidence capital-evidence">
          <summary>Forward sessions and evidence ID <span aria-hidden="true">+</span></summary>
          <p>Policy <code>{readiness.policy}</code> · Evidence <code>{readiness.evidenceId}</code></p>
          <ul>{readiness.sessions.map(session => <li key={session.commitment}>
            <time dateTime={new Date(session.lockedAt).toISOString()}>{new Date(session.lockedAt).toLocaleString()}</time>
            {' · '}{session.comparableWindows}/{session.windows} comparable windows<br />
            Lock <code>{session.commitment}</code><br />Tape <code>{session.tapeId}</code>
            {session.runLedgerId && <><br />Run ledger <code>{session.runLedgerId}</code></>}
            {session.fundedEvidenceId && <><br />Funding evidence <code>{session.fundedEvidenceId}</code></>}
          </li>)}</ul>
        </details>}
      </>}
      {!!readiness?.fundingBlockers.length && <div className="capital-ring">
        <h4>Release and live execution requirements</h4>
        <ul>{readiness.fundingBlockers.filter(blocker => blocker !== 'Reconcile Phoenix funding for the active locked round.').map(blocker => <li key={blocker}>{blocker}</li>)}</ul>
      </div>}
      {!paperOnly && <div className="capital-ring">
        <h4>Privacy Rings</h4>
        <ol>
          <li><strong>Verify deployment.</strong> Check the devnet programs, state tree, and native SOL interface at a finalized slot.
            <button type="button" className="review-link" onClick={() => void verifyRing()} disabled={checking}>{checking ? 'Checking…' : 'Check devnet'}</button>
            {ringError && <p role="alert">{ringError}</p>}
            {ring && <p role="status">{ring.status === 'verified'
              ? <>Verified at finalized slot {ring.slot?.toLocaleString('en-US')}. <a href={`https://explorer.solana.com/address/${ring.program}?cluster=devnet`} target="_blank" rel="noreferrer">View program ↗</a></>
              : ring.status === 'mismatch' ? 'The cluster or account owners did not match the expected deployment.' : 'Solana devnet did not return the required accounts.'}</p>}
          </li>
          <li><strong>Reconcile a wallet-authorized devnet SOL deposit and withdrawal.</strong> {settlement ? <>
            Verified.
            <p><a href={`https://explorer.solana.com/tx/${settlement.deposit.signature}?cluster=devnet`} target="_blank" rel="noreferrer">Finalized deposit ↗</a>
              {' · '}<a href={`https://explorer.solana.com/tx/${settlement.withdrawal.signature}?cluster=devnet`} target="_blank" rel="noreferrer">Finalized withdrawal ↗</a></p>
            <p>Test wallet shielded balance · {settlement.shieldedAfterDepositLamports / 1_000_000_000} SOL after deposit · {settlement.shieldedAfterWithdrawLamports / 1_000_000_000} SOL after withdrawal</p>
          </> : readiness?.boundDevnetWallet ? 'Awaiting finalized settlement for this wallet.' : 'Verify your wallet to view its settlement receipt.'}</li>
          <li><strong>Review conditional release to Phoenix.</strong>
            <DevnetCollateralReview key={trialCommitment + ':' + readiness?.evidenceId} endpoint={endpoint} token={token} readiness={readiness} trialCommitment={trialCommitment} />
          </li>
        </ol>
      </div>}
    </section>
  );
}

function CheckTable({ checks }: { checks: ReadinessCheck[] }) {
  return <table>
    <thead><tr><th>Check</th><th>Observed</th><th>Required</th></tr></thead>
    <tbody>{checks.map(check => <tr key={check.id} data-passed={check.passed}>
      <th scope="row">{check.label}</th>
      <td>{check.observed === null ? 'Pending' : amount(check.observed, check.unit)}</td>
      <td>{target(check)}</td>
    </tr>)}</tbody>
  </table>;
}
