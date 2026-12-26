// Shared by the UI and callable handlers. Account creation is Firebase Auth
// metadata, never the editable profile or a client-supplied timestamp.
const legacyCutoff = Date.parse('2026-02-26T11:47:09-04:00');
export const asMillis = value => value?.toMillis?.() ?? (value?.toDate?.() || new Date(value || 0)).getTime();
export const isLegacyAccount = createdAt => asMillis(createdAt) > 0 && asMillis(createdAt) < legacyCutoff;
const recentConfirmation = (profile, now) => asMillis(profile.subscriptionUpdatedAt) > now - 86400000;
export function needsVerification(profile, now = Date.now()) {
  if (!profile) return false;
  if (!profile.paypalSubscriptionId) return !profile.paypalStatus && profile.isPro == null && profile.legacyPro == null;
  if (['CANCELLED', 'EXPIRED'].includes(profile.paypalStatus)) return false;
  if (profile.paypalStatus === 'ACTIVE' && asMillis(profile.currentPeriodEnd) > now) return false;
  if (profile.paypalStatus === 'ACTIVE' && profile.currentPeriodEnd && asMillis(profile.currentPeriodEnd) <= now)
    return asMillis(profile.subscriptionUpdatedAt) < now - 300000;
  return !recentConfirmation(profile, now);
}

export function accessLevel(profile, createdAt, now = Date.now()) {
  if (!profile) return 'FREE';
  const admin = profile.adminProOverride;
  if (admin?.active === true && (!admin.expiresAt || asMillis(admin.expiresAt) > now)) return 'PRO';
  if (profile.paypalSubscriptionId || profile.cancelAtPeriodEnd) {
    const status = profile.paypalStatus;
    if (profile.isPro !== true || ['EXPIRED', 'CANCELLED'].includes(status)) return 'FREE';
    if (profile.cancelAtPeriodEnd || status === 'SUSPENDED' || status === 'PAYMENT_FAILED') {
      return asMillis(profile.currentPeriodEnd) > now ? 'PRO' : 'FREE';
    }
    if (status && status !== 'ACTIVE') return 'FREE';
    return asMillis(profile.currentPeriodEnd) > now ||
      (status === 'ACTIVE' && !profile.currentPeriodEnd && recentConfirmation(profile, now)) ? 'PRO' : 'FREE';
  }
  if (profile.paypalStatus) return 'FREE';
  if (profile.isPro === true) return 'PRO';
  if (profile.isPro == null && profile.legacyPro !== false && isLegacyAccount(createdAt)) return 'PRO';
  if (profile.isPro === false && asMillis(profile.trialEndsAt) > now) return 'TRIAL';
  return 'FREE';
}
