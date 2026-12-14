import { normalizePhone } from '@/lib/phone';

export function digitsOnly(phone: string): string {
  return phone.replace(/\D/g, '');
}

/** Compares phones stored in mixed formats (+52 spaces, bare 10-digit, etc.). */
export function phonesEquivalent(a: string, b: string): boolean {
  const da = digitsOnly(a);
  const db = digitsOnly(b);
  if (!da || !db) return false;
  if (da === db) return true;
  if (da.length >= 10 && db.length >= 10 && da.slice(-10) === db.slice(-10)) {
    return true;
  }
  return false;
}

export function buildPhoneLookupSuffixes(senderPhone: string): string[] {
  const normalized = normalizePhone(senderPhone) ?? senderPhone.trim();
  const digits = digitsOnly(normalized);
  if (digits.length < 7) return [];

  const suffixes: string[] = [];
  if (digits.length >= 10) suffixes.push(digits.slice(-10));
  for (const len of [7, 6, 5, 4]) {
    if (digits.length >= len) suffixes.push(digits.slice(-len));
  }
  return Array.from(new Set(suffixes));
}

/** @deprecated Use buildPhoneLookupSuffixes */
export function buildPhoneLookupSuffix(senderPhone: string): string | null {
  const suffixes = buildPhoneLookupSuffixes(senderPhone);
  return suffixes[0] ?? null;
}

export function formatPsychologistNotification(
  patientName: string,
  messageBody: string,
  patientPhone: string,
): string {
  return (
    `👤 Tu paciente ${patientName} te escribió al número de Kalyo:\n\n` +
    `'${messageBody}'\n\n` +
    `Respóndele directamente a su número: ${patientPhone}`
  );
}

/**
 * Titles often stored at the start of psychologists.full_name.
 * Strip so patient copy is «Osvaldo Martínez», not «Psic. Osvaldo Martínez».
 */
const PSYCHOLOGIST_TITLE_PREFIX =
  /^(?:psic[oó]l\.?|psic\.?|ps\.?|licda\.?|lic\.?|dra\.?|dr\.?|mtro\.?|mtra\.?|mg\.?)\s+/i;

export function stripPsychologistTitlePrefix(
  fullName: string | null | undefined,
): string {
  let name = (fullName ?? '').trim();
  if (!name) return '';
  for (let i = 0; i < 3; i++) {
    const next = name.replace(PSYCHOLOGIST_TITLE_PREFIX, '').trim();
    if (next === name) break;
    name = next;
  }
  return name;
}

/**
 * Possessive role for patient ack / assessment-style copy.
 * With name: «tu psicóloga Eva» / «tu psicólogo …» / «tu terapeuta …».
 * Without name: «tu psicóloga» / «tu psicólogo» / «tu terapeuta».
 */
export function formatPsychologistPossessiveWithName(
  gender: string | null | undefined,
  fullName?: string | null,
): string {
  const g = (gender || '').trim().toLowerCase();
  const name = stripPsychologistTitlePrefix(fullName);
  let role = 'tu terapeuta';
  if (g === 'female' || g === 'f') role = 'tu psicóloga';
  else if (g === 'male' || g === 'm') role = 'tu psicólogo';
  return name ? `${role} ${name}` : role;
}

/**
 * Prefer the corporate patient sender for product traffic (psych notify),
 * without changing bots.twilio_whatsapp_number (Sofía / sales).
 */
export function resolvePatientProductWhatsAppFrom(
  botFrom: string | null | undefined,
  envFrom: string | null | undefined = process.env.KALYO_PATIENT_WHATSAPP_FROM,
): string | null {
  const preferred = envFrom?.trim() || '';
  if (preferred) return preferred;
  const fallback = botFrom?.trim() || '';
  return fallback || null;
}

export function formatPatientAck(
  patientName: string,
  opts?: { gender?: string | null; psychologistName?: string | null },
): string {
  const who = formatPsychologistPossessiveWithName(
    opts?.gender,
    opts?.psychologistName,
  );
  return (
    `Hola ${patientName}, tu mensaje fue enviado a ${who}. ` +
    `En breve te contactará directamente.`
  );
}

/** Legacy shared inbound sender — still receives patient traffic. */
export const LEGACY_KALYO_SENDER_DIGITS = '15559374917';
/** Current corporate WhatsApp sender used for most Kalyo outbound. */
export const CORPORATE_KALYO_SENDER_DIGITS = '17373667277';

const SESSION_SENDERS = [LEGACY_KALYO_SENDER_DIGITS, CORPORATE_KALYO_SENDER_DIGITS];

const WHATSAPP_SESSION_MS = 24 * 60 * 60 * 1000;

/**
 * The ack must leave from the number the patient just wrote to.
 * Sending it from the other business number is freeform outside that 24h window (63016).
 */
export function patientAckFromNumber(inboundTo: string | null | undefined): string | null {
  const value = digitsOnly(inboundTo ?? '');
  const match = SESSION_SENDERS.find((sender) => value.endsWith(sender));
  return match ? `whatsapp:+${match}` : null;
}

export function isWithinWhatsAppSessionWindow(
  lastInboundAt: string | Date | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!lastInboundAt) return false;
  const ts =
    lastInboundAt instanceof Date ? lastInboundAt.getTime() : new Date(lastInboundAt).getTime();
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts >= 0 && nowMs - ts < WHATSAPP_SESSION_MS;
}

export type PsychologistNotifyPlan =
  | { mode: 'template'; contentSid: string }
  | { mode: 'freeform' }
  | { mode: 'skip'; reason: 'no_template_outside_session' | 'missing_phone' };

export type PsychologistNotifyTemplateEnv = {
  /** Neutral / fallback Content SID */
  sid?: string | null;
  fSid?: string | null;
  mSid?: string | null;
};

/**
 * Prefer gendered Content SIDs when present; fall back to neutral.
 * Gender values follow Kalyo psychologists.gender (`female` / `male` / other).
 */
export function pickPsychologistNotifyTemplateSid(
  gender: string | null | undefined,
  env: PsychologistNotifyTemplateEnv,
): string | null {
  const g = (gender || '').trim().toLowerCase();
  const f = env.fSid?.trim() || null;
  const m = env.mSid?.trim() || null;
  const neutral = env.sid?.trim() || null;
  if (g === 'female' || g === 'f') return f || neutral;
  if (g === 'male' || g === 'm') return m || neutral;
  return neutral || f || m;
}

/**
 * Psychologists almost never write to the shared Kalyo sender, so freeform
 * notifies from that number hit Twilio 63016. Prefer an approved Content
 * template; only allow freeform when an open 24h session is proven.
 */
export function resolvePsychologistNotifyPlan(params: {
  psychologistPhone: string | null | undefined;
  /** Optional approved Content SID for cold psych notifies */
  templateSid?: string | null;
  /** Last inbound from the psychologist to the business From number */
  psychologistLastInboundAt?: string | Date | null;
  nowMs?: number;
}): PsychologistNotifyPlan {
  if (!params.psychologistPhone?.trim()) {
    return { mode: 'skip', reason: 'missing_phone' };
  }
  const templateSid = params.templateSid?.trim();
  if (templateSid) {
    return { mode: 'template', contentSid: templateSid };
  }
  if (isWithinWhatsAppSessionWindow(params.psychologistLastInboundAt, params.nowMs)) {
    return { mode: 'freeform' };
  }
  return { mode: 'skip', reason: 'no_template_outside_session' };
}

export function displayPatientName(fullName: string | null | undefined): string {
  const trimmed = fullName?.trim();
  return trimmed || 'paciente';
}
