'use client';
import { useEffect, useState } from 'react';

export default function Outline({headings}:{headings:{id:string;title:string}[]}){
  const [active,setActive]=useState('');
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    const elements=headings.map(h=>document.getElementById(h.id));
    function update(){
      const bottom=window.scrollY>0 && window.scrollY+window.innerHeight>=document.documentElement.scrollHeight-2;
      const current=bottom?elements.at(-1):elements.filter(el=>el&&el.getBoundingClientRect().top<=130).at(-1);
      setActive(current?.id??'');
    }
    update();
    window.addEventListener('scroll',update,{passive:true});
    window.addEventListener('resize',update);
    return ()=>{window.removeEventListener('scroll',update);window.removeEventListener('resize',update);};
  },[headings]);
  useEffect(()=>{
    if(!open)return;
    function close(event:KeyboardEvent){if(event.key==='Escape')setOpen(false);}
    document.addEventListener('keydown',close);
    return ()=>document.removeEventListener('keydown',close);
  },[open]);
  const links=headings.map(h=><a key={h.id} aria-current={active===h.id?'location':undefined} href={'#'+h.id} onClick={()=>setOpen(false)}>{h.title}</a>);
  return <>
    <div className="docs-local">
      <button onClick={()=>setOpen(!open)} aria-expanded={open}>On this page <span className="docs-chevron"/></button>
      {open&&<>
        <button className="docs-shade" aria-label="Close outline" onClick={()=>setOpen(false)}/>
        <nav aria-label="On this page">{links}<a href="#article" onClick={()=>setOpen(false)}>Return to top</a></nav>
      </>}
    </div>
    <aside className="docs-outline"><nav aria-label="On this page"><strong>On this page</strong>{links}</nav></aside>
  </>;
}
