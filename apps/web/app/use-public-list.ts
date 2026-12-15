'use client';
import {useEffect,useState} from 'react';
import {requestArena} from './arena-api';
export function usePublicList<T>(url:string) {
  const [items, setItems] = useState<T[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const list = await requestArena<T[]>(url,{signal:abort.signal});
        if (!abort.signal.aborted) {setItems(list); setFailed(false);}
      } catch {
        if (!abort.signal.aborted) {setFailed(true);}
      } finally { if (!abort.signal.aborted) timer = setTimeout(read,15000); }
    }
    void read();
    return () => {abort.abort(); clearTimeout(timer);};
  },[url]);
  return {items,failed};
}

