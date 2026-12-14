/** Block outbound to seeded Kalyo demo / placeholder phones. */

export const DEMO_PATIENT_OUTBOUND_NOTICE_ES =
  'Este es un paciente de ejemplo; los mensajes no se envían. Crea un paciente real o usa tu propio número para probar.';

export const DEMO_WHATSAPP_BLOCKLIST_E164 = [
  '+525512345678',
  '+523323456789',
  '+528134567890',
  '+528112345678',
] as const;

const BLOCKLIST_LAST10 = new Set(
  DEMO_WHATSAPP_BLOCKLIST_E164.map((e164) => e164.replace(/\D/g, '').slice(-10)),
);

export function isDemoWhatsAppBlocklistedPhone(phone: string | null | undefined): boolean {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length < 10) return false;
  return BLOCKLIST_LAST10.has(digits.slice(-10));
}
