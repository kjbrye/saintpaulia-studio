import { describe, it, expect, vi, beforeEach } from 'vitest';

// Every awaited query is recorded as { table, action, payload, filters } in
// the order it resolves. `failOn` maps "table:action" to an error to return.
const calls = [];
let failOn = {};
let plantRow = null;
let journalRows = [];

function resultFor(op) {
  const error = failOn[`${op.table}:${op.action}`];
  if (error) return { data: null, error };
  if (op.action === 'select' && op.table === 'plants') return { data: plantRow, error: null };
  if (op.action === 'select' && op.table === 'journal_entries') {
    return { data: journalRows, error: null };
  }
  return { data: null, error: null };
}

function query(table) {
  const op = { table, action: null, payload: null, filters: [] };
  const builder = {
    select() {
      op.action ??= 'select';
      return builder;
    },
    update(payload) {
      op.action = 'update';
      op.payload = payload;
      return builder;
    },
    delete() {
      op.action = 'delete';
      return builder;
    },
    eq(column, value) {
      op.filters.push(['eq', column, value]);
      return builder;
    },
    is(column, value) {
      op.filters.push(['is', column, value]);
      return builder;
    },
    single() {
      return builder;
    },
    then(resolve, reject) {
      calls.push(op);
      return Promise.resolve(resultFor(op)).then(resolve, reject);
    },
  };
  return builder;
}

vi.mock('../../api/supabase', () => ({
  supabase: { from: (table) => query(table) },
  requireUserId: vi.fn(),
}));

const deletePlantPhotos = vi.fn();
vi.mock('../storage', () => ({
  deletePlantPhotos: (...args) => deletePlantPhotos(...args),
}));

const { deletePlant } = await import('../plants');

const writes = () => calls.filter((c) => c.action !== 'select');
const step = (c) => `${c.table}:${c.action}`;

beforeEach(() => {
  calls.length = 0;
  failOn = {};
  plantRow = {
    cultivar_name: 'Optimara EverGrace',
    nickname: 'Grace',
    photo_url: 'https://x/plant.jpg',
    photo_urls: ['https://x/extra.jpg'],
  };
  journalRows = [{ photos: ['https://x/journal.jpg'] }];
  deletePlantPhotos.mockReset();
  deletePlantPhotos.mockResolvedValue(undefined);
});

describe('deletePlant', () => {
  it('updates sports, then deletes the plant, then cleans up, then removes photos', async () => {
    const order = [];
    deletePlantPhotos.mockImplementation(async () => {
      order.push(...writes().map(step), 'photos');
    });

    await deletePlant('p1');

    expect(order).toEqual([
      'sports:update',
      'sports:update',
      'plants:delete',
      'bloom_log:delete',
      'health_log:delete',
      'photos',
    ]);
    expect(deletePlantPhotos).toHaveBeenCalledWith([
      'https://x/plant.jpg',
      'https://x/extra.jpg',
      'https://x/journal.jpg',
    ]);
  });

  it('does not delete care logs or journal entries directly (they cascade)', async () => {
    await deletePlant('p1');
    const tables = writes().map((c) => c.table);
    expect(tables).not.toContain('care_logs');
    expect(tables).not.toContain('journal_entries');
  });

  it('fills an empty parent_cultivar_name on sports of this plant', async () => {
    await deletePlant('p1');
    const sportUpdates = writes().filter((c) => c.table === 'sports');

    expect(sportUpdates).toHaveLength(2);
    for (const u of sportUpdates) {
      expect(u.payload).toEqual({ parent_cultivar_name: 'Optimara EverGrace' });
      expect(u.filters).toContainEqual(['eq', 'parent_plant_id', 'p1']);
    }
    expect(sportUpdates.map((u) => u.filters[1])).toEqual([
      ['is', 'parent_cultivar_name', null],
      ['eq', 'parent_cultivar_name', ''],
    ]);
  });

  it('falls back to nickname, then "Unknown", for the parent name', async () => {
    plantRow = { ...plantRow, cultivar_name: '' };
    await deletePlant('p1');
    expect(writes()[0].payload).toEqual({ parent_cultivar_name: 'Grace' });

    calls.length = 0;
    plantRow = { ...plantRow, cultivar_name: null, nickname: null };
    await deletePlant('p1');
    expect(writes()[0].payload).toEqual({ parent_cultivar_name: 'Unknown' });
  });

  it('stops before deleting anything if the sports update fails', async () => {
    failOn['sports:update'] = new Error('rls');

    await expect(deletePlant('p1')).rejects.toThrow('rls');
    expect(writes().map(step)).toEqual(['sports:update', 'sports:update']);
    expect(deletePlantPhotos).not.toHaveBeenCalled();
  });

  it('leaves history and photos untouched if the plant delete fails', async () => {
    failOn['plants:delete'] = new Error('parent_required');

    await expect(deletePlant('p1')).rejects.toThrow('parent_required');
    const deletes = writes().filter((c) => c.action === 'delete');
    expect(deletes.map(step)).toEqual(['plants:delete']);
    expect(deletePlantPhotos).not.toHaveBeenCalled();
  });

  it('still resolves and removes photos if bloom/health cleanup fails after the plant is gone', async () => {
    failOn['bloom_log:delete'] = new Error('boom');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(deletePlant('p1')).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
    expect(deletePlantPhotos).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
