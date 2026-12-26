// The home page's small parts: the picture tabs, the follow-up that stops, the sums, and the 3D clinic once there is time for it.
(() => {
  const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

  // Pictures of the dashboard, as tabs that work with the arrow keys.
  for (const tabs of document.querySelectorAll('[role=tablist]')) {
    const all = [...tabs.querySelectorAll('[role=tab]')];
    const choose = (tab, focus) => {
      for (const t of all) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
      }
      if (focus) tab.focus();
    };
    tabs.addEventListener('click', (e) => {
      const tab = e.target.closest('[role=tab]');
      if (tab) choose(tab);
    });
    tabs.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      choose(all[(all.indexOf(document.activeElement) + step + all.length) % all.length], true);
    });
  }

  // The follow-up week: pick when the patient does something and the rest is called off.
  const week = document.getElementById('week');
  if (week) {
    const beats = [...week.querySelectorAll('[data-day]')];
    const said = document.getElementById('week-said');
    const buttons = [...document.querySelectorAll('[data-stop]')];
    const LINES = {
      never: 'Nobody answered, so all four go out, and then it stops for good.',
      reply: 'The patient writes back on day 2. Days 3 and 7 are never sent.',
      book: 'The patient books on day 1. Everything after that is called off.',
      out: 'The patient asks to stop on day 4. Day 7 is never sent, and nothing else ever is.',
    };
    const show = (button) => {
      const day = Number(button.dataset.day2 ?? 99);
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
      for (const beat of beats) beat.classList.toggle('off', Number(beat.dataset.day) > day);
      said.textContent = LINES[button.dataset.stop];
    };
    for (const b of buttons) b.addEventListener('click', () => show(b));
  }

  // The sums, all from the visitor's own numbers.
  const sums = document.getElementById('sums');
  if (sums) {
    const field = (name) => sums.elements.namedItem(name);
    const out = (name, text) => (document.querySelector(`[data-out=${name}]`).textContent = text);
    const work = () => {
      const [asks, late, win, value] = ['asks', 'late', 'win', 'value'].map((n) => Math.max(0, Number(field(n).value) || 0));
      const lateAsks = asks * 4.33 * (late / 100);
      const visits = lateAsks * (win / 100);
      out('late', `${late}%`);
      out('win', `${win}%`);
      out('lateasks', String(Math.round(lateAsks)));
      out('visits', visits < 10 ? String(Math.round(visits * 10) / 10) : String(Math.round(visits)));
      out('total', money(visits * value));
    };
    sums.addEventListener('input', work);
    sums.addEventListener('submit', (e) => e.preventDefault());
    work();
  }

  // The 3D clinic is a big file, so the page comes first.
  const night = document.getElementById('night');
  if (night) {
    const load = () => {
      const s = document.createElement('script');
      s.type = 'module';
      s.src = 'assets/front-desk.js';
      document.body.append(s);
    };
    const soon = () => ('requestIdleCallback' in window ? requestIdleCallback(load, { timeout: 1500 }) : setTimeout(load, 300));
    if (document.readyState === 'complete') soon();
    else addEventListener('load', soon, { once: true });
  }
})();
