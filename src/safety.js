// Checks on what a patient writes, before anything else reads it.
// An emergency or a crisis gets the emergency number straight away, whatever else is going on.
// A medical question (symptoms, medicines, results) is never answered: it goes to the team.
// These are simple word checks, so they lean towards caution: a false alarm costs a sentence;
// a missed one could cost much more.

const norm = (s) => ` ${String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ')} `;

const CRISIS = [/ (suicid\w*|kill (my ?self|me)|end (my|it) (life|all)|want(ing)? to die|self harm\w*|hurt(ing)? my ?self|cut(ting)? my ?self|overdos\w*) /];
const EMERGENCY = [
  / chest (pain|pains|tight\w*|pressure) /, / (cant|cannot|can not|trouble|hard to|struggling to|difficulty) (breath\w*|swallow\w*) /, / short(ness)? of breath /, / not breathing /,
  / (heart attack|stroke|seizure|fitting|anaphyla\w*|unconscious|passed out|fainted|collapsed|choking) /, / face (is )?(drooping|droop) /,
  / (severe|heavy|wont stop|will not stop|cant stop|uncontrol\w*) bleed\w* /, / bleed\w* (wont|will not|that wont|doesnt) stop /,
  / (throat|tongue|lips?) (is |are )?(closing|swell\w*|swollen) /, / swell\w* (in|of|to) (my )?(throat|tongue|neck|eye|face) /, / (swell\w*|swollen) (\w+ ){0,5}(eye|eyes|neck|throat|breath\w*|swallow\w*) /,
  / poison\w* /, / (broken|knocked out) (jaw|tooth|teeth) /, / (head injury|hit my head|car accident|bad fall) /,
];
const CLINICAL = / (pain\w*|ache\w*|aching|hurts?|hurting|sore|bleed\w*|swell\w*|swollen|infect\w*|abscess\w*|fever\w*|temperature|rash\w*|lump\w*|itch\w*|nause\w*|vomit\w*|dizz\w*|symptom\w*|medic\w*|medicine\w*|pills?|tablets?|dose\w*|dosage|prescri\w*|antibiotic\w*|ibuprofen|paracetamol|tylenol|advil|painkillers?|side effects?|diagnos\w*|results?|x ?rays?|scan|biopsy|pregnan\w*|allerg\w*|is (it|this) (normal|serious|bad)|should i (take|be worried|worry|go to)|whats wrong|what is wrong) /;

/** 'crisis', 'emergency' or '' for a message. */
export function urgency(text) {
  const t = norm(text);
  if (CRISIS.some((r) => r.test(t))) return 'crisis';
  if (EMERGENCY.some((r) => r.test(t))) return 'emergency';
  return '';
}
/** True when a message asks about symptoms, medicines, results or anything else a clinician should answer. */
export const clinical = (text) => CLINICAL.test(norm(text));

export function urgentReply(kind, s) {
  if (kind === 'crisis') return `If you're thinking about hurting yourself, please call or text ${s.crisis} now${s.crisis === '988' ? ' (the Suicide and Crisis Lifeline in the US)' : ''}, or call ${s.emergency} if you're in danger right now. You don't have to go through this alone. This chat isn't watched all the time, but I've let the team at ${s.clinic} know.`;
  return `If this is an emergency, call ${s.emergency} now or go to the nearest emergency room. This chat isn't watched all the time and can't help in an emergency. I've let the team at ${s.clinic} know you wrote.`;
}
export const NO_ADVICE = 'I can\'t give medical advice, and I don\'t want to guess about your health. I can ask the team to call you, or book you an appointment.';
