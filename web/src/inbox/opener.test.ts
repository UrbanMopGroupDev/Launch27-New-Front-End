import { describe, expect, it } from 'vitest';
import { isFirstText, textOpener } from './opener';

const T = "Hi {{first_name}}, it's {{my_first_name}} from UrbanMop. ";

describe('text opener', () => {
  it('fills in the person and the agent, first names only', () => {
    expect(textOpener(T, { contactFirstName: 'Ada', agentName: 'Grace Sample' })).toBe("Hi Ada, it's Grace from UrbanMop. ");
  });

  it('is off when the setting is empty', () => {
    expect(textOpener('', { contactFirstName: 'Ada', agentName: 'Grace Sample' })).toBe('');
    expect(textOpener('   ', { contactFirstName: 'Ada', agentName: 'Grace Sample' })).toBe('');
    expect(textOpener(undefined, { contactFirstName: 'Ada', agentName: 'Grace Sample' })).toBe('');
  });

  it('offers none rather than a broken line when the agent has no real name', () => {
    expect(textOpener(T, { contactFirstName: 'Ada', agentName: '' })).toBe('');
    expect(textOpener(T, { contactFirstName: 'Ada', agentName: 'grace@example.com' })).toBe('');
    // A wording without the agent's name does not need one.
    expect(textOpener('Hi {{first_name}}, this is UrbanMop. ', { contactFirstName: 'Ada', agentName: '' })).toBe('Hi Ada, this is UrbanMop. ');
  });

  it('is for the first text we send in the conversation only', () => {
    const inbound = { conversation_id: 7, kind: 'message' as const, direction: 'in' as const, channel: 'sms' as const };
    expect(isFirstText([], 7)).toBe(true);
    expect(isFirstText([inbound], 7)).toBe(true);
    expect(isFirstText([inbound, { ...inbound, direction: 'out' }], 7)).toBe(false);
    // An email we sent, a note, or a text in another conversation do not count.
    expect(isFirstText([{ ...inbound, direction: 'out', channel: 'email' }, { ...inbound, kind: 'note', direction: null }, { ...inbound, conversation_id: 8, direction: 'out' }], 7)).toBe(true);
  });
});
