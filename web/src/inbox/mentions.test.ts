import { describe, expect, test } from 'vitest';
import { insertMention, mentionDirectory, mentionHandle, mentionHandles, mentionOffers, mentionParts, mentionTyping, mentionsToTell } from './mentions';

const ada = { id: 1, email: 'ada@example.com', name: 'Ada Example' };
const ben = { id: 2, email: 'ben.test@example.com', name: 'Ben Test' };
const cat = { id: 3, email: 'cat+ops@example.com', name: 'Cat Sample' };
const gone = { id: 4, email: 'dee@example.com', name: 'Dee Former', active: false };
const users = [ada, ben, cat, gone];
const queues = [{ slug: 'operations', name: 'Operations' }];

describe('@mentions in internal notes', () => {
  test('the handle is the start of the email, else the name without spaces', () => {
    expect(mentionHandle(ada)).toBe('ada');
    expect(mentionHandle(ben)).toBe('ben.test');
    expect(mentionHandle(cat)).toBe('catsample');
  });

  test('typing @ at the start of a word opens the picker; an email address does not', () => {
    expect(mentionTyping('Please call @be', 15)).toEqual({ start: 12, query: 'be' });
    expect(mentionTyping('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionTyping('see\n@Ad', 7)).toEqual({ start: 4, query: 'ad' });
    expect(mentionTyping('write to info@exam', 18)).toBeNull();
    expect(mentionTyping('@ada done', 9)).toBeNull();
    // Only the text before the cursor counts.
    expect(mentionTyping('@ad and more', 3)).toEqual({ start: 0, query: 'ad' });
  });

  test('offers teammates by handle, first name or last name, then queues; never you or someone turned off', () => {
    expect(mentionOffers(users, queues, '', 1).map((o) => o.handle)).toEqual(['ben.test', 'catsample', 'operations']);
    expect(mentionOffers(users, queues, 'te', 1).map((o) => o.label)).toEqual(['Ben Test']);
    expect(mentionOffers(users, queues, 'cat', 1).map((o) => o.handle)).toEqual(['catsample']);
    expect(mentionOffers(users, queues, 'op', 1).map((o) => o.label)).toEqual(['Everyone in Operations']);
    expect(mentionOffers(users, queues, 'dee', 1)).toEqual([]);
    expect(mentionOffers(users, queues, 'ada', 1)).toEqual([]);
  });

  test('picking one replaces what was typed and leaves the cursor after it', () => {
    expect(insertMention('Please call @be', 15, 'ben.test')).toEqual({ text: 'Please call @ben.test ', caret: 22 });
    expect(insertMention('@ad about the keys', 3, 'ada')).toEqual({ text: '@ada about the keys', caret: 5 });
    expect(insertMention('@bex today', 2, 'ben.test')).toEqual({ text: '@ben.test today', caret: 10 });
    expect(insertMention('no tag here', 5, 'ada')).toEqual({ text: 'no tag here', caret: 5 });
  });

  test('who a note tells: matched like the server, not yourself, a full stop after the tag is fine', () => {
    const find = mentionDirectory(users, queues);
    expect(mentionHandles('Thanks @Ada. and @ben.test, also @nobody')).toEqual(['ada', 'ben.test', 'nobody']);
    expect(mentionsToTell('Thanks @Ada. and @ben.test, also @nobody', find, 3)).toEqual(['Ada Example', 'Ben Test']);
    expect(mentionsToTell('@ben @bentest @ben.test', find, 1)).toEqual(['Ben Test']);
    expect(mentionsToTell('@ada note to self', find, 1)).toEqual([]);
    expect(mentionsToTell('@operations please look', find, 1)).toEqual(['everyone in Operations']);
    expect(mentionsToTell('mail info@example.com', find, 1)).toEqual([]);
  });

  test('editing: only people newly tagged are told', () => {
    const find = mentionDirectory(users, queues);
    expect(mentionsToTell('@ada and now @ben', find, 3, '@ada first')).toEqual(['Ben Test']);
    expect(mentionsToTell('@ada reworded', find, 3, '@ada first')).toEqual([]);
  });

  test('a saved note: tags that reach someone are marked, the rest is plain text', () => {
    const find = mentionDirectory(users, queues);
    expect(mentionParts('Hi @ada. See @nobody and info@example.com', find)).toEqual([
      { text: 'Hi ' },
      { text: '@ada', who: 'Ada Example' },
      { text: '. See @nobody and info@example.com' },
    ]);
    expect(mentionParts('no tags', find)).toEqual([{ text: 'no tags' }]);
    expect(mentionParts('', find)).toEqual([]);
  });
});
