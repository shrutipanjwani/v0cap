'use client';
import { useLayoutEffect, useRef } from 'react';

// Only ledger values appear in the transition, including when a user switches twice quickly.
export default function SwitchingFigure({value}:{value:string}) {
  const outgoing=useRef<HTMLSpanElement>(null);
  const incoming=useRef<HTMLSpanElement>(null);
  const previous=useRef(value);
  useLayoutEffect(()=>{
    const old=previous.current;
    previous.current=value;
    if(old===value || !outgoing.current || !incoming.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    outgoing.current.textContent=old;
    const options={duration:360,easing:'cubic-bezier(.22,.72,.21,1)'};
    const leave=outgoing.current.animate([{opacity:.88,transform:'translateY(0)'},{opacity:0,transform:'translateY(-60%)'}],options);
    const enter=incoming.current.animate([{opacity:0,transform:'translateY(58%)'},{opacity:1,transform:'translateY(0)'}],options);
    return ()=>{leave.cancel();enter.cancel();};
  },[value]);
  return <span className="switching-figure"><span aria-hidden="true" ref={outgoing}/><span ref={incoming}>{value}</span></span>;
}
