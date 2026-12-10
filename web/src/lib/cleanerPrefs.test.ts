import { describe, expect, it } from 'vitest';
import fixtures from './cleanerPrefs.fixtures.json';
import { cleanerAvoids, homeClash, homeFacts, petsAnswer, type Home } from './cleanerPrefs';
import { buildBoard, rankCandidates, type AvailabilityRow, type DispatchBooking, type DispatchTeam } from './dispatch';

// The same examples the planner is tested on (server/test/cleaner-preferences.test.js).
describe('cleaner preferences: reading', () => {
  it.each(fixtures.cleaners)('cleaner tags $tags', ({ tags, avoids }) => expect(cleanerAvoids(tags)).toEqual(avoids));
  it.each(fixtures.homes)('home: answer $answer, tags $tags', ({ answer, tags, home }) => expect(homeFacts(answer, tags)).toEqual(home));
  it.each(fixtures.clashes)('$cleaner at $home → $clash', ({ cleaner, home, clash }) => expect(homeClash(cleanerAvoids(cleaner), home as Home | null)).toBe(clash));

  it('reads tags as Launch27 sends them, and the "Any Pets?" answer among the form answers', () => {
    expect(cleanerAvoids([{ name: 'Pet allergy' }, null, { name: null }]).pets).toBe('Pet allergy');
    const fields = [{ title: 'Parking on Premise?', values: [{ label: 'Yes' }] }, { title: 'Any Pets?', values: [{ label: 'Yes - Other', other: '2 dogs' }] }];
    expect(petsAnswer(fields)).toBe('Yes - Other 2 dogs');
    expect(homeFacts(petsAnswer(fields)).pets).toBe('dog');
    expect(petsAnswer([{ title: 'Any Pets?', values: [] }])).toBeNull();
    expect(petsAnswer(undefined)).toBeNull();
  });
});

// 2026-11-02 is a Monday; 18:00Z = 1:00pm in Ottawa.
const DAY = '2026-11-02';
const weekly: AvailabilityRow[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ date: null, weekday: d, start_time: d === 0 ? null : '08:00', end_time: d === 0 ? null : '18:00', dayoff: d === 0 }));
const team = (id: number, title: string, tags: string[] = []): DispatchTeam => ({ id, title, latitude: 45.4, longitude: -75.7, tags_info: tags.map((name) => ({ name })) });
const visit = (answer: string | null, tags: string[] = []): DispatchBooking => ({
  id: 10, service_date: `${DAY}T18:00:00Z`, arrival_window: 60, duration: 120, teams: [], address: { latitude: 45.405, longitude: -75.7 },
  user: { id: 10, name: 'Client Ten', tags_info: tags.map((name, i) => ({ id: i, name })) },
  custom_fields: answer ? [{ title: 'Any Pets?', values: [{ label: answer }] }] : [],
});
const avail = new Map<number, AvailabilityRow[]>([[1, weekly], [2, weekly], [3, weekly], [4, weekly]]);
const teams = [team(1, '(1)(F)Ada Example', ['Pet allergy']), team(2, '(1)(F)Bea Sample', ['Afraid of dogs']), team(3, '(1)(M)Cal Test'), team(4, '(1)(F)Dee Example', ['Non-smoking only'])];
const ranked = (b: DispatchBooking) => rankCandidates(b, teams, buildBoard([b], avail, DAY), avail, DAY).map((c) => [c.team.id, c.fit, c.homeClash]);

describe("Dispatch suggestions: the cleaner's own pet and smoking rules", () => {
  it('a home with a dog: both cleaners who clash stay on the list, flagged, after those who are fine', () => {
    expect(ranked(visit('Yes - Dog'))).toEqual([
      [3, 'free', null],
      [4, 'free', null],
      [1, 'free', 'Pet allergy: the home has a dog'],
      [2, 'free', 'Afraid of dogs: the home has a dog'],
    ]);
  });

  it("a smoker's tag on the client flags the non-smoking-only cleaner", () => {
    expect(ranked(visit('No Pets', ['Smoker']))).toEqual([
      [1, 'free', null],
      [2, 'free', null],
      [3, 'free', null],
      [4, 'free', "Non-smoking homes only: the client's tags say they smoke"],
    ]);
  });

  it('no pets, or the question never answered: nobody is flagged', () => {
    expect(ranked(visit('No Pets')).every((c) => c[2] === null)).toBe(true);
    expect(ranked(visit(null)).every((c) => c[2] === null)).toBe(true);
  });
});
