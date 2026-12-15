'use client';
import {useEffect,useState,type ReactNode} from 'react';
import WalletAccess, {type Identity} from './wallet-access';
import {requestArena} from './arena-api';

export default function ReplayGate({children}:{children:ReactNode}) {
  const [state,setState]=useState<'checking'|'signed-in'|'guest'|'unavailable'>('checking');
  const [revision,retry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    requestArena<Identity>('/api/identity',{signal:controller.signal}).then(identity=>{
      if(!controller.signal.aborted)setState(identity.signedIn?'signed-in':'guest');
    }).catch(()=>{if(!controller.signal.aborted)setState('unavailable');});
    function changed(){controller.abort();setState('checking');retry(n=>n+1);}
    window.addEventListener('v0cap-identity',changed);
    return ()=>{controller.abort();window.removeEventListener('v0cap-identity',changed);};
  },[revision]);
  if(state==='signed-in')return children;
  return <section className="replay-gate"><a href="/strategies">‹ Strategies</a>
    <h1>{state==='checking'?'Opening replay':state==='guest'?'Sign in to try this replay':'Account service unavailable'}</h1>
    {state==='guest' && <><p>Your selected strategy will open after sign-in.</p><WalletAccess/></>}
    {state==='unavailable' && <button onClick={()=>retry(n=>n+1)}>Retry</button>}</section>;
}
