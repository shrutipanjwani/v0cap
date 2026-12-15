type Book={slot:number;bids:[number,number][];asks:[number,number][]};
export default function BookLevels({book}:{book:Book}){
  return <table aria-label={'Phoenix depth at slot '+book.slot}><thead><tr>{['Bid size','Bid','Ask','Ask size'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{Array.from({length:Math.min(8,Math.max(book.bids.length,book.asks.length))},(_,i)=><tr key={i}>{[book.bids[i]?.[1],book.bids[i]?.[0],book.asks[i]?.[0],book.asks[i]?.[1]].map((v,k)=><td key={k}>{v??'–'}</td>)}</tr>)}</tbody></table>;
}
