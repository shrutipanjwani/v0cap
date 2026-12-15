'use client';

import {useLayoutEffect, useRef, useState, type PointerEvent} from 'react';
import type {Timeline} from './experiment-timeline';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const clock=(at:number)=>new Date(at).toISOString().slice(11,19);
const palette=['#c6c6cb','#e18291','#a9b4da','#d6ad85','#d87083','#bba4cb'];
export const strategyColor = (index:number) => palette[index % palette.length];
type Props = {decisionHref?:(sequence:number)=>string;timeline:Timeline; start:number; end:number; selected:number; labels:string[]; references:string[]};
type Layer = {y:number; height:number; opacity:number};
type Scene = Props & {width:number;height:number};
const left=10, right=12, pad=8, lane=46;
const duration=700;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const fraction=(at:number,start:number,end:number)=>Math.max(0,Math.min(1,(at-start)/Math.max(1,end-start)));
const xAt=(at:number,s:Scene)=>left+fraction(at,s.start,s.end)*(s.width-left-right);

function geometry(s:Scene):Layer[] {
  const all=s.selected<0;
  const h=s.height-2*pad;
  return s.labels.map((_,i)=>({
    y:all ? pad+h*i/s.labels.length : pad,
    height:all ? h/s.labels.length : h,
    opacity:all || i===s.selected ? 1 : i===0 ? .28 : 0,
  }));
}

function paint(ctx:CanvasRenderingContext2D,s:Scene,layers:Layer[],flight:number) {
  ctx.clearRect(0,0,s.width,s.height);
  let low=0,high=0;
  for(const curve of s.timeline.series) for(const {value} of curve) {low=Math.min(low,value);high=Math.max(high,value);}
  const span=high-low;
  const plotWidth=s.width-left-right;
  for(const [i,curve] of s.timeline.series.entries()) {
    const layer=layers[i];
    if (!curve.length || !layer || layer.opacity<.005) continue;
    const {y,height,opacity}=layer;
    const yAt=(v:number)=>y+15+(height-22)*(span?(high-v)/span:.5);
    const color=strategyColor(i);
    ctx.globalAlpha=opacity;
    ctx.fillStyle='#99999f';
    ctx.font='11px -apple-system, BlinkMacSystemFont, sans-serif';
    if(s.selected===-1) {
      ctx.fillText(s.labels[i],left,y+10);
      ctx.textAlign='right';
      ctx.fillText(usd.format(curve[curve.length-1].value),s.width-right,y+10);
      ctx.textAlign='left';
    }
    ctx.strokeStyle='#353538'; ctx.lineWidth=.65;
    ctx.beginPath();ctx.moveTo(left,yAt(0));ctx.lineTo(s.width-right,yAt(0));ctx.stroke();
    // Realized P&L changes at settlement, so horizontal spans end exactly at the next receipt.
    const path=new Path2D();
    path.moveTo(left,yAt(curve[0].value));
    for(let j=1;j<curve.length;j++) {
      const x=xAt(curve[j].at,s);
      path.lineTo(x,yAt(curve[j-1].value));
      path.lineTo(x,yAt(curve[j].value));
    }
    const lastY=yAt(curve[curve.length-1].value);
    path.lineTo(s.width-right,lastY);
    const area=new Path2D(path);
    area.lineTo(s.width-right,y+height-2);area.lineTo(left,y+height-2);area.closePath();
    const fill=ctx.createLinearGradient(0,y+12,0,y+height);
    fill.addColorStop(0,color+'36');fill.addColorStop(1,color+'02');
    ctx.globalAlpha=opacity*(1-flight);
    ctx.fillStyle=fill;ctx.fill(area);ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.stroke(path);
    if(flight>.001) {
      let sample=0;
      ctx.fillStyle=color;ctx.globalAlpha=opacity*flight;
      for(let x=0,j=0;x<=plotWidth;x+=2.8,j++) {
        const at=s.start+x/plotWidth*(s.end-s.start);
        while(sample+1<curve.length && curve[sample+1].at<=at) sample++;
        const angle=j*2.39996+i;
        ctx.fillRect(left+x+Math.cos(angle)*flight*6,yAt(curve[sample].value)+Math.sin(angle)*flight*(4+j%8),1.35,1.35);
      }
    }
    ctx.globalAlpha=opacity;ctx.fillStyle=color;ctx.beginPath();ctx.arc(s.width-right,lastY,2.5,0,Math.PI*2);ctx.fill();
  }
  ctx.globalAlpha=1;
  ctx.fillStyle='#74747a';
  let previousTick=-Infinity;
  for (const event of s.timeline.decisions) {
    const x=xAt(event.at,s);
    if (x-previousTick<7) continue;
    ctx.fillRect(x,s.height-3,1,3);
    previousTick=x;
  }
}

export default function ExperimentTrace(props:Props) {
  const {timeline, start, end, selected, labels, references}=props;
  const canvas=useRef<HTMLCanvasElement>(null);
  const update=useRef<((p:Props)=>void)|null>(null);
  const [cursor,setCursor]=useState<number|null>(null);
  const [pinned,pin]=useState<null|{at:number;sequence:number}>(null);
  const [width,setWidth]=useState(0);
  useLayoutEffect(()=>{
    const node=canvas.current!;
    const ctx=node.getContext('2d');
    if(!ctx) return;
    let scene:Scene={...props,width:1,height:1};
    let current:Layer[]=[], from:Layer[]=[], destination:Layer[]=[];
    let frame=0, began=0;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    function render(now:number) {
      const t=began?Math.min(1,(now-began)/duration):1;
      const progress=t*t*(3-2*t);
      current=destination.map((b,i)=>{
        const a=from[i] ?? b;
        return {y:mix(a.y,b.y,progress),height:mix(a.height,b.height,progress),opacity:mix(a.opacity,b.opacity,progress)};
      });
      paint(ctx!,scene,current,Math.sin(t*Math.PI)**2);
      frame=t<1?requestAnimationFrame(render):0;
      if(!frame) began=0;
    }
    function settle() {cancelAnimationFrame(frame);began=0;render(performance.now());}
    function resize() {
      const box=node.getBoundingClientRect();
      scene={...scene,width:box.width,height:box.height};
      setWidth(box.width);
      const dpr=Math.min(3,devicePixelRatio || 1);
      node.width=Math.round(box.width*dpr);node.height=Math.round(box.height*dpr);
      ctx!.setTransform(dpr,0,0,dpr,0,0);destination=geometry(scene);settle();
    }
    update.current=(next)=>{
      const changed=scene.selected!==next.selected;
      scene={...scene,...next};
      destination=geometry(scene);
      if(changed && !reduced.matches) {from=current;began=performance.now();}
      cancelAnimationFrame(frame);render(performance.now());
    };
    const observer=new ResizeObserver(resize);observer.observe(node);resize();
    reduced.addEventListener('change',settle);
    return ()=>{cancelAnimationFrame(frame);observer.disconnect();reduced.removeEventListener('change',settle);update.current=null;};
  },[]);
  useLayoutEffect(()=>{update.current?.(props);},[selected, timeline, start, end, labels, references]);
  const events=timeline.decisions;
  function point(e:PointerEvent<HTMLDivElement>) {
    if(!events.length) return;
    const rect=e.currentTarget.getBoundingClientRect();
    const at=start+(end-start)*Math.max(0,Math.min(1,(e.clientX-rect.left-left)/(rect.width-left-right)));
    let lo=0,hi=events.length-1;
    while(lo<hi) {const mid=(lo+hi)>>1;if(events[mid].at<at) lo=mid+1;else hi=mid;}
    if(lo>0 && at-events[lo-1].at<events[lo].at-at) lo--;
    setCursor(lo);
    if(e.type==='pointerdown')pin(events[lo]);
  }
  const event=cursor===null?undefined:events[cursor];
  const x=event?left+fraction(event.at,start,end)*(width-left-right):0;
  const readings=event?.readings.filter(r=>selected===-1 || r.reference===references[selected]);
  const groups=new Map<string,{action:string;reason:string;members:string[]}>();
  for (const reading of readings ?? []) {
    const label=labels[references.indexOf(reading.reference)];
    const key=reading.action+' '+reading.reason;
    const group=groups.get(key) ?? {action:reading.action,reason:reading.reason,members:[]};
    group.members.push(label);
    groups.set(key,group);
  }
  return <figure className="exp-trace"><div className="exp-plot" style={{height:Math.max(230,labels.length*lane+2*pad)}}
    tabIndex={0} role="group" aria-label="Realized paper profit and loss. Use arrow keys to inspect decisions."
    onPointerMove={point} onPointerDown={point} onPointerLeave={e=>{if(e.pointerType!=='touch') setCursor(null);}}
    onFocus={()=>setCursor(events.length?events.length-1:null)} onBlur={()=>setCursor(null)}
    onKeyDown={e=>{
      if(e.key==='Enter' && event){pin(event);return;}
      if(e.key==='Escape'){setCursor(null);return;}
      if(!events.length || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();setCursor(i=>e.key==='Home'?0:e.key==='End'?events.length-1:
        Math.max(0,Math.min(events.length-1,(i ?? events.length-1)+(e.key==='ArrowRight'?1:-1))));
    }}>
    <canvas ref={canvas} role="img" aria-label={selected===-1?labels.length+' strategy P&L histories on a shared time and dollar scale':labels[selected]+' realized paper P&L'}/>
    {event && <><span className="exp-crosshair" style={{left:x}}/><div role="tooltip" className="exp-hover"
      style={{left:Math.max(3,Math.min(width-250,x+(x<width/2?10:-250)))}}>
      <time>{new Date(event.at).toISOString().slice(11,23)} UTC</time>
      {Array.from(groups,([key,{action,reason,members}])=><div key={key}><b>{action && action+' · '}{members.length===labels.length?'All '+members.length+' variants':members.join(' / ')}</b><span>{reason}</span></div>)}
      {readings?.[0]?.dispersion!==undefined && <small>{readings[0].dispersion.toFixed(2)} bps observed</small>}
    </div></>}
    </div><figcaption><span>{clock(start)} UTC</span>{props.decisionHref && pinned && <a href={props.decisionHref(pinned.sequence)}>Inspect {clock(pinned.at)} decision</a>}<span>{clock(end)} UTC</span></figcaption></figure>;
}
