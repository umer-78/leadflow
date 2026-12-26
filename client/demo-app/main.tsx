/**
 * The clinic dashboard as a live demo on the marketing site: the real app,
 * opened straight into the demo clinic with no sign-in. Its API calls are
 * answered in the browser by ./backend.ts, so nothing leaves the page.
 */
import './backend.ts';
import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../App.tsx';
import { ToastProvider } from '../ui.tsx';
import '../index.css';
import './demo.css';

function DemoBar() {
  const ref = useRef<HTMLDivElement>(null);
  // The app's sidebar and phone header sit at the top of the window, so they
  // are pushed down by the bar's height (it wraps onto two lines on phones).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--demo-bar', `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} role="region" aria-label="About this demo" className="sticky top-0 z-50 flex items-center justify-between gap-3 bg-lamp px-4 py-1.5 text-[13px] text-[#15202f] max-lg:py-0">
      <span>
        <b className="font-semibold">Live demo.</b> <span className="hidden sm:inline">The real dashboard with a sample clinic, running in your browser. </span>Reload to start again.
      </span>
      <a href="../" className="tap flex-none font-semibold underline underline-offset-2 hover:no-underline">
        Back to the site
      </a>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <DemoBar />
    <App />
  </ToastProvider>
);
