/**
 * Reward-aware check-in scheduling.
 *
 * LitMedia tags every daily reward with `type` in both `get-web-sign-list`
 * (`current_rewards_data[].type`) and `web-checkin` (`data.type`):
 *   1 -> points (點數)
 *   2 -> coupon (折價券, including the day-7 gift box)
 *
 * Rule: when the reward collected is a coupon, the next check-in jumps to the
 * 1st day of the following month (Asia/Taipei). Points keep the daily cadence.
 */

export const REWARD_TYPE = Object.freeze({
  POINTS: 1,
  COUPON: 2
});

export const REWARD_KIND = Object.freeze({
  POINTS: 'points',
  COUPON: 'coupon'
});

/**
 * Map the LitMedia numeric reward `type` to a stable kind.
 * @param {unknown} type
 * @returns {'points' | 'coupon' | null}
 */
export function classifyRewardType(type) {
  const value = Number(type);
  if (!Number.isFinite(value)) return null;
  if (value === REWARD_TYPE.COUPON) return REWARD_KIND.COUPON;
  if (value === REWARD_TYPE.POINTS) return REWARD_KIND.POINTS;
  return null;
}

/**
 * Accept either a numeric type or an already-normalized kind.
 * @param {unknown} value
 * @returns {'points' | 'coupon' | null}
 */
export function normalizeRewardType(value) {
  if (value === REWARD_KIND.COUPON || value === REWARD_KIND.POINTS) return value;
  return classifyRewardType(value);
}

/**
 * Today's date in Asia/Taipei as YYYY-MM-DD.
 * @param {Date} [date]
 */
export function taipeiDateString(date = new Date()) {
  // en-CA yields YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

/**
 * 1st day of the following month in Asia/Taipei, as YYYY-MM-DD.
 * @param {Date} [date]
 */
export function firstDayOfNextMonthTaipei(date = new Date()) {
  const [year, month] = taipeiDateString(date).split('-').map(Number);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
}

/**
 * Add whole days to a YYYY-MM-DD calendar date.
 * @param {string} dateString
 * @param {number} days
 */
export function addDaysToDateString(dateString, days) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

/**
 * Next check-in date (YYYY-MM-DD, Asia/Taipei) for a collected reward.
 * Coupon -> 1st of next month. Points / unknown -> next day.
 * @param {{ rewardType?: unknown, now?: Date }} [options]
 */
export function nextCheckinDateForReward({ rewardType, now = new Date() } = {}) {
  if (normalizeRewardType(rewardType) === REWARD_KIND.COUPON) {
    return firstDayOfNextMonthTaipei(now);
  }
  return addDaysToDateString(taipeiDateString(now), 1);
}

/**
 * Whether a scheduled run should check in today (Taipei).
 * A missing date means "due now" so failed or new accounts retry normally.
 * @param {{ nextCheckinDate?: string | null, now?: Date }} [options]
 */
export function isCheckinDue({ nextCheckinDate, now = new Date() } = {}) {
  if (!nextCheckinDate) return true;
  // YYYY-MM-DD strings compare chronologically.
  return taipeiDateString(now) >= String(nextCheckinDate);
}

function toFiniteOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Look up one account in a published streaks.json registry and decide whether
 * a scheduled run should skip it until its next check-in date.
 * @param {{ accounts?: Array<Record<string, any>> } | null | undefined} registry
 * @param {{ account: number | string, now?: Date }} options
 */
export function findScheduledSkip(registry, { account, now = new Date() } = {}) {
  const accounts = Array.isArray(registry?.accounts) ? registry.accounts : [];
  const row = accounts.find((item) => Number(item?.account) === Number(account));
  const nextCheckinDate = row?.nextCheckinDate ? String(row.nextCheckinDate) : null;
  const state = {
    rewardType: normalizeRewardType(row?.rewardType),
    discountRate: toFiniteOrNull(row?.discountRate),
    nextCheckinDate
  };

  if (!nextCheckinDate || isCheckinDue({ nextCheckinDate, now })) {
    return { skip: false, ...state, nextCheckinDate: null };
  }

  return { skip: true, ...state };
}
