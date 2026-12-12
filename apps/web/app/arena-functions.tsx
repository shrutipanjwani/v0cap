'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

const functions = [
  { code: 'TERM', title: 'Open function terminal', href: '/terminal' },
  { code: 'PUBLIC', title: 'Browse public simulations', href: '/arena' },
  { code: 'ARENA BTC', title: 'Private BTC workspace', href: '/workspace?market=BTC-PERP' },
  { code: 'ARENA SOL', title: 'Private SOL workspace', href: '/workspace?market=SOL-PERP' },
  { code: 'TRACE', title: 'Recorded strategy decision', href: '/round#decision-inspector' },
  { code: 'RUNNERS BTC', title: 'Replay grid and indicator strategies', href: '/workspace/runners' },
  { code: 'TWAP BTC', title: 'Compare immediate and sliced execution', href: '/workspace/execution' },
  { code: 'FILLS BTC', title: 'BTC execution replay', href: '/workspace/fills' },
];

export default function ArenaFunctions() {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [query, setQuery] = useState('');
  const matches = functions.filter(item => (item.code + ' ' + item.title).toLowerCase().includes(query.trim().toLowerCase()));
  function open() { setQuery(''); if (!dialog.current?.open) dialog.current?.showModal(); }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); open(); }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  function go(href: string) {
    dialog.current?.close();
    if (href === '/workspace/fills' && window.location.pathname === href) return;
    router.push(href);
  }
  return <><button className="arena-functions-trigger" type="button" aria-haspopup="dialog" onClick={open}>Functions <kbd>⌘/Ctrl K</kbd></button>
    <dialog className="arena-functions-dialog" ref={dialog} aria-label="Workspace functions">
      <form onSubmit={event => { event.preventDefault(); if (matches.length) go(matches[0].href); }}>
        <input aria-label="Find a function" placeholder="Find a function" autoFocus value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" aria-label="Close functions" onClick={() => dialog.current?.close()}>Esc</button>
      </form>
      {matches.map(item => <button type="button" key={item.code} onClick={() => go(item.href)}><code>{item.code}</code>{item.title}</button>)}
      {!matches.length && <p>No matching function.</p>}
    </dialog></>;
}
