/**
 * The night the home page plays: a sample clinic from half past four in the
 * afternoon until the team is back the next morning. Every enquiry is one the
 * assistant really handles this way (the live chat further down the page runs
 * the same engine, so anyone can check). No drawing here, so it can be tested.
 */
export interface Enquiry {
  /** Minutes after midnight of the first day, so 2 AM is 1560. */
  at: number;
  text: string;
  result: string;
  kind: 'answer' | 'visit' | 'urgent';
}

export const START = 16 * 60 + 30;
export const CLOSES = 17 * 60;
export const OPENS = 24 * 60 + 8 * 60;
export const END = OPENS + 10;

export const ENQUIRIES: Enquiry[] = [
  { at: 18 * 60 + 40, text: 'How much are veneers?', result: "Quoted the clinic's own price range", kind: 'answer' },
  { at: 20 * 60 + 15, text: 'Do you take Delta Dental?', result: "Answered from the clinic's insurance policy", kind: 'answer' },
  { at: 21 * 60 + 40, text: 'Can I come in on Tuesday afternoon?', result: 'Offered three free times and booked one', kind: 'visit' },
  { at: 23 * 60 + 20, text: 'I knocked my tooth out!', result: 'Gave first aid steps and asked for a number to call back', kind: 'urgent' },
  { at: 26 * 60 + 10, text: 'The swelling is spreading to my eye', result: 'Said to call 911 and alerted the team', kind: 'urgent' },
  { at: 29 * 60 + 50, text: 'Any openings for a cleaning next week?', result: 'Offered three free times and booked one', kind: 'visit' },
];

export const isOpen = (t: number) => t < CLOSES || t >= OPENS;

export function clockLabel(t: number): string {
  const m = ((Math.round(t) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** How long an answer stays on screen, in the night's own minutes. */
const LINGER = 55;

export interface Moment {
  clock: string;
  status: string;
  /** The enquiry on screen now, and whether it has its answer yet. */
  enquiry?: Enquiry;
  answered: boolean;
  /** Dealt with so far. */
  done: number;
  line: string;
}

export function moment(t: number): Moment {
  const done = ENQUIRIES.filter((e) => e.at <= t).length;
  const enquiry = ENQUIRIES.find((e) => t >= e.at - 28 && t < e.at + LINGER);
  const answered = !!enquiry && t >= enquiry.at;
  const open = isOpen(t);
  const morning = t >= OPENS;
  const status = open ? 'Clinic open' : 'Clinic closed, front desk on';
  const line = morning
    ? `The team opens up to ${done} enquiries, each answered and written down.`
    : enquiry
      ? enquiry.result
      : t < CLOSES
        ? 'The team is still in. The assistant answers alongside them.'
        : t < CLOSES + 45
          ? 'Everyone goes home. The front desk stays on.'
          : done
            ? `${done} ${done === 1 ? 'enquiry' : 'enquiries'} dealt with so far tonight.`
            : 'Waiting for the first message.';
  return { clock: clockLabel(t), status, enquiry, answered, done, line };
}

/** Where playing pauses for a moment, and for how many seconds. */
export const STOPS: { t: number; seconds: number }[] = [
  { t: START, seconds: 1.4 },
  { t: CLOSES + 25, seconds: 1.8 },
  ...ENQUIRIES.map((e) => ({ t: e.at + 12, seconds: 2.4 })),
  { t: END, seconds: 0 },
];

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const smooth = (a: number, b: number, t: number) => {
  const x = clamp01((t - a) / (b - a));
  return x * x * (3 - 2 * x);
};

/** 1 in daylight, 0 at night, easing through dusk and dawn. */
export const daylight = (t: number) => Math.max(1 - smooth(16 * 60 + 40, 18 * 60 + 20, t), smooth(24 * 60 + 6 * 60 + 20, 24 * 60 + 7 * 60 + 40, t));
/** The rest of the building is lit only while people are in it. */
export const staffLights = (t: number) => Math.max(1 - smooth(CLOSES + 5, CLOSES + 20, t), smooth(OPENS - 25, OPENS - 10, t));
/** 0 parked, 1 driven off. */
export const carAway = (t: number) => Math.min(smooth(CLOSES + 12, CLOSES + 50, t), 1 - smooth(OPENS - 60, OPENS - 25, t));
/** 0 not sent yet, 1 arrived. */
export const flight = (e: Enquiry, t: number) => clamp01((t - (e.at - 28)) / 28);
/** 0 no card yet, 1 standing in the rack. */
export const filed = (e: Enquiry, t: number) => clamp01((t - e.at) / 14);
