/**
 * The website chat in the dashboard demo (Settings → Website chat → Live
 * preview). Inside the dashboard it talks to the dashboard's in-browser
 * backend, so a conversation here shows up as a new lead and booking there.
 * Opened on its own, it brings its own copy of that backend.
 */
import '../chat/chat.css';
import { mountChat, type ChatReply, type ChatStart, type ChatTransport } from '../chat/view.ts';

type Fetch = typeof fetch;

async function backendFetch(): Promise<Fetch> {
  try {
    if (window.parent !== window && window.parent.location.origin === location.origin) return window.parent.fetch.bind(window.parent);
  } catch {
    /* a parent on another site: use our own backend */
  }
  await import('./backend.ts');
  return window.fetch.bind(window);
}

const call = async <T>(path: string, body: unknown = {}): Promise<T> => {
  const f = await backendFetch();
  const res = await f(new URL(`api/public/demo-chat/${path}`, location.href).href, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Could not reach the assistant.');
  return data;
};

const transport: ChatTransport = {
  async start(): Promise<ChatStart> {
    const r = await call<{ clinic: { name: string; phone: string | null; address: string | null }; greeting: ChatReply }>('start', { page: 'https://brightside-dental.example/' });
    const phone = r.clinic.phone?.replace(/\D/g, '');
    return {
      clinic: { name: r.clinic.name, phone: phone ? `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` : undefined, phoneHref: phone ? `tel:${phone}` : undefined, address: r.clinic.address ?? undefined },
      greeting: r.greeting,
      history: [],
    };
  },
  send: (message) => call<ChatReply>('send', { message }),
  reset() {
    void call('reset');
  },
};

mountChat(document.getElementById('chat')!, transport, { focusOnLoad: false });
