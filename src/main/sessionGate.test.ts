import { describe, expect, it, vi } from 'vitest';
import { SessionGate } from './sessionGate';

describe('company session gate', () => {
  it('admits only the captured company revision', () => {
    const gate = new SessionGate();
    gate.initialize('company-a', 4);

    const lease = gate.enter({ companyId: 'company-a', revision: 4 });
    expect(() => gate.assertCurrent({ companyId: 'company-a', revision: 3 }))
      .toThrowError(expect.objectContaining({ code: 'SESSION_STALE' }));
    expect(() => gate.enter({ companyId: 'company-b', revision: 4 }))
      .toThrowError(expect.objectContaining({ code: 'SESSION_STALE' }));
    lease.release();
  });

  it('freezes admission, cancels and drains requests before a successful transition', async () => {
    const gate = new SessionGate();
    gate.initialize('company-a', 1);
    const cancelled = vi.fn();
    const lease = gate.enter({ companyId: 'company-a', revision: 1 }, cancelled);
    let operationRan = false;

    const transition = gate.transition('company-b', () => {
      operationRan = true;
    }, 100);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(gate.isTransitioning()).toBe(true);
    expect(() => gate.enter({ companyId: 'company-a', revision: 1 }))
      .toThrowError(expect.objectContaining({ code: 'COMPANY_SWITCH_IN_PROGRESS' }));
    lease.release();
    await transition;

    expect(operationRan).toBe(true);
    expect(gate.getSession()).toEqual({ companyId: 'company-b', revision: 2 });
    expect(gate.isTransitioning()).toBe(false);
  });

  it('keeps the old session and revision when a transition fails or times out draining', async () => {
    const gate = new SessionGate();
    gate.initialize('company-a', 7);

    await expect(gate.transition('company-b', () => { throw new Error('open failed'); }, 100))
      .rejects.toThrow('open failed');
    expect(gate.getSession()).toEqual({ companyId: 'company-a', revision: 7 });
    expect(gate.isTransitioning()).toBe(false);

    const lease = gate.enter({ companyId: 'company-a', revision: 7 });
    await expect(gate.transition('company-b', () => undefined, 20))
      .rejects.toMatchObject({ code: 'COMPANY_SWITCH_IN_PROGRESS' });
    expect(gate.getSession()).toEqual({ companyId: 'company-a', revision: 7 });
    expect(gate.isTransitioning()).toBe(false);
    lease.release();
  });

  it('allows an exclusive export owner to drain peers without waiting on itself', async () => {
    const gate = new SessionGate();
    gate.initialize('company-a', 2);
    const owner = gate.enter({ companyId: 'company-a', revision: 2 });
    let cancellable: ReturnType<typeof gate.enter> | undefined;
    const cancelledPeer = vi.fn(() => cancellable?.release());
    cancellable = gate.enter({ companyId: 'company-a', revision: 2 }, cancelledPeer);

    const releaseExclusive = await gate.beginExclusive(owner.requestId, 100);
    expect(cancelledPeer).toHaveBeenCalledOnce();
    expect(gate.isTransitioning()).toBe(true);
    expect(() => gate.enter({ companyId: 'company-a', revision: 2 }))
      .toThrowError(expect.objectContaining({ code: 'COMPANY_SWITCH_IN_PROGRESS' }));

    releaseExclusive();
    owner.release();
    cancellable.release();
    expect(gate.getSession()).toEqual({ companyId: 'company-a', revision: 2 });
  });
});
