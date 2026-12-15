'use client';
import { useEffect, useState } from 'react';

// Keep the external renderer isolated from the wallet document.
const sceneDocument = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<title>Access animation</title>
<style>html,body,#scene{width:100%;height:100%;margin:0;overflow:hidden;background:transparent}canvas{display:block}</style>
</head><body><div id="scene"></div>
<script src="https://cdn.unicorn.studio/v1.3.2/unicornStudio.umd.js"></script>
<script>
  if (window.UnicornStudio) {
    UnicornStudio.addScene({elementId:'scene',projectId:'FixNvEwvWwbu3QX9qC3F'}).catch(() => {});
  }
</script></body></html>`;

export default function AccessScene() {
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setAnimate(!motion.matches);
    update();
    motion.addEventListener('change', update);
    return () => motion.removeEventListener('change', update);
  }, []);
  return <div className="approval-art" aria-hidden="true">
    {animate && <iframe sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1}
      title="Decorative access animation" srcDoc={sceneDocument}/>}
  </div>;
}
