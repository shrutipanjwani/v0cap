'use client';
import Link from 'next/link';
import {usePathname,useSearchParams} from 'next/navigation';
import {Suspense,createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {requestArena} from './arena-api';
import WalletAccess,{type Identity} from './wallet-access';
import './dashboard.css';
import ThemeSwitch from './theme-switch';

type Asset={mint:string;symbol:string;amount:string};
type Funds={wallet:string;assets:Asset[];asOf:number};
type Account={identity?:Identity;funds?:Funds;failed:boolean;balanceFailed:boolean;refresh:()=>void};
const AccountContext=createContext<Account>({failed:false,balanceFailed:false,refresh:()=>{}});
export const useDashboardAccount=()=>useContext(AccountContext);
const destinations=[
  ['/arena','Arena','M2 17h4v-4h5V9h5V5h6 M2 20h10v-4h6v-4h4'],
  ['/terminal','Terminal','M2 14h5V9h4v9h4V6h4v5h3'],
  ['/your-strategies','Your strategies','M3 4h5v5H3z M8 6.5h5v11h3 M13 6.5h3 M16 4h5v5h-5z M16 15h5v5h-5z'],
  ['/connections','Connections','M2 6h8l4 4h7 M2 18h8l4-4h7 M3 4v4 M3 16v4 M20 8v4 M20 12v4'],
] as const;
const icon=(path:string)=><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path}/></svg>;

function RouteChrome({path,links=false}:{path:string;links?:boolean}){
  const query=useSearchParams();
  const personal=path==='/terminal' && query.get('view')==='workspace' || path==='/arena' && query.has('workspace');
  const active=personal?'/your-strategies':path==='/strategies'?'/arena':path.startsWith('/connect/')?'/connections':path;
  if(links)return destinations.map(([href,name,d])=><Link key={href} href={href} title={name} aria-label={name} aria-current={active===href?'page':undefined}>{icon(d)}<span>{name}</span></Link>);
  return path==='/balances'?'Wallet balances':path==='/docs'?'Documentation':destinations.find(d=>d[0]===active)?.[1]??'Workspace';
}
function Frame({path,children}:{path:string;children:ReactNode}) {
  const [identity,setIdentity]=useState<Identity>(),[funds,setFunds]=useState<Funds>();
  const [failed,setFailed]=useState(false),[balanceFailed,setBalanceFailed]=useState(false);
  const [revision,retry]=useState(0),[open,setOpen]=useState(false);
  const [collapsed,setCollapsed]=useState(false);
  const menuButton=useRef<HTMLButtonElement>(null);
  const refresh=()=>retry(n=>n+1);
  useEffect(()=>{
    try {setCollapsed(localStorage.getItem('v0cap:sidebar')==='compact');} catch {}
  },[]);
  function toggleSidebar(){
    const compact=!collapsed;
    setCollapsed(compact);
    try {localStorage.setItem('v0cap:sidebar',compact?'compact':'full');} catch {}
  }
  useEffect(()=>{
    if(!open)return;
    const close=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){setOpen(false);menuButton.current?.focus();}
    };
    document.addEventListener('keydown',close);
    return ()=>document.removeEventListener('keydown',close);
  },[open]);
  useEffect(()=>{
    const changed=()=>{setIdentity(undefined);setFunds(undefined);refresh();};
    window.addEventListener('v0cap-identity',changed);
    return ()=>window.removeEventListener('v0cap-identity',changed);
  },[]);
  useEffect(()=>{
    const c=new AbortController();setFailed(false);
    requestArena<Identity>('/api/identity',{signal:c.signal}).then(r=>{if(!c.signal.aborted)setIdentity(r);})
      .catch(()=>{if(!c.signal.aborted){setFailed(true);setIdentity(undefined);}});
    return ()=>c.abort();
  },[revision,path]);
  useEffect(()=>{
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    setFunds(undefined);setBalanceFailed(false);
    async function read(){
      try {
        const r=await requestArena<Funds>('/api/identity/balances',{signal:c.signal});
        if(!c.signal.aborted && r.wallet===identity?.wallet){setFunds(r);setBalanceFailed(false);}
      } catch {if(!c.signal.aborted){setFunds(undefined);setBalanceFailed(true);}}
      finally {if(!c.signal.aborted)timer=setTimeout(read,60000);}
    }
    if(identity?.signedIn && identity.wallet)void read();
    return ()=>{c.abort();clearTimeout(timer);};
  },[identity?.signedIn,identity?.wallet,revision]);
  useEffect(()=>setOpen(false),[path]);
  const name=identity?.handle?'@'+identity.handle:identity?.wallet?identity.wallet.slice(0,4)+'…'+identity.wallet.slice(-4):identity?.signedIn?'Your account':'Guest';
  const visibleFunds=funds?.wallet===identity?.wallet?funds:undefined;
  const sol=visibleFunds?.assets.find(a=>a.mint==='native')?.amount;
  const balance=sol!==undefined
    ? Number(sol).toLocaleString(undefined,{maximumSignificantDigits:5})+' SOL'
    : balanceFailed?'Balance unavailable':identity?.wallet?'Reading balance…':'Wallet balances';
  return <AccountContext.Provider value={{identity,funds:visibleFunds,failed,balanceFailed,refresh}}>
    <div className="dashboard internal-app" data-menu={open} data-compact={collapsed}>
      <aside id="dash-sidebar" className="dash-sidebar" onClick={e=>{if((e.target as HTMLElement).closest('a'))setOpen(false);}}>
        <div className="rail-brand"><Link className="dash-brand brand" href="/" aria-label="v0cap home">v0cap</Link>
          <button className="rail-toggle" title={collapsed?'Expand sidebar':'Collapse sidebar'} aria-label={collapsed?'Expand sidebar':'Collapse sidebar'} aria-expanded={!collapsed} onClick={toggleSidebar}>
            {icon('M3 4h18v16H3z M9 4v16 m7-12-3 4 3 4')}</button></div>
        <nav aria-label="Dashboard" className="dash-nav">
          <Suspense fallback={destinations.map(([href,name,d])=><Link key={href} href={href} title={name} aria-label={name}>{icon(d)}<span>{name}</span></Link>)}><RouteChrome path={path} links/></Suspense>
          <details key={path==='/docs'?'docs':'more'} open={path==='/docs'||undefined}><summary>{icon('m6 9 6 6 6-6')}More</summary><Link href="/docs" aria-current={path==='/docs'?'page':undefined}>Documentation</Link></details>
          <Link className="rail-doc-shortcut" href="/docs" title="Documentation" aria-label="Documentation">{icon('M4 4h7l1 2 1-2h7v15h-7l-1 2-1-2H4z M12 6v15')}</Link>
        </nav>
        {!!identity?.workspaces.length && <details className="rail-workspaces" open><summary>Workspaces {icon('m7 10 5 5 5-5')}</summary>
          {identity.workspaces.map(w=><Link key={w.id} href={'/terminal?'+new URLSearchParams({view:'workspace',accountThesis:w.id,market:w.market})} title={w.title}>{icon('M3 7h5v10H3 M21 7h-5v10h5 M10 12h4')}<span>{w.title}</span></Link>)}</details>}
        <div className="dash-account"><Link href="/strategies" className="dash-primary" title="Run a simulation" aria-label="Run a simulation">{icon('M6 12h12 M12 6v12')}<span>Run a simulation</span></Link>
          <div className="dash-profile">
            <span className="dash-avatar" aria-hidden="true">{name.replace('@','').slice(0,2).toUpperCase()}</span>
            <div className="account-lines"><strong>{name}</strong><Link className="dash-balance" href="/balances" aria-label={'Wallet balances, '+balance} title="View wallet balances">{balance}</Link></div>
            <div className="profile-action"><WalletAccess resumeOAuth arenaAfterSignIn compact={!!identity?.signedIn || collapsed}/></div>
          </div>
          <Link className="rail-wallet-shortcut" href="/balances" aria-label="Wallet balances" title="Wallet balances">{icon('M3 6h16v13H3z M13 10h8v5h-8z')}</Link>
        </div>
      </aside>
      <div className="dash-body"><header className="dash-bar">
        <button ref={menuButton} className="dash-mobile-toggle" aria-label={open?'Close navigation':'Open navigation'} aria-expanded={open} aria-controls="dash-sidebar" onClick={()=>setOpen(!open)}>{icon(open?'m6 6 12 12 M18 6 6 18':'M3 6h18M3 12h18M3 18h18')}</button>
        <span className="dash-location"><Suspense><RouteChrome path={path}/></Suspense></span>
        <div className="dash-utilities"><ThemeSwitch/>{path!=='/arena' && <Link href="/arena">{icon(destinations[0][2])}Open Arena</Link>}
        <Link href="/docs" title="Documentation" aria-label="Documentation">{icon('M3 5h5a5 5 0 014 2 5 5 0 014-2h5v13h-5a5 5 0 00-4 2 5 5 0 00-4-2H3z M12 7v13')}</Link></div>
      </header>{children}</div>
    </div></AccountContext.Provider>;
}
export default function Dashboard({children}:{children:ReactNode}) {
  const path=usePathname();
  return path === '/' ? children : <Frame path={path}>{children}</Frame>;
}
