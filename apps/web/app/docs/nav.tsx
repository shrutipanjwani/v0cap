'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import ThemeSwitch from '../theme-switch';
import { docsGroups, pages } from './topics';

const destinations = [
  ['/docs','Docs'], ['/docs/quickstart','Quickstart'], ['/docs/market-data','Signals'],
  ['/docs/replay','Replay'], ['/docs/access','Agent access'],
];
const demos = [
  ['/arena','Strategy Arena'], ['/terminal','Live markets'], ['/terminal?view=signals','Signal graph'],
];
type Metric = {key:string; name:string; meaning:string};

function SearchIcon(){
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10" cy="10" r="8"/><path d="m16 16 6 6"/></svg>;
}

function Search({metrics}:{metrics:Metric[]}) {
  const router = useRouter();
  const box = useRef<HTMLDialogElement>(null);
  const [query,setQuery] = useState('');
  const [index,setIndex] = useState(0);
  const [mac,setMac] = useState(false);
  const words = query.toLowerCase().trim().split(/\s+/);
  const entries = [...pages, ...metrics.map(m=>({
    href:'/docs/market-data#'+m.key, title:m.name, group:'Signals', description:m.meaning,
  }))];
  const results = entries.filter(item=>{
    const text = [item.title,item.group,item.href,'description' in item?item.description:''].join(' ').toLowerCase().replaceAll('_',' ');
    return words.every(word=>text.includes(word.replaceAll('_',' ')));
  });

  function open(){
    setQuery('');setIndex(0);box.current?.showModal();
    box.current?.querySelector('input')?.focus();
  }
  useEffect(()=>{
    setMac(/Mac|iPhone|iPad/.test(navigator.platform));
    const shortcut=(event:KeyboardEvent)=>{
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){
        event.preventDefault();
        if(box.current?.open)box.current.close();else open();
      }
    };
    document.addEventListener('keydown',shortcut);
    return ()=>document.removeEventListener('keydown',shortcut);
  },[]);
  useEffect(()=>{
    if(box.current?.open)box.current.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});
  },[index,query]);
  return <>
    <button type="button" className="docs-search" onClick={open} aria-label="Search documentation">
      <SearchIcon/> <span>Search</span><kbd>{mac?'⌘':'Ctrl'} K</kbd>
    </button>
    <dialog ref={box} className="docs-dialog" aria-label="Search documentation" onClick={e=>{if(e.target===e.currentTarget)box.current?.close();}}>
      <div>
        <div className="docs-query"><SearchIcon/>
          <input type="search" role="combobox" placeholder="Search documentation" aria-label="Search documentation" aria-expanded="true" aria-controls="docs-matches"
            aria-activedescendant={results.length?'docs-hit-'+index:undefined}
            value={query} onChange={e=>{setQuery(e.target.value);setIndex(0);}}
            onKeyDown={e=>{
              if(!results.length)return;
              if(e.key==='ArrowDown'||e.key==='ArrowUp'){
                e.preventDefault();setIndex((index+(e.key==='ArrowUp'?-1:1)+results.length)%results.length);
              }else if(e.key==='Enter'){
                e.preventDefault();box.current?.close();router.push(results[index].href);
              }
            }}/>
          <button onClick={()=>box.current?.close()}>Esc</button>
        </div>
        <div id="docs-matches" role="listbox" aria-label="Search results">
          {results.map((item,i)=><Link id={'docs-hit-'+i} key={item.href} href={item.href} role="option" aria-selected={i===index}
            onClick={()=>box.current?.close()}><small>{item.group}</small>{item.title}</Link>)}
        </div>
        {!results.length&&<p role="status">No matching pages or signals.</p>}
      </div>
    </dialog>
  </>;
}

export default function DocsNav({metrics}:{metrics:Metric[]}) {
  const path = usePathname();
  const router = useRouter();
  const drawer = useRef<HTMLDialogElement>(null);
  const header = useRef<HTMLElement>(null);
  const [popup,setPopup] = useState<'demos'|'mobile'>();
  useEffect(()=>{
    setPopup(undefined);drawer.current?.close();
    function legacy(){
      if(path!=='/docs')return;
      const hash=location.hash|| (new URLSearchParams(location.search).has('agent')?'#quickstart':'');
      const match = pages.find(page=>page.id && '#'+page.id===hash);
      if(match)router.replace(match.href+location.search);
    }
    legacy();
    window.addEventListener('hashchange',legacy);
    return ()=>window.removeEventListener('hashchange',legacy);
  },[path,router]);
  useEffect(()=>{
    if(!popup)return;
    function dismiss(event:Event){if(!header.current?.contains(event.target as Node))setPopup(undefined);}
    function escape(event:KeyboardEvent){if(event.key==='Escape')setPopup(undefined);}
    document.addEventListener('pointerdown',dismiss);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',escape);};
  },[popup]);

  const contents=<nav aria-label="Documentation pages" className="docs-tree">
    {docsGroups.map(({title,topics})=><details open key={title}>
      <summary>{title}</summary>
      {topics.map(([id,title])=>{
        const href=id?'/docs/'+id:'/docs';
        return <Link key={id} href={href} aria-current={path===href?'page':undefined} onClick={()=>drawer.current?.close()}>{title}</Link>;
      })}
    </details>)}
    <div><strong>Interactive Demos</strong>{demos.map(([href,title])=><Link key={href} href={href}>{title} ↗</Link>)}</div>
  </nav>;
  const links=destinations.map(([href,name])=><Link key={href} href={href} aria-current={path===href?'page':undefined} onClick={()=>setPopup(undefined)}>{name}</Link>);
  const tools=demos.map(([href,name])=><Link key={href} href={href}>{name} ↗</Link>);
  return <>
    <header ref={header} className="docs-header">
      <Link className="docs-logo" href="/docs" aria-label="v0cap docs">v0cap</Link>
      <div className="docs-top">
        <Search metrics={metrics}/>
        <nav aria-label="Main navigation" className="docs-links">
          {links}
          <div className="docs-tools">
            <button aria-expanded={popup==='demos'} onClick={()=>setPopup(popup==='demos'?undefined:'demos')}>Interactive Demos <span className="docs-chevron"/></button>
            {popup==='demos'&&<div className="docs-pop">{tools}</div>}
          </div>
          <div className="docs-appearance"><ThemeSwitch compact/></div>
          <Link href="/" aria-label="v0cap home" title="v0cap home"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M3 10 12 3l9 7v11h-7v-7h-4v7H3z"/></svg></Link>
        </nav>
        <button className="docs-mobile" aria-label="Main navigation" aria-expanded={popup==='mobile'} onClick={()=>setPopup(popup==='mobile'?undefined:'mobile')}>
          <svg width="20" height="20" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d={popup==='mobile'?'M4 4l12 12m0-12L4 16':'M2 4h16M8 10h10M5 16h13'}/></svg>
        </button>
      </div>
      {popup==='mobile'&&<nav className="docs-mobile-menu">{links}{tools}<Link href="/">v0cap home</Link><div>Appearance <ThemeSwitch compact/></div></nav>}
    </header>
    <aside className="docs-side">{contents}</aside>
    <dialog className="docs-drawer" ref={drawer} aria-label="Documentation pages" onClick={e=>{if(e.target===e.currentTarget)drawer.current?.close();}}>
      <div><button onClick={()=>drawer.current?.close()} aria-label="Close menu">×</button>{contents}</div>
    </dialog>
    <button className="docs-menu" onClick={()=>drawer.current?.showModal()}>
      <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h7"/></svg>Menu
    </button>
  </>;
}
