import { describe, expect, it } from 'vitest';
import { validateSecurePath } from './pathSecurity';

describe('Windows path security', () => {
  it('rejects alternate data streams and traversal components', () => {
    if (process.platform !== 'win32') return;
    expect(() => validateSecurePath('C:\\temp\\report.txt:payload', { allowRelativePath: false }))
      .toThrow(/非法字符/);
    expect(() => validateSecurePath('C:\\temp\\..\\outside.db', { allowRelativePath: false }))
      .toThrow(/遍历/);
  });

  it('allows ordinary filenames containing two dots when they are not path segments', () => {
    if (process.platform !== 'win32') return;
    expect(validateSecurePath('C:\\temp\\report..backup.txt', { allowRelativePath: false }))
      .toBe('C:\\temp\\report..backup.txt');
  });
});
