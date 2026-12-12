import Link from 'next/link';
import { isArenaMarket } from '@market-reps/arena-contract';
import EventReview from './review';

type Query = Record<string, string | string[] | undefined>;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export default async function TracePage({ searchParams }: { searchParams: Promise<Query> }) {
  const { market, thesis, round, commitment, reference, windowStartAt, event } = await searchParams;
  const valid = isArenaMarket(market) && typeof thesis === 'string' && uuid.test(thesis) && typeof round === 'string' && uuid.test(round) &&
    typeof commitment === 'string' && /^[a-f0-9]{64}$/.test(commitment) && typeof reference === 'string' && /^[a-z0-9:-]{1,60}$/.test(reference) &&
    typeof windowStartAt === 'string' && /^\d{1,15}$/.test(windowStartAt) && typeof event === 'string' && /^\d{1,12}$/.test(event);
  return <main className="shell trace-review"><Link href={'/workspace' + (isArenaMarket(market) ? '?market=' + encodeURIComponent(market) : '')}>Back to Arena</Link>
    <h1>Decision trace</h1>{valid ? <EventReview market={market} thesisId={thesis} sequence={Number(event)}
      path={'/api/theses/' + thesis + '/rounds/' + round + '/decision-trace?' + new URLSearchParams({ commitment, reference, windowStartAt })} />
      : <p role="alert">This event link is incomplete. Select a saved decision in Arena.</p>}</main>;
}
