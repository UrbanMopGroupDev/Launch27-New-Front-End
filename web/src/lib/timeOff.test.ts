import { describe, expect, it } from 'vitest';
import { daysText, noticeText } from './timeOff';

describe('daysText', () => {
  it('writes whole and half days', () => {
    expect(daysText(0)).toBe('0 days');
    expect(daysText(0.5)).toBe('½ day');
    expect(daysText(1)).toBe('1 day');
    expect(daysText(1.5)).toBe('1½ days');
    expect(daysText(3)).toBe('3 days');
    expect(daysText(12.5)).toBe('12½ days');
  });
});

describe('noticeText', () => {
  it('keeps hours under 48 h', () => {
    expect(noticeText(0)).toBe('0 h notice');
    expect(noticeText(5)).toBe('5 h notice');
    expect(noticeText(47)).toBe('47 h notice');
  });
  it('shows days from 48 h', () => {
    expect(noticeText(48)).toBe("2 days' notice");
    expect(noticeText(71)).toBe("2 days' notice");
    expect(noticeText(72)).toBe("3 days' notice");
    expect(noticeText(200)).toBe("8 days' notice");
  });
  it('says so when the cleaner was taken off after the start', () => {
    expect(noticeText(-2)).toBe('after the start');
  });
});
