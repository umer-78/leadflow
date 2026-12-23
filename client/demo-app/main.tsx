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
    <div ref={ref} className="sticky top-0 z-50 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-teal-900 px-4 py-2 text-center text-[13px] text-teal-50">
      <span>
        <b className="font-semibold text-white">Live demo.</b> The real LeadFlow dashboard, running in your browser on a sample clinic. Changes reset when you reload.
      </span>
      <a href="../" className="font-semibold text-white underline underline-offset-2 hover:no-underline">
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
