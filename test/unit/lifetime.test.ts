import assert from 'node:assert/strict';
import { GRACE_MS, PreviewLifetime, START_MS, type Timers } from '../../src/server/lifetime';

class FakeTimers implements Timers {
  private now = 0;
  private next = 1;
  private readonly pending = new Map<number, { at: number; callback: () => void }>();
  set(callback: () => void, ms: number): number {
    this.pending.set(this.next, { at: this.now + ms, callback });
    return this.next++;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  advance(ms: number): void {
    this.now += ms;
    for (const [id, { at, callback }] of [...this.pending]) {
      if (at <= this.now) {
        this.pending.delete(id);
        callback();
      }
    }
  }
}

describe('PreviewLifetime', () => {
  let timers: FakeTimers;
  let ends: number;
  let lifetime: PreviewLifetime;
  beforeEach(() => {
    timers = new FakeTimers();
    ends = 0;
    lifetime = new PreviewLifetime(() => ends++, timers);
  });

  it('ends once after the tab closes and the page disconnects', () => {
    lifetime.setTab(true);
    lifetime.connect();
    lifetime.setTab(false);
    timers.advance(START_MS);
    assert.equal(ends, 0, 'the page is still connected');
    lifetime.disconnect();
    timers.advance(GRACE_MS);
    timers.advance(START_MS);
    assert.equal(ends, 1);
  });

  it('survives a reload and a move to another group', () => {
    lifetime.setTab(true);
    lifetime.connect();
    lifetime.disconnect();
    lifetime.setTab(false);
    timers.advance(GRACE_MS - 1);
    lifetime.setTab(true);
    timers.advance(START_MS);
    assert.equal(ends, 0);
  });

  it('follows the tab alone when the page never connects', () => {
    lifetime.setTab(true);
    timers.advance(START_MS * 2);
    assert.equal(ends, 0);
    lifetime.setTab(false);
    timers.advance(GRACE_MS);
    assert.equal(ends, 1);
  });

  it('ends when nothing ever shows up', () => {
    timers.advance(START_MS);
    assert.equal(ends, 1);
  });
});
