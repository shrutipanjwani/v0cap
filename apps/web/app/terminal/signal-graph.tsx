'use client';
import {useState} from 'react';
import type {PhoenixSignalGraph,SignalNode} from '@market-reps/execution/phoenix';

export default function SignalGraph({graph,names,values}:{graph:PhoenixSignalGraph;names:{reference:string;name:string}[];values?:Record<string,number|boolean|null>}){
  const [ref,select]=useState('');
  const output=graph.outputs.find(n=>n.reference===ref)??graph.outputs[0];
  if(!output)return null;
  const nodes=new Map(graph.nodes.map(n=>[n.id,n]));
  function branch(id:string):React.ReactNode{
    const n=nodes.get(id);if(!n)return null;
    const inputs=n.op==='all'?n.inputs:n.op==='threshold'?[n.input]:n.op==='change-bps'?[n.value,n.reference]:[];
    const label=(n:SignalNode)=>n.op==='all'?'All conditions pass':n.op==='threshold'?(n.operator==='gte'?'At least ':'At most ')+n.threshold:
      n.op==='recorded-metric'?n.metric.replaceAll('_',' '):n.op.replaceAll('-',' ');
    const value=values?.[id];
    return <li key={id}><div><span>{label(n)}</span>{value!=null && <b>{typeof value==='number'?Number(value.toFixed(5)):value?'Pass':'Block'}</b>}</div>
      {inputs.length>0 && <ul>{inputs.map(branch)}</ul>}</li>;
  }
  return <section className="dash-box signal-graph"><header><h2>Signal graph</h2><select aria-label="Strategy output" value={output.reference} onChange={e=>select(e.target.value)}>
    {graph.outputs.map(o=><option value={o.reference} key={o.reference}>{names.find(n=>n.reference===o.reference)?.name??o.reference}</option>)}</select></header>
    <ul>{branch(output.entry)}</ul></section>;
}
