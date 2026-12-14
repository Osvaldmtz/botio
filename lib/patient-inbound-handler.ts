import 'server-only';
import { getKalyoClient } from '@/lib/kalyo-supabase';
import { normalizePhone } from '@/lib/phone';
import {
  buildPhoneLookupSuffixes,
  displayPatientName,
  formatPatientAck,
  formatPatientAckNeutral,
  formatPsychologistNotificationForPatients,
  patientAckFromNumber,
  phonesEquivalent,
  pickPsychologistNotifyTemplateSid,
  resolvePatientProductWhatsAppFrom,
  resolvePsychologistNotifyPlan,
  resolveSharedPhoneInboundPlan,
  sortPatientsStable,
  type InboundPatientMatch,
} from '@/lib/patient-inbound-utils';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendWhatsApp } from '@/lib/twilio';

type BotCredentials = {
  id?: string;
  twilio_account_sid: string | null;
  twilio_auth_token: string | null;
  twilio_whatsapp_number: string | null;
};

export async function findPatientsByPhone(
  senderPhone: string,
): Promise<InboundPatientMatch[]> {
  const suffixes = buildPhoneLookupSuffixes(senderPhone);
  if (suffixes.length === 0) return [];

  let kalyo;
  try {
    kalyo = getKalyoClient();
  } catch (error) {
    console.warn('[patient-inbound] Kalyo client unavailable', error);
    return [];
  }

  const orFilter = suffixes.map((suffix) => `phone.ilike.%${suffix}`).join(',');
  const { data, error } = await kalyo
    .from('patients')
    .select('id, full_name, phone, psychologist_id')
    .not('phone', 'is', null)
    .is('deleted_at', null)
    .or(orFilter)
    .order('id', { ascending: true })
    .limit(50);

  if (error) {
    console.error('[patient-inbound] patient lookup failed', error);
    return [];
  }

  const matches = (data ?? []).filter(
    (row): row is InboundPatientMatch =>
      typeof row.phone === 'string' && phonesEquivalent(senderPhone, row.phone),
  );

  return sortPatientsStable(matches);
}

/** @deprecated Prefer findPatientsByPhone + resolveSharedPhoneInboundPlan */
export async function findPatientByPhone(
  senderPhone: string,
): Promise<InboundPatientMatch | null> {
  const matches = await findPatientsByPhone(senderPhone);
  return matches[0] ?? null;
}

async function findLatestOutboundForPhone(senderPhone: string): Promise<{
  patient_id: string | null;
  psychologist_id: string | null;
} | null> {
  const digits = senderPhone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  const phoneNormalized = digits.slice(-10);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    const kalyo = getKalyoClient();
    const { data, error } = await kalyo
      .from('whatsapp_outbound_log')
      .select('patient_id, psychologist_id')
      .eq('phone_normalized', phoneNormalized)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      // Table may not exist yet before migration — treat as no outbound.
      console.warn('[patient-inbound] outbound log lookup failed', error.message);
      return null;
    }
    return data ?? null;
  } catch (error) {
    console.warn('[patient-inbound] outbound log unavailable', error);
    return null;
  }
}

async function logPatientInboundEvent(params: {
  botId?: string;
  patient: InboundPatientMatch;
  senderPhone: string;
  messageBody: string;
  psychologistNotified: boolean;
  psychologistPhone: string | null;
}): Promise<void> {
  try {
    const supabase = createAdminClient();
    const preview =
      params.messageBody.length > 500
        ? `${params.messageBody.slice(0, 500)}…`
        : params.messageBody;

    await supabase.from('patient_inbound_events').insert({
      bot_id: params.botId ?? null,
      patient_phone: normalizePhone(params.senderPhone) ?? params.senderPhone,
      patient_id: params.patient.id,
      patient_name: displayPatientName(params.patient.full_name),
      psychologist_id: params.patient.psychologist_id,
      psychologist_phone: params.psychologistPhone,
      message_preview: preview,
      psychologist_notified: params.psychologistNotified,
    });
  } catch (error) {
    console.error('[patient-inbound] failed to log event', error);
  }
}

async function loadPsychologistProfile(psychologistId: string): Promise<{
  phone: string | null;
  gender: string | null;
  full_name: string | null;
}> {
  try {
    const kalyo = getKalyoClient();
    const { data: psychologist, error } = await kalyo
      .from('psychologists')
      .select('phone, gender, full_name')
      .eq('id', psychologistId)
      .maybeSingle();
    if (error) {
      console.error('[patient-inbound] psychologist lookup failed', error);
      return { phone: null, gender: null, full_name: null };
    }
    return {
      phone:
        typeof psychologist?.phone === 'string' && psychologist.phone.trim()
          ? psychologist.phone.trim()
          : null,
      gender:
        typeof psychologist?.gender === 'string' && psychologist.gender.trim()
          ? psychologist.gender.trim()
          : null,
      full_name:
        typeof psychologist?.full_name === 'string' && psychologist.full_name.trim()
          ? psychologist.full_name.trim()
          : null,
    };
  } catch (error) {
    console.error('[patient-inbound] psychologist lookup error', error);
    return { phone: null, gender: null, full_name: null };
  }
}

export async function tryHandlePatientInbound(params: {
  senderPhone: string;
  messageBody: string;
  bot: BotCredentials;
  /** Twilio `To` — the business number that received this inbound. */
  inboundTo?: string | null;
}): Promise<boolean> {
  const matches = await findPatientsByPhone(params.senderPhone);
  if (matches.length === 0) return false;

  const latestOutbound = await findLatestOutboundForPhone(params.senderPhone);
  const plan = resolveSharedPhoneInboundPlan(matches, latestOutbound);
  if (!plan) return false;

  const patientPhone = normalizePhone(params.senderPhone) ?? params.senderPhone;
  const {
    twilio_account_sid: accountSid,
    twilio_auth_token: authToken,
    twilio_whatsapp_number: from,
  } = params.bot;

  if (!accountSid || !authToken || !from) {
    console.error('[patient-inbound] bot missing Twilio credentials');
    return true;
  }

  let anyNotified = false;
  let lastPsychPhone: string | null = null;

  for (const group of plan.notifyGroups) {
    const psych = await loadPsychologistProfile(group.psychologistId);
    lastPsychPhone = psych.phone;
    if (!psych.phone) {
      console.warn(
        `[patient-inbound] psychologist ${group.psychologistId} has no phone; skipping notify`,
      );
      continue;
    }

    const notifyBody = formatPsychologistNotificationForPatients(
      group.patients,
      params.messageBody,
      patientPhone,
    );
    const primaryName = displayPatientName(group.patients[0]?.full_name);
    const templateSid = pickPsychologistNotifyTemplateSid(psych.gender, {
      sid: process.env.PATIENT_INBOUND_PSYCH_NOTIFY_TEMPLATE_SID,
      fSid: process.env.PATIENT_INBOUND_PSYCH_NOTIFY_TEMPLATE_F_SID,
      mSid: process.env.PATIENT_INBOUND_PSYCH_NOTIFY_TEMPLATE_M_SID,
    });
    const notifyPlan = resolvePsychologistNotifyPlan({
      psychologistPhone: psych.phone,
      templateSid,
      psychologistLastInboundAt: null,
    });

    if (notifyPlan.mode === 'skip') {
      console.warn(
        `[patient-inbound] skip psychologist WhatsApp notify | reason=${notifyPlan.reason} | psych=${group.psychologistId}`,
      );
      continue;
    }

    const notifyFrom = resolvePatientProductWhatsAppFrom(from);
    if (!notifyFrom) {
      console.error('[patient-inbound] missing From for psychologist notify');
      continue;
    }

    try {
      await sendWhatsApp({
        accountSid,
        authToken,
        from: notifyFrom,
        to: psych.phone,
        ...(notifyPlan.mode === 'template'
          ? {
              contentSid: notifyPlan.contentSid,
              contentVariables: {
                '1':
                  group.patients.length > 1
                    ? group.patients.map((p) => displayPatientName(p.full_name)).join(', ')
                    : primaryName,
                '2': params.messageBody.slice(0, 200),
                '3': patientPhone,
              },
            }
          : { body: notifyBody }),
      });
      anyNotified = true;
    } catch (error) {
      console.error('[patient-inbound] failed to notify psychologist', error);
    }
  }

  // Patient ack
  let patientReply: string;
  if (plan.ackNeutral) {
    patientReply = formatPatientAckNeutral();
  } else {
    const psych = plan.patient.psychologist_id
      ? await loadPsychologistProfile(plan.patient.psychologist_id)
      : { phone: null, gender: null, full_name: null };
    patientReply = formatPatientAck(displayPatientName(plan.patient.full_name), {
      gender: psych.gender,
      psychologistName: psych.full_name,
    });
  }

  try {
    const ackFrom = patientAckFromNumber(params.inboundTo);
    if (!ackFrom) {
      console.warn(
        '[patient-inbound] skip patient ack; inbound To has no open session on a known sender',
        params.inboundTo,
      );
    } else {
      await sendWhatsApp({
        accountSid,
        authToken,
        from: ackFrom,
        to: params.senderPhone,
        body: patientReply,
      });
    }
  } catch (error) {
    console.error('[patient-inbound] failed to reply to patient', error);
  }

  console.log(
    `[patient-inbound] handled | mode=${plan.mode} | patient=${plan.patient.id} | groups=${plan.notifyGroups.length} | notified=${anyNotified}`,
  );

  void logPatientInboundEvent({
    botId: params.bot.id,
    patient: plan.patient,
    senderPhone: params.senderPhone,
    messageBody: params.messageBody,
    psychologistNotified: anyNotified,
    psychologistPhone: lastPsychPhone,
  });

  return true;
}
