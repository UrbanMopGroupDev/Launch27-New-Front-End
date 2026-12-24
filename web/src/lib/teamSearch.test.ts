import { describe, expect, test } from 'vitest';
import { cleanerHits, foldText, matchesTeam, searchTeams, teamPerson } from './teamSearch';

const ada = { id: 1, title: '(1)(F)Ada Example', first_name: 'Ada', last_name: 'Example', email: 'ada@example.com', phone: '(613) 555-0101', brand: 'residential' };
const ben = { id: 2, title: '(2)(M)Ben-Zoé Test', first_name: 'Ben-Zoé', last_name: 'Test', email: 'ben@example.com', phone: '613-555-0102', brand: 'commercial' };
const cat = { id: 3, title: 'Cat Sample', first_name: '', last_name: '', email: '', phone: '', brand: 'commercial' };
const all = [ada, ben, cat];
const residential = (t: { brand: string }) => t.brand === 'residential';

describe('finding a cleaner', () => {
  test('accents, hyphens and capitals do not matter', () => {
    expect(foldText('Ben-Zoé  O’Test')).toBe('ben zoe o test');
    for (const q of ['ben-zoé', 'Ben Zoe', 'ben-zoe test', 'test ben', 'BEN']) expect(matchesTeam(ben, q)).toBe(true);
    expect(matchesTeam(ben, 'ben sample')).toBe(false);
    expect(matchesTeam(ada, 'ada@example')).toBe(true);
  });

  test('a phone number in any format', () => {
    for (const q of ['6135550102', '(613) 555-0102', '613.555.0102', '+1 613 555 0102', '555-0102']) expect(matchesTeam(ben, q)).toBe(true);
    expect(matchesTeam(ada, '613-555-0102')).toBe(false);
    expect(matchesTeam(cat, '555-0102')).toBe(false);
  });

  test("the Teams list: nothing typed is this business's cleaners only", () => {
    expect(searchTeams(all, '', residential)).toEqual({ own: [ada], other: [] });
    expect(searchTeams(all, '   ', residential)).toEqual({ own: [ada], other: [] });
  });

  test('the Teams list: a search also finds cleaners of the other business, kept apart', () => {
    expect(searchTeams(all, 'ben zoe', residential)).toEqual({ own: [], other: [ben] });
    expect(searchTeams(all, 'sample', residential)).toEqual({ own: [], other: [cat] });
    expect(searchTeams(all, 'a', residential)).toEqual({ own: [ada], other: [ben, cat] });
    expect(searchTeams(all, 'nobody', residential)).toEqual({ own: [], other: [] });
  });

  test('Ctrl+K: cleaners from Launch27 who are not already among the contacts found', () => {
    expect(cleanerHits(all, 'ben').map((t) => t.id)).toEqual([2]);
    expect(cleanerHits(all, 'ben', [{ l27_team_id: 2 }])).toEqual([]);
    expect(cleanerHits(all, 'b')).toEqual([]);
    expect(cleanerHits(undefined, 'ben')).toEqual([]);
    expect(cleanerHits(all, 'a e', [], 1).length).toBe(1);
  });

  test('the name shown: the cleaner, else the team', () => {
    expect(teamPerson(ben)).toBe('Ben-Zoé Test');
    expect(teamPerson(cat)).toBe('Cat Sample');
  });
});
