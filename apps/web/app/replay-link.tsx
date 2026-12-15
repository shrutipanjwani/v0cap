'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { requestArena } from './arena-api';
import WalletAccess, { type Identity } from './wallet-access';

export function ReplayAccess({ children, background, target, dismiss, purpose='replay' }: {
  children: ReactNode; background?: ReactNode; target?: string; dismiss: () => void; purpose?: 'fork'|'replay';
}) {
  const [status, setStatus] = useState<'checking'|'guest'|'signed-in'|'unavailable'>('checking');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    requestArena<Identity>('/api/identity', {signal:controller.signal}).then(identity => {
      if (!controller.signal.aborted) setStatus(identity.signedIn ? 'signed-in' : 'guest');
    }).catch(() => { if (!controller.signal.aborted) setStatus('unavailable'); });
    const changed = () => { controller.abort(); refresh(n => n + 1); };
    window.addEventListener('v0cap-identity', changed);
    return () => { controller.abort(); window.removeEventListener('v0cap-identity', changed); };
  }, [revision]);
  if (status === 'signed-in') return children;
  return <>{background}
    {status === 'guest' && <WalletAccess prompt={{
      title: purpose === 'fork' ? 'Sign in to fork this strategy' : 'Sign in to try this replay',
      target: target ?? location.pathname + location.search,
      dismiss,
    }}/>}
    {status === 'unavailable' && <RetryDialog retry={() => refresh(n => n+1)} dismiss={dismiss}/>}
  </>;
}

function RetryDialog({ retry, dismiss }: {retry:()=>void; dismiss:()=>void}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className="wallet-dialog" ref={ref} onCancel={dismiss} aria-label="Account unavailable">
    <p>Could not check your account.</p><button onClick={retry}>Retry</button> <button onClick={dismiss}>Close</button>
  </dialog>;
}

function OpenReplay({ href }: {href:string}) {
  const router = useRouter();
  useEffect(() => { router.push(href); }, [router, href]);
  return null;
}

export default function ReplayLink({ href, children, className }: {href:string; children:ReactNode; className?:string}) {
  const [opening, setOpening] = useState(false);
  const link = useRef<HTMLAnchorElement>(null);
  return <><Link ref={link} className={className} href={href} prefetch={false} onNavigate={event => {
    event.preventDefault(); setOpening(true);
  }}>{children}</Link>
    {opening && <ReplayAccess target={href} purpose={href.includes('?fork=')?'fork':'replay'}
      dismiss={() => {setOpening(false); link.current?.focus({preventScroll:true});}}>
      <OpenReplay href={href}/>
    </ReplayAccess>}
  </>;
}
