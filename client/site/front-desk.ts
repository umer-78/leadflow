/**
 * Runs the night on the home page: the clock, the slider, the words and the 3D
 * clinic. Without WebGL the picture stays and the words still tell the story.
 */
import { END, START, STOPS, moment } from './night.ts';
import { createScene } from './scene.ts';

/** The night's minutes that pass in one second of playing. */
const SPEED = 62;

function start(root: HTMLElement) {
  const canvas = root.querySelector('canvas')!;
  const get = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-night=${name}]`)!;
  const slider = get<HTMLInputElement>('slider');
  const play = get<HTMLButtonElement>('play');
  const clock = get('clock');
  const status = get('status');
  const line = get('line');
  const said = get('said');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  let t = START;
  let playing = false;
  let wait = 0;
  let visible = true;
  let scene: ReturnType<typeof createScene> | null = null;
  // Without WebGL the still picture, already there, is the scene.
  if (document.createElement('canvas').getContext('webgl2')) {
    try {
      scene = createScene(canvas);
      root.classList.add('has-3d');
    } catch (error) {
      console.warn('The 3D clinic could not start, so the picture stays.', error);
    }
  }

  let shownLine = '';
  const write = () => {
    const m = moment(t);
    slider.value = String(Math.round(t));
    slider.setAttribute('aria-valuetext', `${m.clock}. ${m.status}`);
    clock.textContent = m.clock;
    status.textContent = m.status;
    const text = m.enquiry && !m.answered ? '…' : m.line;
    const key = `${m.enquiry?.text ?? ''}|${text}`;
    if (key !== shownLine) {
      shownLine = key;
      said.textContent = m.enquiry ? `“${m.enquiry.text}”` : '';
      line.textContent = text;
      root.dataset.kind = m.enquiry?.kind ?? '';
    }
  };

  let frame = 0;
  let last = 0;
  const wake = () => {
    if (!frame && visible) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  };
  function tick(now: number) {
    frame = 0;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (playing) {
      if (wait > 0) wait -= dt;
      else {
        const next = t + SPEED * dt;
        const stop = STOPS.find((s) => s.t > t && s.t <= next);
        t = stop ? stop.t : Math.min(END, next);
        if (stop) wait = stop.seconds;
        write();
        scene?.show(t);
        if (t >= END) setPlaying(false);
      }
    }
    const moving = scene?.step(dt) ?? false;
    if (visible && (moving || playing)) frame = requestAnimationFrame(tick);
  }
  function setPlaying(next: boolean) {
    playing = next;
    play.dataset.state = next ? 'playing' : 'paused';
    play.setAttribute('aria-label', next ? 'Pause' : t >= END ? 'Play the night again' : 'Play the night');
    // While it plays by itself a screen reader should not announce every change.
    line.setAttribute('aria-live', next ? 'off' : 'polite');
    wake();
  }

  play.addEventListener('click', () => {
    if (!playing && t >= END) {
      t = START;
      wait = STOPS[0].seconds;
      scene?.show(t, true);
      write();
    }
    setPlaying(!playing);
  });
  slider.addEventListener('input', () => {
    setPlaying(false);
    wait = 0;
    t = Number(slider.value);
    write();
    scene?.show(t, calm.matches);
    wake();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || calm.matches) return;
    const box = canvas.getBoundingClientRect();
    scene?.look(((e.clientX - box.left) / box.width) * 2 - 1, ((e.clientY - box.top) / box.height) * 2 - 1);
    wake();
  });
  canvas.addEventListener('pointerleave', () => {
    scene?.look(0, 0);
    wake();
  });
  new ResizeObserver(() => {
    scene?.resize();
    wake();
  }).observe(canvas);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    wake();
  }).observe(root);

  // Someone who asked for less motion gets the middle of the night, standing still.
  if (calm.matches) t = 21 * 60 + 52;
  else wait = STOPS[0].seconds;
  scene?.resize();
  scene?.show(t, true);
  write();
  root.classList.add('is-ready');
  setPlaying(!calm.matches);
}

const root = document.getElementById('night');
if (root) start(root);
