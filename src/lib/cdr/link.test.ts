import { describe, expect, it } from 'vitest';
import { emePlanUrl, parsePlanLink } from './link';

function ok(input: string) {
  const result = parsePlanLink(input);
  if (!result.ok) throw new Error(`expected ok for ${input}: ${result.message}`);
  return result.link;
}

describe('parsePlanLink', () => {
  it('accepts a bare id and appends @EME', () => {
    expect(ok('ORI1133160MRE2')).toEqual({
      emeId: 'ORI1133160MRE2',
      prefix: 'ORI',
      cdrPlanId: 'ORI1133160MRE2@EME',
    });
  });

  it('takes the id query parameter from a full EME link', () => {
    const link = ok('https://www.energymadeeasy.gov.au/plan?id=AGL1055607MRE6&postcode=4122');
    expect(link.cdrPlanId).toBe('AGL1055607MRE6@EME');
    expect(link.prefix).toBe('AGL');
  });

  it('ignores a fragment after the query', () => {
    expect(ok('https://example.test/plan?id=ALI1234567MRE1#details').emeId).toBe('ALI1234567MRE1');
  });

  it('normalises ids that already end in @EME or %40EME to a single @EME', () => {
    expect(ok('ORI1157128MRE2@EME').cdrPlanId).toBe('ORI1157128MRE2@EME');
    expect(ok('ORI1157128MRE2%40EME').cdrPlanId).toBe('ORI1157128MRE2@EME');
    expect(ok('https://x.test/plan?id=ORI1157128MRE2%40EME').cdrPlanId).toBe('ORI1157128MRE2@EME');
    expect(ok('https://x.test/plan?id=ORI1157128MRE2@EME').cdrPlanId).toBe('ORI1157128MRE2@EME');
  });

  it('never produces a double-encoded suffix, even from a double-encoded input', () => {
    for (const input of [
      'ORI1157128MRE2%2540EME',
      'https://x.test/plan?id=ORI1157128MRE2%2540EME',
      'ORI1157128MRE2%40EME',
      'ORI1157128MRE2',
    ]) {
      const link = ok(input);
      expect(link.cdrPlanId).toBe('ORI1157128MRE2@EME');
      expect(encodeURIComponent(link.cdrPlanId)).toBe('ORI1157128MRE2%40EME');
      expect(link.cdrPlanId).not.toContain('%');
    }
  });

  it('accepts mixed case and surrounding whitespace', () => {
    const link = ok('  ori1133160mre2@eme ');
    expect(link.cdrPlanId).toBe('ORI1133160MRE2@EME');
    expect(link.prefix).toBe('ORI');
  });

  it.each([
    '',
    '   ',
    'hello world',
    'https://www.energymadeeasy.gov.au/plan',
    'https://www.energymadeeasy.gov.au/plan?postcode=4122',
    'https://x.test/plan?id=',
    '@EME',
    'AB',
    'ORI11/../x',
    'ORI1133160MRE2%',
  ])('rejects %j', (input) => {
    expect(parsePlanLink(input).ok).toBe(false);
  });
});

describe('emePlanUrl', () => {
  it.each([
    ['https://www.energymadeeasy.gov.au/plan?id=ORI0000001MRE1&postcode=4000', '4000'],
    ['https://www.energymadeeasy.gov.au/plan?postcode=4122&id=ORI0000001MRE1#x', '4122'],
    ['https://www.energymadeeasy.gov.au/plan?id=ORI0000001MRE1&postcode=40000', undefined],
    ['https://www.energymadeeasy.gov.au/plan?id=ORI0000001MRE1&postcode=4000%26x', undefined],
    ['https://www.energymadeeasy.gov.au/plan?id=ORI0000001MRE1', undefined],
    ['ORI0000001MRE1', undefined],
  ])('keeps only a four-digit postcode (%s)', (input, postcode) => {
    const parsed = parsePlanLink(input);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.link.postcode).toBe(postcode);
  });

  it('adds the postcode to the plan page link', () => {
    expect(emePlanUrl('ORI0000001MRE1', '4000')).toBe(
      'https://www.energymadeeasy.gov.au/plan?id=ORI0000001MRE1&postcode=4000',
    );
  });

  it('points at the plan page on the fixed EME host', () => {
    expect(emePlanUrl('ORI0000001MRE1')).toBe(
      'https://www.energymadeeasy.gov.au/plan?id=ORI0000001MRE1',
    );
  });
});
