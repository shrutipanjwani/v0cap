'use client';
import { useState } from 'react';
import type { ArenaExperiment } from '@market-reps/arena-contract';

type Row = { id:string; label:string; experiment:ArenaExperiment };
const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2});
export default function ExperimentComparison({rows, selected}: {rows:Row[]; selected?:string}) {
  const [choice,setChoice] = useState('');
  const controls = rows.filter(r=>rows.some(candidate=>candidate.experiment.controlId===r.id));
  if (!controls.length) return null;
  const control = controls.find(r=>r.id===choice) ?? controls.find(r=>r.id===selected ||
    r.id===rows.find(candidate=>candidate.id===selected)?.experiment.controlId) ?? controls[0];
  const comparison = [control,...rows.filter(r=>r.experiment.controlId===control.id)];
  const num = (r:Row) => r.experiment.netUsd;
  const score = (r:Row) => r.experiment.markedAt === control.experiment.markedAt ? num(r) : null;
  const ordered = comparison.sort((a,b)=>(score(b)??-Infinity)-(score(a)??-Infinity));
  return <section className="experiment-comparison" aria-label="Compare with a control">
    <header><div><h3>Compare with a control</h3><p>{money.format(control.experiment.allocation)} paper size per strategy · Net P&amp;L includes open positions, fees and settled funding.</p></div>
    <label>Control<select value={control.id} onChange={e=>setChoice(e.target.value)}>
      {controls.map(r=><option key={r.id} value={r.id}>{r.label}</option>)}</select></label></header>
    <div className="board-scroll"><table><thead><tr>{['Current rank','Strategy','Net P&L','Return','Against control'].map(s=><th key={s}>{s}</th>)}</tr></thead>
    <tbody>{ordered.map(r=>{
      const value=score(r), base=score(control);
      return <tr key={r.id}><td>{value===null?'Pending':ordered.findIndex(x=>score(x)===value)+1}</td>
      <th scope="row">{r.label}<small>{r.id===control.id?'Control':'Variant'}</small></th><td>{value===null?'Pending':money.format(value)}</td>
      <td>{value===null?'Pending':(100*value/r.experiment.allocation).toFixed(3)+'%'}</td>
      <td>{r.id===control.id?'Control':value===null || base===null?'Pending':money.format(value-base)}</td></tr>;
    })}</tbody></table></div>
  </section>;
}
