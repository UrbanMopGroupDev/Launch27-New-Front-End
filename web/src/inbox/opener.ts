// Text opener: how the first text we send in a conversation starts, e.g. "Hi Ada, it's Grace
// from UrbanMop." It is put in the reply box for the agent to carry on from; later texts in
// the same conversation have none. The wording is a setting (Support settings > Channels).

import type { Message } from './api';
import { fillTemplate } from './util';

const first = (name?: string | null) => (name || '').trim().split(/\s+/)[0] || '';

/** The opener for this person from this agent, or '' when there is none to offer. */
export function textOpener(template: string | undefined | null, { contactFirstName, agentName }: { contactFirstName: string; agentName?: string | null }) {
  const t = String(template || '');
  if (!t.trim()) return '';
  const mine = first(agentName);
  // Without the agent's name the line would read "it's  from…": better none than a broken one.
  // An email address is not a name either (people who have not been renamed yet).
  if (/\{\{\s*my_first_name\s*\}\}/.test(t) && (!mine || mine.includes('@'))) return '';
  return fillTemplate(t, { first_name: contactFirstName, my_first_name: mine });
}

/** True until we have texted in this conversation: the next text is the first one. */
export function isFirstText(messages: Pick<Message, 'conversation_id' | 'kind' | 'direction' | 'channel'>[], conversationId: number) {
  return !messages.some((m) => Number(m.conversation_id) === Number(conversationId) && m.kind === 'message' && m.direction === 'out' && m.channel === 'sms');
}
