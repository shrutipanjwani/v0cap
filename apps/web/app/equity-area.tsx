import {useEffect,useId,useRef} from 'react';

export function equityColor(result:number){
  return result>0?'var(--gain, #86d69a)':result<0?'var(--loss, #ee948b)':'var(--muted)';
}

type Sample={at:number;value:number|null;gap?:number};

// End each polygon at its own last mark. A missing book stays blank, even under the fill.
export function equityPath(points:Sample[],x:(at:number)=>number,y:(value:number)=>number,floor:number,step=false){
  let line='',area='',segment='',origin='',prior:Sample|undefined;
  function finish(){
    if(segment){
      line+=segment;
      area+=segment+'V'+floor+'H'+origin+'Z';
      segment='';
    }
  }
  for(const p of points){
    if(p.value===null){finish();prior=undefined;continue;}
    const px=x(p.at).toFixed(2),py=y(p.value).toFixed(2);
    if(prior&&p.at-prior.at>Math.max(p.gap??Infinity,prior.gap??Infinity))finish();
    if(!segment){
      origin=px;
      segment='M'+px+' '+py+'h0';
    }else segment+=step?'H'+px+'V'+py:'L'+px+' '+py;
    prior=p;
  }
  finish();
  return {line,area};
}

export function EquityArea({area,compact=false}:{area:string;compact?:boolean}){
  const id=useId();
  const pattern=useRef<SVGPatternElement>(null);
  useEffect(()=>{
    const dots=pattern.current;
    const svg=dots?.ownerSVGElement;
    if(!dots||!svg)return;
    // Undo the chart's non-uniform viewBox scaling for the texture alone.
    const observer=new ResizeObserver(([{contentRect:{width,height}}])=>{
      if(!width||!height)return;
      const box=svg.viewBox.baseVal;
      dots.setAttribute('patternTransform','scale('+box.width/width+' '+box.height/height+')');
    });
    observer.observe(svg);
    return ()=>observer.disconnect();
  },[compact]);
  return <g pointerEvents="none" aria-hidden="true">
    <defs>
      <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="currentColor" stopOpacity={compact ? .38 : .5}/>
        <stop offset="1" stopColor="currentColor" stopOpacity="0"/>
      </linearGradient>
      {!compact&&<>
        <pattern ref={pattern} id={id+'-dots'} width="4" height="4" patternUnits="userSpaceOnUse">
          <rect width="4" height="4" fill="white" opacity=".19"/>
          <circle cx="2" cy="2" r=".8" fill="white"/>
        </pattern>
        <mask id={id+'-texture'}><rect width="100%" height="100%" fill={'url(#'+id+'-dots)'}/></mask>
      </>}
    </defs>
    <path d={area} fill={'url(#'+id+')'} mask={compact?undefined:'url(#'+id+'-texture)'}/>
  </g>;
}
