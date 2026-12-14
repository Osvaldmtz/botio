import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shouldBypassPatientInbound } from './patient-inbound-routing';
import {
  buildPhoneLookupSuffix,
  buildPhoneLookupSuffixes,
  formatPatientAck,
  formatPsychologistNotification,
  isWithinWhatsAppSessionWindow,
  patientAckFromNumber,
  phonesEquivalent,
  pickPsychologistNotifyTemplateSid,
  formatPatientAckNeutral,
  resolvePatientProductWhatsAppFrom,
  resolvePsychologistNotifyPlan,
  resolveSharedPhoneInboundPlan,
  stripPsychologistTitlePrefix,
} from './patient-inbound-utils';
import { isDemoWhatsAppBlocklistedPhone } from './demo-outbound-guard';

describe('shouldBypassPatientInbound', () => {
  it('bypasses known team operator phones even for casual messages', () => {
    assert.equal(
      shouldBypassPatientInbound({
        senderPhone: '+528114112000',
        messageBody: 'Hola',
      }),
      true,
    );
  });

  it('bypasses admin trial activation commands for any sender', () => {
    assert.equal(
      shouldBypassPatientInbound({
        senderPhone: '+525511111111',
        messageBody:
          'Activa trial de 7 dias en plan Max para \nNombre\tJuanis Garcia Gonzalez\nEmail\tjuanisgargon@hotmail.com\nWhatsApp\t+525237810878',
      }),
      true,
    );
  });

  it('does not bypass ordinary patient messages from non-team phones', () => {
    assert.equal(
      shouldBypassPatientInbound({
        senderPhone: '+525511111111',
        messageBody: 'Hola, quiero agendar una cita',
      }),
      false,
    );
  });
});

describe('phonesEquivalent', () => {
  it('matches identical E.164 numbers', () => {
    assert.equal(phonesEquivalent('+525584736714', '+525584736714'), true);
  });

  it('matches numbers with different formatting', () => {
    assert.equal(phonesEquivalent('+525584736714', '+52 55 84736714'), true);
    assert.equal(phonesEquivalent('+525584736714', '(55) 8473-6714'), true);
    assert.equal(phonesEquivalent('+525584736714', '5584736714'), true);
  });

  it('matches old Mexican Twilio +521 format', () => {
    assert.equal(phonesEquivalent('+5215584736714', '+525584736714'), true);
  });

  it('does not match different numbers', () => {
    assert.equal(phonesEquivalent('+525584736714', '+525584736715'), false);
  });
});

describe('buildPhoneLookupSuffixes', () => {
  it('returns suffixes from longest to shortest', () => {
    assert.deepEqual(buildPhoneLookupSuffixes('+525584736714'), [
      '5584736714',
      '4736714',
      '736714',
      '36714',
      '6714',
    ]);
  });

  it('returns null-equivalent empty list for too-short numbers', () => {
    assert.deepEqual(buildPhoneLookupSuffixes('123'), []);
  });
});

describe('buildPhoneLookupSuffix', () => {
  it('returns last 10 digits for long numbers', () => {
    assert.equal(buildPhoneLookupSuffix('+525584736714'), '5584736714');
  });

  it('returns null for too-short numbers', () => {
    assert.equal(buildPhoneLookupSuffix('123'), null);
  });
});

describe('message templates', () => {
  it('formats psychologist notification', () => {
    const msg = formatPsychologistNotification('Ana', 'Hola doctor', '+525511111111');
    assert.match(msg, /Tu paciente Ana te escribió/);
    assert.match(msg, /'Hola doctor'/);
    assert.match(msg, /\+525511111111/);
  });

  it('formats patient acknowledgment with gender and name', () => {
    assert.equal(
      formatPatientAck('Gaspar', { gender: 'female', psychologistName: 'Eva Milman' }),
      'Hola Gaspar, tu mensaje fue enviado a tu psicóloga Eva Milman. En breve te contactará directamente.',
    );
    assert.equal(
      formatPatientAck('Ana', { gender: 'male', psychologistName: 'Juan Pérez' }),
      'Hola Ana, tu mensaje fue enviado a tu psicólogo Juan Pérez. En breve te contactará directamente.',
    );
    assert.equal(
      formatPatientAck('Luis', { gender: 'other', psychologistName: 'Alex' }),
      'Hola Luis, tu mensaje fue enviado a tu terapeuta Alex. En breve te contactará directamente.',
    );
  });

  it('strips professional titles from psychologist name in patient ack', () => {
    assert.equal(
      formatPatientAck('Ana', {
        gender: 'male',
        psychologistName: 'Psic. Osvaldo Martínez',
      }),
      'Hola Ana, tu mensaje fue enviado a tu psicólogo Osvaldo Martínez. En breve te contactará directamente.',
    );
    assert.equal(stripPsychologistTitlePrefix('Psicól. Ana López'), 'Ana López');
    assert.equal(stripPsychologistTitlePrefix('Lic. Dr. María Ruiz'), 'María Ruiz');
    assert.equal(stripPsychologistTitlePrefix('Dra. Laura Vega'), 'Laura Vega');
    assert.equal(stripPsychologistTitlePrefix('Mtro. Pedro Sol'), 'Pedro Sol');
    assert.equal(stripPsychologistTitlePrefix('Mtra. Sofía Rey'), 'Sofía Rey');
    assert.equal(stripPsychologistTitlePrefix('Mg. Alex'), 'Alex');
    assert.equal(stripPsychologistTitlePrefix('Ps. Eva'), 'Eva');
    assert.equal(stripPsychologistTitlePrefix('Licda. Carla'), 'Carla');
  });

  it('prefers KALYO_PATIENT_WHATSAPP_FROM for psych notify From', () => {
    assert.equal(
      resolvePatientProductWhatsAppFrom(
        'whatsapp:+15559374917',
        'whatsapp:+17373667277',
      ),
      'whatsapp:+17373667277',
    );
    assert.equal(
      resolvePatientProductWhatsAppFrom('whatsapp:+15559374917', null),
      'whatsapp:+15559374917',
    );
    assert.equal(resolvePatientProductWhatsAppFrom(null, '  '), null);
  });

  it('blocks demo placeholder phones', () => {
    assert.equal(isDemoWhatsAppBlocklistedPhone('+52 55 1234 5678'), true);
    assert.equal(isDemoWhatsAppBlocklistedPhone('+528112345678'), true);
    assert.equal(isDemoWhatsAppBlocklistedPhone('+528141112000'), false);
  });
});

describe('resolveSharedPhoneInboundPlan', () => {
  const a = {
    id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    full_name: 'Hijo A',
    phone: '+525511111111',
    psychologist_id: 'psych-1',
  };
  const b = {
    id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    full_name: 'Hijo B',
    phone: '+525511111111',
    psychologist_id: 'psych-1',
  };
  const c = {
    id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
    full_name: 'Otro',
    phone: '+525511111111',
    psychologist_id: 'psych-2',
  };

  it('single patient → single notify', () => {
    const plan = resolveSharedPhoneInboundPlan([a], null);
    assert.equal(plan?.mode, 'single');
    assert.equal(plan?.ackNeutral, false);
    assert.equal(plan?.notifyGroups.length, 1);
  });

  it('siblings same psych with recent outbound → that patient', () => {
    const plan = resolveSharedPhoneInboundPlan([a, b], {
      patient_id: b.id,
      psychologist_id: 'psych-1',
    });
    assert.equal(plan?.mode, 'resolved');
    assert.equal(plan?.patient.id, b.id);
    assert.equal(plan?.ackNeutral, false);
  });

  it('two psychs with recent outbound from one → only that psych', () => {
    const plan = resolveSharedPhoneInboundPlan([a, c], {
      patient_id: c.id,
      psychologist_id: 'psych-2',
    });
    assert.equal(plan?.mode, 'resolved');
    assert.equal(plan?.notifyGroups.length, 1);
    assert.equal(plan?.notifyGroups[0].psychologistId, 'psych-2');
    assert.equal(plan?.ackNeutral, false);
  });

  it('two psychs without outbound → fan-out + neutral ack', () => {
    const plan = resolveSharedPhoneInboundPlan([a, c], null);
    assert.equal(plan?.mode, 'fanout');
    assert.equal(plan?.ackNeutral, true);
    assert.equal(plan?.notifyGroups.length, 2);
    assert.match(formatPatientAckNeutral(), /psicólogo\/a/);
  });

  it('formats patient acknowledgment without name using gendered role', () => {
    assert.equal(
      formatPatientAck('Ana', { gender: 'female' }),
      'Hola Ana, tu mensaje fue enviado a tu psicóloga. En breve te contactará directamente.',
    );
    assert.equal(
      formatPatientAck('Ana'),
      'Hola Ana, tu mensaje fue enviado a tu terapeuta. En breve te contactará directamente.',
    );
  });

  it('replies from the number the patient just wrote, not the other sender', () => {
    assert.equal(patientAckFromNumber('whatsapp:+17373667277'), 'whatsapp:+17373667277');
    assert.equal(patientAckFromNumber('whatsapp:+15559374917'), 'whatsapp:+15559374917');
    assert.equal(patientAckFromNumber('whatsapp:+5215555555555'), null);
    assert.equal(patientAckFromNumber(null), null);
  });
});

describe('resolvePsychologistNotifyPlan', () => {
  const now = Date.parse('2026-12-08T16:00:00.000Z');

  it('skips freeform when there is no open psych session and no template', () => {
    assert.deepEqual(
      resolvePsychologistNotifyPlan({
        psychologistPhone: '+525511111111',
        psychologistLastInboundAt: null,
        nowMs: now,
      }),
      { mode: 'skip', reason: 'no_template_outside_session' },
    );
  });

  it('uses template when Content SID is configured', () => {
    assert.deepEqual(
      resolvePsychologistNotifyPlan({
        psychologistPhone: '+525511111111',
        templateSid: 'HXaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        psychologistLastInboundAt: null,
        nowMs: now,
      }),
      { mode: 'template', contentSid: 'HXaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    );
  });

  it('allows freeform only inside a proven 24h psych session', () => {
    assert.deepEqual(
      resolvePsychologistNotifyPlan({
        psychologistPhone: '+525511111111',
        psychologistLastInboundAt: '2026-12-08T15:00:00.000Z',
        nowMs: now,
      }),
      { mode: 'freeform' },
    );
    assert.equal(
      isWithinWhatsAppSessionWindow('2026-12-07T15:00:00.000Z', now),
      false,
    );
  });

  it('skips when psychologist phone is missing', () => {
    assert.deepEqual(
      resolvePsychologistNotifyPlan({ psychologistPhone: null }),
      { mode: 'skip', reason: 'missing_phone' },
    );
  });
});

describe('pickPsychologistNotifyTemplateSid', () => {
  const env = {
    sid: 'HXneutral',
    fSid: 'HXfemale',
    mSid: 'HXmale',
  };

  it('picks gendered SIDs with neutral fallback', () => {
    assert.equal(pickPsychologistNotifyTemplateSid('female', env), 'HXfemale');
    assert.equal(pickPsychologistNotifyTemplateSid('male', env), 'HXmale');
    assert.equal(pickPsychologistNotifyTemplateSid('other', env), 'HXneutral');
    assert.equal(pickPsychologistNotifyTemplateSid(null, env), 'HXneutral');
  });

  it('falls back when gendered SID is missing', () => {
    assert.equal(
      pickPsychologistNotifyTemplateSid('female', { sid: 'HXneutral', mSid: 'HXmale' }),
      'HXneutral',
    );
  });
});
