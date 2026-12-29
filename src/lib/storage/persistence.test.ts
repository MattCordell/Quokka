import { describe, expect, it, beforeEach } from 'vitest';
import {
  SCHEMA_VERSION,
  saveUsage,
  loadUsage,
  saveMapping,
  loadMapping,
  listStoredNmis,
  clearAllUsage,
  savePlans,
  loadPlans,
} from './persistence';
import type { NmiData } from '../nem12';
import type { RegisterMapping } from '../mapping/types';
import type { FlatPlan, TouPlan } from '../plan/types';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function usage(nmi: string): NmiData {
  return { nmi, registers: [], firstDate: '20250701', lastDate: '20250702', dayCount: 2 };
}

function mapping(nmi: string): RegisterMapping {
  return { nmi, registers: { E1: 'General' } };
}

function plan(id: string): FlatPlan {
  return {
    id,
    name: 'Test Plan',
    retailer: 'Test Co',
    type: 'flat_rate',
    supply: { generalCentsPerDay: 100, controlledLoadCentsPerDay: 5 },
    usage: { generalRateCentsPerKwh: 30 },
    controlledLoad: { rateCentsPerKwh: 20 },
    feedInRateCentsPerKwh: 5,
    discounts: [],
  };
}

function touPlan(id: string): TouPlan {
  return {
    id,
    name: 'Test TOU Plan',
    retailer: 'Test Co',
    type: 'time_of_use',
    supply: { generalCentsPerDay: 110, controlledLoadCentsPerDay: 5 },
    touBands: [
      {
        label: 'All week',
        startTime: '00:00',
        endTime: '24:00',
        rateCentsPerKwh: 25,
        days: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'],
      },
    ],
    controlledLoad: { rateCentsPerKwh: 20 },
    feedInRateCentsPerKwh: 5,
    discounts: [],
  };
}

describe('persistence', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('round-trips usage', () => {
    const data = usage('6407000000');
    expect(saveUsage(data, storage)).toEqual({ ok: true });
    expect(loadUsage('6407000000', storage)).toEqual(data);
  });

  it('round-trips mapping', () => {
    const data = mapping('6407000000');
    expect(saveMapping(data, storage)).toEqual({ ok: true });
    expect(loadMapping('6407000000', storage)).toEqual(data);
  });

  it('envelopes with schemaVersion and savedAt', () => {
    saveUsage(usage('6407000000'), storage);
    const raw = JSON.parse(storage.getItem('quokka:usage:6407000000') ?? '{}');
    expect(raw.schemaVersion).toBe(SCHEMA_VERSION);
    expect(typeof raw.savedAt).toBe('string');
  });

  it('lists stored NMIs', () => {
    saveUsage(usage('A'), storage);
    saveUsage(usage('B'), storage);
    expect(listStoredNmis(storage).sort()).toEqual(['A', 'B']);
  });

  it('clearAllUsage removes usage and mapping but leaves the plan library', () => {
    saveUsage(usage('A'), storage);
    saveMapping(mapping('A'), storage);
    savePlans([plan('plan-a')], storage);

    clearAllUsage({}, storage);

    expect(loadUsage('A', storage)).toBeNull();
    expect(loadMapping('A', storage)).toBeNull();
    expect(loadPlans(storage)).toEqual([plan('plan-a')]);
  });

  it('round-trips the plan library as a single list', () => {
    const plans = [plan('plan-a'), plan('plan-b')];
    expect(savePlans(plans, storage)).toEqual({ ok: true });
    expect(loadPlans(storage)).toEqual(plans);
  });

  it('loadPlans returns [] when nothing is stored', () => {
    expect(loadPlans(storage)).toEqual([]);
  });

  it('loadPlans returns [] for corrupt JSON or a bumped schemaVersion', () => {
    storage.setItem('quokka:plans:v2', '{not json');
    expect(loadPlans(storage)).toEqual([]);

    storage.setItem(
      'quokka:plans:v2',
      JSON.stringify({ schemaVersion: 999, savedAt: 'x', data: [plan('plan-a')] }),
    );
    expect(loadPlans(storage)).toEqual([]);
  });

  it('drops a malformed plan (e.g. a non-numeric rate) instead of surfacing a NaN bill', () => {
    const malformed = { ...plan('plan-bad'), usage: { generalRateCentsPerKwh: 'oops' } };
    storage.setItem(
      'quokka:plans:v2',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        savedAt: 'x',
        data: [plan('plan-good'), malformed],
      }),
    );

    expect(loadPlans(storage)).toEqual([plan('plan-good')]);
  });

  it('round-trips a TOU plan alongside a flat plan in the same library', () => {
    const plans = [plan('plan-a'), touPlan('plan-tou')];
    expect(savePlans(plans, storage)).toEqual({ ok: true });
    expect(loadPlans(storage)).toEqual(plans);
  });

  it('drops a TOU plan with a shape-malformed band instead of surfacing a NaN bill', () => {
    const malformed = {
      ...touPlan('plan-tou-bad'),
      touBands: [{ ...touPlan('x').touBands[0], rateCentsPerKwh: 'oops' }],
    };
    storage.setItem(
      'quokka:plans:v2',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        savedAt: 'x',
        data: [touPlan('plan-tou-good'), malformed],
      }),
    );

    expect(loadPlans(storage)).toEqual([touPlan('plan-tou-good')]);
  });

  it('round-trips a discounted plan', () => {
    const discounted: FlatPlan = {
      ...plan('plan-discount'),
      discounts: [
        {
          id: 'd1',
          label: 'Direct debit',
          kind: 'guaranteed',
          percent: 10,
          components: ['usage', 'supply'],
        },
      ],
    };
    expect(savePlans([discounted], storage)).toEqual({ ok: true });
    expect(loadPlans(storage)).toEqual([discounted]);
  });

  it('drops a plan with a discount percent out of range (e.g. 150) instead of a malformed bill', () => {
    const badPercent = {
      ...plan('plan-bad-percent'),
      discounts: [{ id: 'd1', label: '', kind: 'guaranteed', percent: 150, components: ['usage'] }],
    };
    storage.setItem(
      'quokka:plans:v2',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        savedAt: 'x',
        data: [plan('plan-good'), badPercent],
      }),
    );

    expect(loadPlans(storage)).toEqual([plan('plan-good')]);
  });

  it('still loads a discounts: [] plan saved at schema v1', () => {
    storage.setItem(
      'quokka:plans',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 'x',
        data: [plan('plan-a')],
      }),
    );

    expect(loadPlans(storage)).toEqual([plan('plan-a')]);
  });

  describe('data saved by version 1 (ADR-0019)', () => {
    function saveV1(key: string, data: unknown) {
      storage.setItem(key, JSON.stringify({ schemaVersion: 1, savedAt: 'x', data }));
    }

    function v1Plan(id: string, cl1Rate: number, cl2Rate: number) {
      return {
        ...plan(id),
        supply: { generalCentsPerDay: 100, cl1CentsPerDay: 5, cl2CentsPerDay: 0 },
        controlledLoad: { cl1RateCentsPerKwh: cl1Rate, cl2RateCentsPerKwh: cl2Rate },
      };
    }

    it('keeps every saved plan, with one controlled load rate and supply charge', () => {
      saveV1('quokka:plans', [v1Plan('plan-a', 20, 0), v1Plan('plan-b', 18, 22)]);

      expect(loadPlans(storage)).toEqual([
        plan('plan-a'),
        { ...plan('plan-b'), controlledLoad: { rateCentsPerKwh: 22 } },
      ]);
    });

    it('still drops a plan whose old rate was not a number', () => {
      saveV1('quokka:plans', [
        v1Plan('plan-a', 20, 0),
        { ...v1Plan('plan-bad', 20, 0), controlledLoad: { cl1RateCentsPerKwh: 'oops' } },
      ]);

      expect(loadPlans(storage)).toEqual([plan('plan-a')]);
    });

    it('maps CL1 and CL2 registers to Controlled Load and leaves the rest', () => {
      saveV1('quokka:mapping:A', {
        nmi: 'A',
        registers: { E1: 'General', E2: 'CL1', E3: 'CL2', B1: 'Generation', E4: 'Ignore' },
      });

      expect(loadMapping('A', storage)).toEqual({
        nmi: 'A',
        registers: {
          E1: 'General',
          E2: 'ControlledLoad',
          E3: 'ControlledLoad',
          B1: 'Generation',
          E4: 'Ignore',
        },
      });
    });

    it('keeps saved usage as it was', () => {
      saveV1('quokka:usage:A', usage('A'));
      expect(loadUsage('A', storage)).toEqual(usage('A'));
      expect(listStoredNmis(storage)).toEqual(['A']);
    });

    it('treats an unreadable mapping as absent rather than throwing', () => {
      saveV1('quokka:mapping:A', null);
      expect(loadMapping('A', storage)).toBeNull();
    });

    it('saves upgraded data as the current version', () => {
      saveV1('quokka:plans', [v1Plan('plan-a', 20, 0)]);
      const before = storage.getItem('quokka:plans');
      savePlans(loadPlans(storage), storage);
      expect(storage.getItem('quokka:plans')).toBe(before); // kept as a backup

      const raw = JSON.parse(storage.getItem('quokka:plans:v2') ?? '{}');
      expect(raw.schemaVersion).toBe(2);
      expect(raw.data).toEqual([plan('plan-a')]);
    });
  });

  describe('a tab still running the previous version (ADR-0019)', () => {
    const oldLibrary = JSON.stringify({ schemaVersion: 1, savedAt: 'x', data: [] });

    it('cannot replace the upgraded plan library', () => {
      savePlans([plan('plan-a')], storage);
      storage.setItem('quokka:plans', oldLibrary); // what the old build writes to

      expect(loadPlans(storage)).toEqual([plan('plan-a')]);
    });

    it('does not bring deleted plans back once version 2 exists', () => {
      storage.setItem(
        'quokka:plans',
        JSON.stringify({ schemaVersion: 1, savedAt: 'x', data: [plan('plan-old')] }),
      );
      savePlans([], storage);

      expect(loadPlans(storage)).toEqual([]);
    });
  });

  it('keeps a shape-valid TOU plan whose Band Coverage has a gap, rather than silently deleting an authored plan', () => {
    const gappy = {
      ...touPlan('plan-tou-gap'),
      touBands: [{ ...touPlan('x').touBands[0], endTime: '23:30' }], // misses the last 30 min of every day
    };
    storage.setItem(
      'quokka:plans:v2',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        savedAt: 'x',
        data: [touPlan('plan-tou-good'), gappy],
      }),
    );

    // Band Coverage validity is a pricing/UI-layer concern (Compare.svelte), not a load-time
    // gate: this plan must still be loadable so it can be viewed, edited, and fixed rather than
    // vanishing from the app and being purged from storage on the next save.
    expect(loadPlans(storage)).toEqual([touPlan('plan-tou-good'), gappy]);
  });

  it('clearAllUsage can leave mapping in place when includeMapping is false', () => {
    saveUsage(usage('A'), storage);
    saveMapping(mapping('A'), storage);

    clearAllUsage({ includeMapping: false }, storage);

    expect(loadUsage('A', storage)).toBeNull();
    expect(loadMapping('A', storage)).toEqual(mapping('A'));
  });

  it('returns null for a bumped schemaVersion', () => {
    storage.setItem(
      'quokka:usage:A',
      JSON.stringify({ schemaVersion: 999, savedAt: 'x', data: usage('A') }),
    );
    expect(loadUsage('A', storage)).toBeNull();
  });

  it('returns null for corrupt JSON', () => {
    storage.setItem('quokka:usage:A', '{not json');
    expect(loadUsage('A', storage)).toBeNull();
  });

  it('reports a quota error without throwing', () => {
    const quotaStorage: Storage = {
      length: 0,
      clear() {},
      getItem() {
        return null;
      },
      key() {
        return null;
      },
      removeItem() {},
      setItem() {
        const err = new Error('exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      },
    };

    expect(saveUsage(usage('A'), quotaStorage)).toEqual({
      ok: false,
      reason: 'quota',
      message: expect.any(String),
    });
  });
});
