import { describe, it, expect } from 'vitest';
import { pdaKey, inPda } from '../src/services/pda.js';

describe('Torn PDA', () => {
  it('outside PDA the placeholder is left as written, which is not a key', () => {
    expect(pdaKey()).toBeNull();
    expect(inPda({})).toBe(false);
  });

  it('inside PDA the placeholder has become the player\'s 16-character key', () => {
    expect(pdaKey(' AbCdEf0123456789 ')).toBe('AbCdEf0123456789');
    expect(pdaKey('###PDA-APIKEY###')).toBeNull();
    expect(pdaKey('')).toBeNull();
  });

  it('spots PDA\'s web view even when the player has not shared a key', () => {
    expect(inPda({ flutter_inappwebview: {} })).toBe(true);
  });
});
