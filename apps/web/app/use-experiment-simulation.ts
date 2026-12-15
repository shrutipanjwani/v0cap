'use client';

import { useEffect, useState } from 'react';
import type { BtcExperiment, LabDraft } from '@market-reps/arena-contract';
import { requestArena } from './arena-api';
import type { PaperVariant } from './continuous-paper';
import { experimentTimeline, type LedgerEntry, type Timeline } from './experiment-timeline';

export const sessionHeaders = { Authorization: 'Bearer wallet-session' };
type Run = {
  id: string; market: string; status: string; lockedAt: number; notionalUsd: number;
  btc?:BtcExperiment;
  strategies?: { draft: LabDraft }[];
  summary: { readings?: Timeline['decisions']; lastAt: number; lastBookAt: number | null; missingFunding: number; bookAvailable: boolean; variants: PaperVariant[] } | null;
};
type Page = { entries: LedgerEntry[]; next: number | null };
type Simulation = { run: Run; timeline?: Timeline; packet?: LedgerEntry };
type Load = { data?: Simulation; error?: string; needsLogin?: boolean };

export function useExperimentSimulation(workspace: string | undefined, endpoint: string, limits: string, sequence?: string, market?: string) {
  const [state, setState] = useState<Load>({});
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision(n => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, headers: sessionHeaders };
    let timer: ReturnType<typeof setTimeout>;
    let builder: ReturnType<typeof experimentTimeline> | undefined;
    let newest = 0;
    let timeline: Timeline | undefined;
    setState({});
    async function read() {
      try {
        if (workspace && !endpoint) {
          const base = '/api/theses/' + encodeURIComponent(workspace);
          const { experiments } = await requestArena<{ experiments: { id: string }[] }>(base + '/experiments', options);
          if (!controller.signal.aborted) {
            const target = experiments[0]
              ? '/arena?' + new URLSearchParams({workspace, run: experiments[0].id})
              : '/terminal?' + new URLSearchParams({view:'workspace', accountThesis:workspace, market:market || 'SOL-PERP'});
            window.location.replace(target);
          }
          return;
        }
        const ledgerUrl = endpoint + '/ledger';
        const before = sequence ? '?before=' + (Number(sequence) + 1) : '';
        const {run, ledger} = workspace
          ? await Promise.all([requestArena<{run: Run}>(endpoint, options), requestArena<Page>(ledgerUrl + before, options)])
              .then(([result, ledger]) => ({run: result.run, ledger}))
          : await requestArena<{run: Run; ledger: Page}>('/api/arena/dispersion-replay?limits=' + encodeURIComponent(limits), options);
        if (controller.signal.aborted) return;
        if (sequence) {
          setState({data:{run, packet:ledger.entries.find(e => e.sequence === Number(sequence))}});
          return;
        }
        if (run.summary?.variants.length && !run.btc) {
          if (!builder) {
            builder = experimentTimeline(run.summary.variants.map(v => v.reference), run.lockedAt);
            setState({data:{run}});
          }
          const additions: LedgerEntry[] = [];
          let page = ledger;
          while (true) {
            for (const entry of page.entries) {
              if (entry.sequence <= newest) break;
              const {decisions, accounts, funding} = entry.changes;
              const windows = entry.changes.windows?.map(({slot, decision_at, actions}) => ({slot, decision_at, actions}));
              additions.push({sequence:entry.sequence, at:entry.at, changes:{decisions, accounts, funding, windows}});
            }
            if (page.next === null || page.next <= newest) break;
            page = await requestArena<Page>(ledgerUrl + '?before=' + page.next, options);
          }
          if (controller.signal.aborted) return;
          timeline = builder.append(additions.reverse());
          newest = ledger.entries[0]?.sequence ?? newest;
        }
        setState({data:{run, timeline}});
        if (workspace && run.status === 'running') timer = setTimeout(read, 5000);
      } catch (e) {
        if (controller.signal.aborted) return;
        const status = (e as {status?:number}).status;
        const denied = status === 401 || (!!workspace && status === 403);
        setState(previous => ({data:denied ? undefined : previous.data, needsLogin:denied,
          error:e instanceof Error ? e.message : 'Unable to load experiment.'}));
        if (!denied && workspace) timer = setTimeout(read, 5000);
      }
    }
    void read();
    const identityChanged = () => { controller.abort(); setState({}); reload(); };
    window.addEventListener('v0cap-identity', identityChanged);
    return () => { controller.abort(); clearTimeout(timer); window.removeEventListener('v0cap-identity', identityChanged); };
  }, [workspace, endpoint, limits, sequence, revision, market]);
  return {...state, reload};
}
