'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { requestArena } from '../arena-api';
import { useDashboardAccount } from '../dashboard';

import { useRef } from 'react';
import { deviceWorkspaces } from '../thesis-access';
import WalletAccess from '../wallet-access';
import DecisionTraceViewer from '../decision-trace';

type Run = {
  id: string;
  market: string;
  status: string;
  startedAt?: number;
  names: { name: string; reference?: string }[];
  commitment?: string;
  windows?: number[];
};
type Source = { workspace: string; title: string; run: Run };

export function workspaceToken(id: string, owned: boolean) {
  if (!owned)
    try {
      return deviceWorkspaces().find((w) => w.id === id)?.token ?? 'wallet-session';
    } catch {}
  return 'wallet-session';
}
const directory = (workspace: string, token: string, signal: AbortSignal) =>
  requestArena<Run[]>('/api/theses/' + encodeURIComponent(workspace) + '/inspector', {
    headers: { Authorization: 'Bearer ' + token },
    signal,
  });

export function DecisionSource({ run, selection }: { run?: string; selection?: string }) {
  const { identity } = useDashboardAccount();
  const [open, toggle] = useState(false),
    [query, search] = useState(''),
    [sources, set] = useState<Source[]>([]);
  const [busy, load] = useState(false),
    [errors, fail] = useState(0),
    [retry, refresh] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const owner = JSON.stringify([
    identity?.wallet,
    identity?.signedIn,
    identity?.workspaces.map(({ id, title }) => ({ id, title })),
  ]);
  useEffect(() => {
    set([]);
    fail(0);
    if (!open) return;
    const c = new AbortController();
    const spaces = new Map<string, { title: string; token: string }>();
    try {
      for (const w of deviceWorkspaces()) if (w?.id && w.token) spaces.set(w.id, w);
    } catch {}
    const list: { id: string; title: string }[] = JSON.parse(owner)[2] ?? [];
    for (const w of list) spaces.set(w.id, { title: w.title, token: 'wallet-session' });
    load(true);
    const queue = [...spaces];
    async function read() {
      while (queue.length && !c.signal.aborted) {
        const [workspace, { title, token }] = queue.shift()!;
        try {
          const rows = await directory(workspace, token, c.signal);
          if (!c.signal.aborted)
            set((old) =>
              [...old, ...rows.map((run) => ({ workspace, title, run }))].sort(
                (a, b) => (b.run.startedAt ?? 0) - (a.run.startedAt ?? 0),
              ),
            );
        } catch {
          if (!c.signal.aborted) fail((n) => n + 1);
        }
      }
    }
    void Promise.all(Array.from({ length: 4 }, read)).then(() => {
      if (!c.signal.aborted) load(false);
    });
    return () => c.abort();
  }, [owner, open, retry]);
  const needle = query.trim().toLowerCase();
  const match = (s: string) => s.toLowerCase().includes(needle);
  const results = sources.flatMap(({ workspace, title, run: r }) =>
    r.names.flatMap((v, i) => {
      if (!match([title, r.market, r.status, v.name, r.id].join(' '))) return [];
      const args = new URLSearchParams({
        view: 'signals',
        workspace,
        [r.commitment ? 'round' : 'run']: r.id,
        selection: String(i),
      });
      const current = r.id === run && Number(selection ?? 0) === i;
      return [
        <Link
          key={args.toString()}
          prefetch={false}
          href={'/terminal?' + args}
          aria-current={current ? 'page' : undefined}
          onClick={() => dialog.current?.close()}
        >
          <span>
            <b>{v.name}</b>
            <small>
              {r.market} · {title}
            </small>
          </span>
          <span>
            {r.status}
            <small>
              {r.startedAt
                ? new Date(r.startedAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
                : r.id.slice(0, 8)}
            </small>
          </span>
        </Link>,
      ];
    }),
  );
  return (
    <div className="di-source">
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          search('');
          toggle(true);
          dialog.current?.showModal();
          dialog.current?.querySelector('input')?.focus();
        }}
      >
        Your strategies{' '}
        <svg width="12" height="10" viewBox="0 0 12 10" aria-hidden>
          <path d="M2 3l4 4 4-4" fill="none" stroke="currentColor" />
        </svg>
      </button>
      <dialog
        ref={dialog}
        className="di-picker"
        aria-label="Your strategies"
        onClose={() => toggle(false)}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <div>
          <header>
            <strong>Your strategies</strong>
            <button aria-label="Close strategies" onClick={() => dialog.current?.close()}>
              ×
            </button>
          </header>
          <input
            type="search"
            aria-label="Search strategies"
            placeholder="Search strategy, market or workspace"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <section>
            {results}
            {busy && <p role="status">Loading runs…</p>}
            {!!errors && (
              <p>
                {errors} workspace(s) unavailable.{' '}
                <button onClick={() => refresh((n) => n + 1)}>Retry</button>
              </p>
            )}
            {!busy && !results.length && !errors && (
              <p>
                {needle
                  ? 'No matching strategies.'
                  : identity?.signedIn
                    ? 'Start a paper run to inspect its decisions.'
                    : 'Sign in to inspect your paper runs.'}
              </p>
            )}
            {match('SOL-PERP momentum example') && (
              <Link
                href="/terminal?view=signals"
                aria-current={!run ? 'page' : undefined}
                onClick={() => dialog.current?.close()}
              >
                <span>
                  <b>SOL momentum</b>
                  <small>SOL-PERP · Public example</small>
                </span>
                <span>Recorded</span>
              </Link>
            )}
          </section>
          <footer>
            <Link href="/your-strategies">Manage strategies</Link>
            {!identity?.signedIn && open && <WalletAccess />}
          </footer>
        </div>
      </dialog>
    </div>
  );
}

export function SavedRound({
  workspace,
  round,
  selection,
}: {
  workspace: string;
  round: string;
  selection?: string;
}) {
  const { identity } = useDashboardAccount();
  const token = workspaceToken(workspace, !!identity?.workspaces.some((w) => w.id === workspace));
  const [run, set] = useState<Run>(),
    [error, fail] = useState(''),
    [at, choose] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    set(undefined);
    fail('');
    void directory(workspace, token, c.signal)
      .then((rows) => {
        if (c.signal.aborted) return;
        const r = rows.find((row) => row.id === round && row.commitment);
        if (!r?.windows?.length) throw Error('No recorded windows for this round.');
        set(r);
        choose(r.windows[0]);
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [workspace, round, token, identity?.signedIn, identity?.wallet]);
  const v = run?.names[Number(selection ?? 0)];
  const path =
    run?.commitment && v?.reference
      ? '/api/theses/' +
        encodeURIComponent(workspace) +
        '/rounds/' +
        encodeURIComponent(round) +
        '/decision-trace?' +
        new URLSearchParams({ commitment: run.commitment, reference: v.reference, windowStartAt: String(at) })
      : '';
  return (
    <main className="md-desk md-view di-page">
      <header className="di-header">
        <strong>{v?.name} · Recorded round</strong>
        <DecisionSource run={round} selection={selection} />
      </header>
      {error ? (
        <p role="alert">{error}</p>
      ) : path ? (
        <>
          <label>
            Window{' '}
            <select value={at} onChange={(e) => choose(Number(e.target.value))}>
              {run?.windows?.map((w) => (
                <option key={w} value={w}>
                  {utc(w)}
                </option>
              ))}
            </select>
          </label>
          <DecisionTraceViewer key={path} path={path} token={token} initialOpen />
        </>
      ) : (
        <p>{run ? 'Strategy unavailable.' : 'Loading round…'}</p>
      )}
    </main>
  );
}

type Step = { at: number; id: number; event: string; href: string; split?: boolean };
export const utc = (at: number) => new Date(at).toISOString().slice(11, 23) + ' UTC';
export function DecisionNav({
  steps,
  index,
  prev,
  next,
  latest,
  caption,
  packets = false,
}: {
  steps: Step[];
  index: number;
  prev?: string;
  next?: string;
  latest?: string;
  caption: string;
  packets?: boolean;
}) {
  const router = useRouter();
  const back = prev ?? (packets ? undefined : steps[index - 1]?.href),
    forward = next ?? (packets ? undefined : steps[index + 1]?.href);
  useEffect(() => {
    function move(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.shiftKey ||
        (e.target instanceof Element &&
          e.target.closest('input,textarea,select,[contenteditable=true],[role=slider],dialog'))
      )
        return;
      const href = e.key === 'ArrowLeft' ? back : e.key === 'ArrowRight' ? forward : null;
      if (href) {
        e.preventDefault();
        router.replace(href, { scroll: false });
      }
    }
    window.addEventListener('keydown', move);
    return () => window.removeEventListener('keydown', move);
  }, [router, back, forward]);
  const [hover, peek] = useState<number>();
  const now = steps[index],
    focus = steps.find((s) => s.id === hover) ?? now;
  if (!now) return null;
  return (
    <nav className="di-navigation" aria-label="Decision navigation">
      <div>
        <span>{caption}</span>
        <strong>{utc(now.at)}</strong>
        <div className="mk-spacer" />
        {latest && (
          <Link replace scroll={false} href={latest}>
            Follow latest
          </Link>
        )}
        <button
          disabled={!back}
          aria-label="Previous packet"
          title="Previous (←)"
          onClick={() => back && router.replace(back, { scroll: false })}
        >
          ←
        </button>
        <button
          disabled={!forward}
          aria-label="Next packet"
          title="Next (→)"
          onClick={() => forward && router.replace(forward, { scroll: false })}
        >
          →
        </button>
      </div>
      <div className="di-strip" onMouseLeave={() => peek(undefined)}>
        {steps.map((s) => (
          <Link
            replace
            scroll={false}
            prefetch={false}
            key={s.id}
            href={s.href}
            onMouseEnter={() => peek(s.id)}
            onFocus={() => peek(s.id)}
            onBlur={() => peek(undefined)}
            aria-label={utc(s.at) + ' · ' + s.event}
            aria-current={s === now ? 'step' : undefined}
            data-split={s.split}
          />
        ))}
      </div>
      <div className="di-legend">
        <span>
          {utc(focus.at)} · {focus.event}
        </span>
        {steps.some((s) => s.split) && <span>Signal disagreement</span>}
      </div>
    </nav>
  );
}
