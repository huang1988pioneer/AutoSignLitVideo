import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCheckinRecord, formatCompactResultLine, buildStreaksMarkdown } from './checkin-result.mjs';
import { interpretSignList, interpretUserPoints } from './litmedia-checkin.mjs';

assert.equal(interpretUserPoints({ vip_times: 2291, free_times: 0 }), 2291);
assert.equal(interpretUserPoints({ vip_times: 2000, free_times: 291 }), 2291);
assert.equal(interpretUserPoints({ credit: 2291 }), 2291);
assert.equal(interpretUserPoints({ credits: '2,291' }), 2291);
assert.equal(interpretUserPoints({ points: 2291 }), 2291);
assert.equal(interpretUserPoints({ points_num: 5 }), null, 'daily reward tier is not remaining points');
assert.equal(interpretUserPoints({ continue_day: 4, button_status: 3 }), null);
assert.equal(interpretUserPoints({ credit: { credit: 2291 } }), 2291);
assert.equal(interpretUserPoints(2291), 2291);
assert.equal(interpretUserPoints(null), null);

const taipeiNoon = (date) => new Date(`${date}T12:00:00+08:00`);

const record = buildCheckinRecord({
  accountIndex: 6,
  accountLabel: 'samafengtu-checkin',
  result: {
    status: 'already_done',
    message: 'Already checked in today.',
    continueDay: 4,
    pointsAwarded: 5,
    creditBalance: 2291,
    lastSignDay: '2026-09-05'
  },
  now: taipeiNoon('2026-09-05')
});

assert.equal(record.creditBalance, 2291);
assert.equal(record.nextCheckinDate, '2026-09-06', 'points keep the daily cadence');
assert.equal(
  formatCompactResultLine(record),
  '- #6 samafengtu: already_done reward=+5 streak=4 points=2291 next=2026-09-06'
);

// A coupon reward (type=2) jumps the next check-in to the 1st of next month.
const couponRecord = buildCheckinRecord({
  accountIndex: 4,
  accountLabel: 'fengwithting0831-checkin (4)',
  result: {
    status: 'checked_in',
    message: 'Daily check-in completed successfully.',
    continueDay: 5,
    rewardType: 'coupon',
    discountRate: 10,
    creditBalance: 895,
    lastSignDay: '2026-12-19'
  },
  now: taipeiNoon('2026-12-19')
});
assert.equal(couponRecord.rewardType, 'coupon');
assert.equal(couponRecord.discountRate, 10);
assert.equal(couponRecord.nextCheckinDate, '2027-01-01');
assert.equal(
  formatCompactResultLine(couponRecord),
  '- #4 fengwithting0831: checked_in reward=coupon:10% streak=5 points=895 next=2027-01-01'
);

// Failed runs do not schedule a jump; they retry on the next window.
const failedRecord = buildCheckinRecord({
  accountIndex: 4,
  accountLabel: 'fengwithting0831-checkin (4)',
  result: { status: 'failed', message: 'boom', rewardType: 'coupon', discountRate: 10 },
  now: taipeiNoon('2026-12-19')
});
assert.equal(failedRecord.nextCheckinDate, null);

// Sign-list: claimed coupon entry is today's reward.
const couponSignList = interpretSignList({
  code: 200,
  data: {
    continue_day: 1,
    button_status: 3,
    current_rewards_data: [
      { day: 1, type: 2, points_num: 0, discount_rate: 5, singed_status: 2 },
      { day: 2, type: 2, points_num: 0, discount_rate: 5, singed_status: 1 },
      { day: 3, type: 2, points_num: 0, discount_rate: 10, singed_status: 0 }
    ]
  }
});
assert.equal(couponSignList.alreadyDone, true);
assert.equal(couponSignList.todayRewardType, 'coupon');
assert.equal(couponSignList.todayDiscountRate, 5);

// Sign-list: active entry decides the upcoming reward before clicking.
const pointsSignList = interpretSignList({
  code: 200,
  data: {
    continue_day: 2,
    button_status: 1,
    current_rewards_data: [
      { day: 2, type: 2, points_num: 0, discount_rate: 5, singed_status: 2 },
      { day: 3, type: 1, points_num: 15, discount_rate: 0, singed_status: 1 }
    ]
  }
});
assert.equal(pointsSignList.alreadyDone, false);
assert.equal(pointsSignList.available, true);
assert.equal(pointsSignList.todayRewardType, 'points');
assert.equal(pointsSignList.todayPoints, 15);

// 2026-11 7-day check-in schema: claimable day -> available with that day's reward.
const webSignDays = (overrides = {}) => [
  { day: 1, status: 'claimed', reward: { type: 1, points_num: 20, bonus_points: 0 } },
  { day: 2, status: 'claimable', reward: { type: 1, points_num: 5, bonus_points: 0 } },
  ...[3, 4, 5, 6].map((day) => ({
    day,
    status: 'unclaimed',
    reward: { type: 1, points_num: 5, bonus_points: 0 }
  })),
  { day: 7, status: 'unclaimed', reward: { type: 2, points_num: 0, discount_rate: 10, discount_type: 2 } }
].map((item) => ({ ...item, ...(overrides[item.day] ?? {}) }));

const claimableWebSignList = interpretSignList({
  code: 200,
  data: {
    member_state: 'free',
    status: 'claimable',
    day: 2,
    week: 1,
    streak_days: 1,
    remaining_days: 6,
    days: webSignDays(),
    claimed_points: 20,
    claimed_coupons: 0,
    coupon_pending: false
  }
});
assert.equal(claimableWebSignList.alreadyDone, false);
assert.equal(claimableWebSignList.available, true);
assert.equal(claimableWebSignList.todayRewardType, 'points');
assert.equal(claimableWebSignList.todayPoints, 5);
assert.equal(claimableWebSignList.continueDay, 1);

// Claimed today -> already done; the claimed day's reward type drives the coupon jump.
const claimedWebSignList = interpretSignList({
  code: 200,
  data: {
    member_state: 'free',
    status: 'claimed',
    day: 7,
    week: 1,
    streak_days: 7,
    remaining_days: 1,
    days: webSignDays({ 2: { status: 'claimed' }, 7: { status: 'claimed' } }),
    claimed_points: 45,
    claimed_coupons: 1,
    coupon_pending: false
  }
});
assert.equal(claimedWebSignList.alreadyDone, true);
assert.equal(claimedWebSignList.available, false);
assert.equal(claimedWebSignList.todayRewardType, 'coupon');
assert.equal(claimedWebSignList.todayDiscountRate, 10);
assert.match(claimedWebSignList.lastSignDay, /^\d{4}-\d{2}-\d{2}$/);

// Cycle finished (day 8, status ended): nothing to claim today, no reward jump.
const endedWebSignList = interpretSignList({
  code: 200,
  data: {
    member_state: 'free',
    status: 'ended',
    day: 8,
    week: 1,
    streak_days: 0,
    remaining_days: 0,
    days: webSignDays({ 2: { status: 'claimed' }, 3: { status: 'claimed' }, 4: { status: 'claimed' }, 5: { status: 'claimed' }, 6: { status: 'claimed' }, 7: { status: 'claimed' } }),
    claimed_points: 60,
    claimed_coupons: 1,
    coupon_pending: false
  }
});
assert.equal(endedWebSignList.alreadyDone, true);
assert.equal(endedWebSignList.todayRewardType, null);
assert.equal(endedWebSignList.todayPoints, null);

// Logged out / IP limited states.
const loginWebSignList = interpretSignList({ code: 200, data: { status: 'login', days: [] } });
assert.equal(loginWebSignList.loginRequired, true);
assert.equal(loginWebSignList.alreadyDone, false);
assert.equal(loginWebSignList.available, false);
const limitedWebSignList = interpretSignList({ code: 200, data: { status: 'ip_limited', days: [] } });
assert.equal(limitedWebSignList.blocked, true);
assert.equal(limitedWebSignList.available, false);

const markdown = buildStreaksMarkdown({
  generatedAt: '2026-09-05T00:00:00.000Z',
  accountCount: 1,
  streakReportedCount: 1,
  totalStreakDays: 4,
  pointsReportedCount: 1,
  totalPoints: 2291,
  accounts: [record]
});
assert.match(markdown, /剩餘點數合計 \| \*\*2,291\*\*/);
assert.match(markdown, /\*\*2291\*\*/);

const testDir = await mkdtemp(join(tmpdir(), 'litmedia-points-'));
try {
  const inputs = join(testDir, 'accounts');
  const summary = join(testDir, 'summary.md');
  await mkdir(inputs);
  async function summarize(balances) {
    const records = balances.map((creditBalance, i) => ({
      account: i + 1, status: 'already_done', pointsAwarded: 99, creditBalance
    }));
    await writeFile(join(inputs, 'checkin-result.json'), JSON.stringify(records));
    await writeFile(summary, '');
    execFileSync(process.execPath, [fileURLToPath(new URL('./summarize-checkin-results.mjs', import.meta.url)), inputs], {
      env: { ...process.env, LITMEDIA_SUMMARY_DIR: testDir, LITMEDIA_SCHEDULED_ACCOUNTS: '3', GITHUB_STEP_SUMMARY: summary }
    });
    return readFile(summary, 'utf8');
  }
  assert.match(await summarize([1500, 230, 0]), /1,730 點.*全部帳號[\s\S]*3 \/ 3 個帳號/);
  assert.match(await summarize([0, null]), /0 點.*已回報帳號小計[\s\S]*1 \/ 3 個帳號/);
  assert.match(await summarize([]), /尚無帳號回報點數[\s\S]*0 \/ 3 個帳號/);
} finally {
  await rm(testDir, { recursive: true, force: true });
}

console.log('checkin-result.test.mjs: ok');
