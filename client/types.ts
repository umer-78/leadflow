/** API response shapes (dates arrive as ISO strings). */

export type Role = 'OWNER' | 'ADMIN' | 'STAFF' | 'VIEWER';
export type LeadStatus = 'NEW' | 'CONTACTED' | 'QUALIFIED' | 'BOOKED' | 'WON' | 'LOST' | 'DO_NOT_CONTACT';
export type Tier = 'HIGH' | 'MEDIUM' | 'LOW';
export type AppointmentStatus = 'REQUESTED' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW';
export type OutboundStatus = 'PENDING' | 'SENDING' | 'SENT' | 'LOGGED' | 'SKIPPED' | 'FAILED';
export type Category = 'PROCEDURE' | 'CONDITION' | 'EMERGENCY' | 'AFTERCARE' | 'FAQ' | 'POLICY';
export type DayKey = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
/** Opening times per weekday, plus clinic-local dates (YYYY-MM-DD) the clinic is closed, such as holidays. */
export type WeeklyHours = Record<DayKey, [string, string][]> & { closed?: string[] };

export interface Me {
  user: { id: string; email: string; name: string; role: Role };
  org: { id: string; name: string; publicKey: string; isDemo: boolean; plan: string; planStatus: string; timezone: string };
}

export interface Lead {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  serviceInterest: string | null;
  status: LeadStatus;
  score: number;
  tier: Tier;
  scoreReasons: string[];
  estimatedValue: number;
  urgent: boolean;
  source: string;
  notes: string | null;
  optedOut: boolean;
  /** Wants an earlier appointment if one opens up. */
  waitlist: boolean;
  lastActivityAt: string;
  createdAt: string;
}

export interface MessageMeta {
  intent?: string;
  confidence?: number;
  skill?: string;
  sources?: { slug: string; title: string }[];
  safety?: string;
  safetyReason?: string;
  unanswered?: boolean;
  suggestions?: string[];
  /** Set when the cloud model wrote the answer: the model and what the built-in engine had drafted. */
  llm?: { model: string; ms: number; answered: boolean; builtin?: string };
}

export interface Message {
  id: string;
  conversationId: string;
  role: 'visitor' | 'assistant';
  body: string;
  meta: MessageMeta;
  createdAt: string;
}

export interface Conversation {
  id: string;
  status: 'OPEN' | 'ESCALATED' | 'CLOSED';
  needsAttention: boolean;
  attentionReason: string | null;
  messageCount: number;
  createdAt: string;
  lastMessageAt: string;
  pageUrl: string | null;
  leadId: string | null;
  leadName?: string | null;
  leadTier?: Tier | null;
  preview?: string;
}

export interface Appointment {
  id: string;
  leadId: string | null;
  startsAt: string;
  endsAt: string;
  service: string;
  status: AppointmentStatus;
  notes: string | null;
  source: string;
  /** When the patient confirmed from a reminder email. */
  patientConfirmedAt: string | null;
  createdAt: string;
  leadName?: string | null;
  leadPhone?: string | null;
  leadEmail?: string | null;
}

export type OutboundKind = 'FOLLOWUP' | 'STAFF_ALERT' | 'CONFIRMATION' | 'REMINDER' | 'RECALL' | 'NO_SHOW' | 'REVIEW' | 'REACTIVATION' | 'WAITLIST' | 'DIGEST';

export interface Automations {
  reminders: { enabled: boolean; hoursBefore: number[] };
  recall: { enabled: boolean; months: number };
  noShow: { enabled: boolean };
  reviews: { enabled: boolean; url: string | null; delayHours: number };
  reactivation: { enabled: boolean; afterDays: number };
  waitlist: { enabled: boolean };
  digest: { enabled: boolean; hour: number };
}

export interface Outbound {
  id: string;
  leadId: string | null;
  kind: OutboundKind;
  step: number | null;
  toAddress: string;
  subject: string;
  body: string;
  status: OutboundStatus;
  statusReason: string | null;
  scheduledFor: string;
  sentAt: string | null;
  leadName?: string | null;
}

export interface Article {
  id: string;
  slug: string;
  category: Category;
  title: string;
  summary: string;
  body: string;
  tags: string[];
  service: string | null;
  priceMin: number | null;
  priceMax: number | null;
  priceUnit: string | null;
  caseValue: number | null;
  published: boolean;
  /** library: kept up to date automatically; edited: a library article the clinic reworded; custom: the clinic's own. */
  source: 'library' | 'edited' | 'custom';
  references: { name: string; url: string }[];
  updatedAt: string;
}

export interface Settings {
  id: string;
  name: string;
  slug: string;
  publicKey: string;
  phone: string | null;
  email: string | null;
  notificationEmail: string | null;
  website: string | null;
  address: string | null;
  timezone: string;
  hours: WeeklyHours;
  slotMinutes: number;
  minNoticeHours: number;
  greeting: string | null;
  emergencyInstructions: string | null;
  followupsEnabled: boolean;
  /** Let the cloud model answer open questions (only takes effect when the server has the cloud model). */
  cloudAiEnabled: boolean;
  /** Present when the server has an Anthropic API key. */
  cloudAi?: { model: string } | null;
  automations: Automations;
  plan: string;
  planStatus: string;
  isDemo: boolean;
  emailLive?: boolean;
  publicUrl?: string | null;
  /** Secret part of the calendar feed's address; null while the feed is off (admins only). */
  calendarToken?: string | null;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: Role;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface Overview {
  days: number;
  kpis: {
    conversations: number;
    leads: number;
    highIntent: number;
    appointmentsRequested: number;
    booked: number;
    bookingRate: number;
    pipelineValue: number;
    followupsSent: number;
    answerRate: number;
  };
  /** The same length of time just before this period. */
  previous: { conversations: number; leads: number; highIntent: number; appointmentsRequested: number; pipelineValue: number };
  /** What came in while the clinic was closed. */
  afterHours: { conversations: number; leads: number; value: number };
  openNow: boolean;
  today: Appointment[];
  series: { day: string; conversations: number; leads: number }[];
  attention: {
    id: string;
    status: string;
    reason: string | null;
    lastMessageAt: string;
    leadId: string | null;
    leadName: string | null;
    leadPhone: string | null;
  }[];
  recentLeads: Lead[];
  upcoming: Appointment[];
  unanswered: { conversationId: string; question: string; createdAt: string }[];
}

export interface BoardColumn {
  status: LeadStatus;
  total: number;
  value: number;
  items: Lead[];
}

export interface SearchResults {
  leads: Pick<Lead, 'id' | 'name' | 'email' | 'phone' | 'serviceInterest' | 'status'>[];
  conversations: { id: string; leadName: string | null; createdAt: string; text: string }[];
  articles: { id: string; title: string; category: Category }[];
}

export interface Plan {
  id: string;
  name: string;
  monthlyFee: number;
  setupFee: number;
  description: string;
  features: string[];
}
