'use client';
import { useEffect } from 'react';
export default function EmbeddedFunction() {
  useEffect(() => {
    if (!window.frameElement?.classList.contains('terminal-function')) return;
    const root = document.documentElement;
    root.classList.add('in-terminal');
    return () => root.classList.remove('in-terminal');
  }, []);
  return null;
}
