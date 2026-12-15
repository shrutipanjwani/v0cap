'use client';

import {useEffect,useState} from 'react';

const storageKey='v0cap:theme';

export default function ThemeSwitch({compact=false}:{compact?:boolean}){
  const [light,setLight]=useState(false);
  useEffect(()=>{
    setLight(document.documentElement.dataset.theme==='light');
    function sync(event:StorageEvent){
      if(event.key!==storageKey && event.key!==null)return;
      const value=event.newValue==='light';
      document.documentElement.dataset.theme=value?'light':'dark';
      setLight(value);
    }
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[]);
  function choose(value:boolean){
    const theme=value?'light':'dark';
    document.documentElement.dataset.theme=theme;
    setLight(value);
    try{localStorage.setItem(storageKey,theme);}catch{}
  }
  if(compact)return <button className="docs-theme" type="button" role="switch" aria-checked={!light}
    aria-label={light?'Switch to dark theme':'Switch to light theme'} onClick={()=>choose(!light)}>
    <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      {light?<><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></>:<path d="M20 15a8.5 8.5 0 0 1-11-11A8.5 8.5 0 1 0 20 15Z"/>}
    </svg>
  </button>;
  return <div className="theme-switch" role="group" aria-label="Appearance">
    <button type="button" aria-label="Light mode" title="Light mode" aria-pressed={light} onClick={()=>choose(true)}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></svg>
    </button>
    <button type="button" aria-label="Dark mode" title="Dark mode" aria-pressed={!light} onClick={()=>choose(false)}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M19.5 15.2A8.2 8.2 0 018.8 4.5a8.5 8.5 0 1010.7 10.7Z"/></svg>
    </button>
  </div>;
}
