import { EMPTY_PROFILE_DATA } from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import {
  checkCvFile,
  cleanProfileData,
  completeness,
  cvSource,
  dateRange,
  fieldValue,
  filledLine,
  needCount,
  splitList,
} from './profile-display';

describe('profile display', () => {
  it('counts the key fields filled', () => {
    expect(completeness({ missing: [] })).toBe(100);
    expect(completeness({ missing: ['basics.phone', 'education'] })).toBe(82);
    expect(filledLine({ missing: ['basics.phone'], cvFileName: 'cv.pdf' })).toEqual({ filled: 10, from: 'cv.pdf' });
    expect(filledLine({ missing: [], cvFileName: 'pasted.txt' }).from).toBe('your pasted CV');
    expect(needCount(1)).toBe('1 field needs you');
    expect(needCount(3)).toBe('3 fields need you');
  });

  it('says where a profile came from', () => {
    expect(cvSource('CV 2026.pdf')).toBe('From CV 2026.pdf');
    expect(cvSource('pasted.txt')).toBe('From pasted text');
    expect(cvSource(null)).toBeNull();
  });

  it('refuses files the api would refuse', () => {
    expect(checkCvFile({ name: 'cv.pdf', size: 10 })).toBeNull();
    expect(checkCvFile({ name: 'cv.png', size: 10 })).toMatch(/^Use a/);
    expect(checkCvFile({ name: 'cv.pdf', size: 0 })).toBe('This file is empty');
    expect(checkCvFile({ name: 'cv.pdf', size: 11 * 1024 * 1024 })).toBe('Too large (the limit is 10 MB)');
  });

  it('saves blanks as unknown and drops empty entries', () => {
    const cleaned = cleanProfileData({
      ...EMPTY_PROFILE_DATA,
      basics: { ...EMPTY_PROFILE_DATA.basics, fullName: '  Thandi  ', phone: '   ' },
      roles: ['Accountant', ' '],
      experience: [
        { title: 'Clerk', company: '', location: null, startDate: '2019', endDate: '', description: null },
        { title: ' ', company: null, location: null, startDate: null, endDate: null, description: '' },
      ],
      preferences: { expectedSalary: '', noticePeriod: '1 month', allowedToWorkIn: ['South Africa', ''] },
    });
    expect(cleaned.basics).toMatchObject({ fullName: 'Thandi', phone: null });
    expect(cleaned.roles).toEqual(['Accountant']);
    expect(cleaned.experience).toEqual([
      { title: 'Clerk', company: null, location: null, startDate: '2019', endDate: null, description: null },
    ]);
    expect(cleaned.preferences).toEqual({
      expectedSalary: null,
      noticePeriod: '1 month',
      allowedToWorkIn: ['South Africa'],
    });
  });

  it('reads lists, fields and dates', () => {
    expect(splitList(' South Africa, Botswana ,, ')).toEqual(['South Africa', 'Botswana']);
    expect(fieldValue({ ...EMPTY_PROFILE_DATA, skills: ['IFRS'] }, 'skills')).toEqual(['IFRS']);
    expect(fieldValue(EMPTY_PROFILE_DATA, 'preferences.noticePeriod')).toBeNull();
    expect(dateRange('2019', null)).toBe('2019 – now');
    expect(dateRange('2015', '2019')).toBe('2015 – 2019');
    expect(dateRange(null, null)).toBeNull();
  });
});
