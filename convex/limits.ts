import { ConvexError, v } from 'convex/values';
import { internalMutation, mutation, query, type MutationCtx } from './_generated/server';
import { components, internal } from './_generated/api';
import { RateLimiter, MINUTE, DAY } from '@convex-dev/rate-limiter';

export const SHARED_REQUESTS_PER_DAY = 100;
const GUEST_REQUESTS_PER_INSTALL_PER_DAY = 100;
const GUEST_REQUESTS_PER_DAY = 10_000;
const GUEST_INSTALL_RETENTION = 2 * DAY;

export const rateLimiter = new RateLimiter(components.rateLimiter, {
  relayWarmup: { kind: 'token bucket', rate: 2, period: MINUTE, capacity: 1 },
  fallback: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 3 },
  guestBurst: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 10 },
  guestInstallDaily: { kind: 'fixed window', rate: GUEST_REQUESTS_PER_INSTALL_PER_DAY, period: DAY, start: 0 },
  guestGlobalBurst: { kind: 'token bucket', rate: GUEST_REQUESTS_PER_DAY, period: DAY, capacity: 100 },
  guestDaily: { kind: 'fixed window', rate: GUEST_REQUESTS_PER_DAY, period: DAY, start: 0 },
  fallbackAccountDaily: { kind: 'fixed window', rate: 25, period: DAY, start: 0 },
  fallbackDaily: { kind: 'token bucket', rate: SHARED_REQUESTS_PER_DAY, period: DAY, capacity: SHARED_REQUESTS_PER_DAY },
});

function configuredGuestLimit(): number {
  const limit = Number(process.env.GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT);
  return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 31 * GUEST_REQUESTS_PER_DAY) : 0;
}

// Check the shared cooldown in the Convex runtime before starting a Node
// worker. A warmup never debits the caller's parse allowance.
export const prewarm = mutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const { ok } = await rateLimiter.limit(ctx, 'relayWarmup');
    if (ok) await ctx.scheduler.runAfter(0, internal.temporal.warm, {});
    return null;
  },
});

export const guestFallbackEnabled = query({
  args: {},
  returns: v.boolean(),
  handler: () => configuredGuestLimit() > 0,
});

function rejectGuestQuota(tier: string, code: 'rate_limited' | 'shared_limit', message: string): never {
  // Sample rejections so unauthenticated traffic cannot flood the relay logs.
  if (Math.random() < 0.01) console.warn('guest_quota_rejected', { tier });
  throw new ConvexError({ code, message });
}

async function checkInstallQuota(ctx: MutationCtx, guestInstallId: string) {
  const install = await rateLimiter.limit(ctx, 'guestInstallDaily', { key: guestInstallId });
  if (!install.ok) {
    rejectGuestQuota('install_daily', 'shared_limit', 'This install has reached its daily smart parsing limit. Try again tomorrow.');
  }
  const burst = await rateLimiter.limit(ctx, 'guestBurst', { key: guestInstallId });
  if (!burst.ok) {
    rejectGuestQuota('install_burst', 'rate_limited', 'Smart parsing is busy. Wait a few seconds, then try again.');
  }
}

async function reserveGuestRequest(ctx: MutationCtx, monthlyLimit: number) {
  const month = new Date().toISOString().slice(0, 7);
  const [budget, duplicate] = await ctx.db.query('guestBudget').withIndex('by_month', q => q.eq('month', month)).take(2);
  if (duplicate) {
    console.warn('guest_monthly_budget_duplicate', { month });
    throw new ConvexError({ code: 'admission_unavailable', message: 'Smart parsing is temporarily unavailable. Try again shortly.' });
  }
  const daily = await rateLimiter.limit(ctx, 'guestDaily');
  const sharedMessage = 'Smart parsing has reached its shared guest limit. Try again later.';
  if ((budget?.requests ?? 0) >= monthlyLimit) rejectGuestQuota('monthly_budget', 'shared_limit', sharedMessage);
  if (!daily.ok) rejectGuestQuota('global_daily', 'shared_limit', sharedMessage);

  const globalBurst = await rateLimiter.limit(ctx, 'guestGlobalBurst');
  const monthlyPace = await rateLimiter.limit(ctx, 'guestMonthlyPace', {
    config: {
      kind: 'token bucket',
      rate: monthlyLimit,
      period: 31 * DAY,
      capacity: Math.min(100, Math.max(10, Math.ceil(monthlyLimit / 31))),
    },
  });
  if (!monthlyPace.ok) {
    rejectGuestQuota('monthly_pace', 'shared_limit', 'Smart parsing has reached its guest budget pace limit. Try again later.');
  }
  if (!globalBurst.ok) {
    rejectGuestQuota('global_burst', 'shared_limit', sharedMessage);
  }
  const requests = (budget?.requests ?? 0) + 1;
  if (budget) await ctx.db.patch(budget._id, { requests });
  else await ctx.db.insert('guestBudget', { month, requests });
  if (requests === monthlyLimit) console.info('guest_monthly_allowance_exhausted', { month });
  return monthlyLimit - requests;
}

async function admitGuest(ctx: MutationCtx, guestInstallId: string | undefined, monthlyLimit: number) {
  if (!guestInstallId) throw new ConvexError({ code: 'sign_in_required', message: 'Sign in to use hosted parsing.' });
  if (!monthlyLimit) {
    throw new ConvexError({ code: 'sign_in_required', message: 'Sign in to use smart parsing while guest access is disabled.' });
  }
  await checkInstallQuota(ctx, guestInstallId);
  const remainingGuestRequests = await reserveGuestRequest(ctx, monthlyLimit);
  const lastSeenAt = Date.now();
  const guest = await ctx.db.query('guestInstalls').withIndex('by_install', q => q.eq('installId', guestInstallId)).unique();
  if (guest) await ctx.db.patch(guest._id, { lastSeenAt });
  else await ctx.db.insert('guestInstalls', { installId: guestInstallId, lastSeenAt });
  return { remainingGuestRequests };
}

export const admit = internalMutation({
  args: { guestInstallId: v.optional(v.string()) },
  returns: v.union(v.null(), v.object({ remainingGuestRequests: v.number() })),
  handler: async (ctx, { guestInstallId }) => {
    // Throwing rolls back quota debits, including component mutations.
    const identity = await ctx.auth.getUserIdentity();
    const monthlyLimit = configuredGuestLimit();
    if (guestInstallId || !identity) {
      return admitGuest(ctx, guestInstallId, monthlyLimit);
    }
    const limit = await rateLimiter.limit(ctx, 'fallback', { key: identity.tokenIdentifier });
    if (!limit.ok) throw new ConvexError({ code: 'rate_limited', message: 'Smart parsing is busy. Wait a few seconds, then try again.' });
    const daily = await rateLimiter.limit(ctx, 'fallbackDaily');
    if (!daily.ok) {
      console.warn('shared_daily_limit_reached');
      throw new ConvexError({ code: 'shared_limit', message: 'Smart parsing has reached its shared daily limit. Try again later.' });
    }
    if (monthlyLimit) {
      const accountDaily = await rateLimiter.limit(ctx, 'fallbackAccountDaily', { key: identity.tokenIdentifier });
      if (!accountDaily.ok) throw new ConvexError({ code: 'account_daily_limit', message: 'This account has reached its daily smart parsing limit. Try again tomorrow.' });
    }
    return null;
  },
});

export const pruneGuestInstalls = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const cutoff = Date.now() - GUEST_INSTALL_RETENTION;
    const expired = await ctx.db.query('guestInstalls').withIndex('by_last_seen', q => q.lt('lastSeenAt', cutoff)).take(100);
    for (const guest of expired) {
      await rateLimiter.reset(ctx, 'guestBurst', { key: guest.installId });
      await rateLimiter.reset(ctx, 'guestInstallDaily', { key: guest.installId });
      await ctx.db.delete(guest._id);
    }
    return null;
  },
});
