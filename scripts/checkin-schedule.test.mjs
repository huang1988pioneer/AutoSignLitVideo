import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideGate } from './checkin-gate.mjs';
import {
  classifyRewardType,
  findScheduledSkip,
  firstDayOfNextMonthTaipei,
  isCheckinDue,
  nextCheckinDateForReward,
  taipeiDateString
} from './checkin-schedule.mjs';

const taipeiNoon = (date) => new Date(`${date}T12:00:00+08:00`);

// LitMedia reward `type`: 1 = points, 2 = coupon (折價券).
assert.equal(classifyRewardType(1), 'points');
assert.equal(classifyRewardType(2), 'coupon');
assert.equal(classifyRewardType('2'), 'coupon');
assert.equal(classifyRewardType(0), null);
assert.equal(classifyRewardType(undefined), null);

// Coupon -> 1st of next month in Asia/Taipei.
assert.equal(firstDayOfNextMonthTaipei(taipeiNoon('2026-12-19')), '2027-01-01');
assert.equal(nextCheckinDateForReward({ rewardType: 'coupon', now: taipeiNoon('2026-12-19') }), '2027-01-01');
assert.equal(nextCheckinDateForReward({ rewardType: 'coupon', now: taipeiNoon('2026-12-01') }), '2027-01-01');
assert.equal(nextCheckinDateForReward({ rewardType: 'coupon', now: taipeiNoon('2026-12-31') }), '2027-01-01');
assert.equal(nextCheckinDateForReward({ rewardType: 2, now: taipeiNoon('2027-01-15') }), '2027-02-01');

// Late on Dec 31 Taipei (still Dec 31 in UTC) still jumps to Jan 1.
assert.equal(
  nextCheckinDateForReward({ rewardType: 'coupon', now: new Date('2026-12-31T15:30:00Z') }),
  '2027-01-01'
);
// Just after midnight Taipei is already the 1st, so the jump moves a full month.
assert.equal(taipeiDateString(new Date('2026-12-31T16:30:00Z')), '2027-01-01');
assert.equal(
  nextCheckinDateForReward({ rewardType: 'coupon', now: new Date('2026-12-31T16:30:00Z') }),
  '2027-02-01'
);

// Points / unknown keep the daily cadence (next Taipei day).
assert.equal(nextCheckinDateForReward({ rewardType: 'points', now: taipeiNoon('2026-12-19') }), '2026-12-20');
assert.equal(nextCheckinDateForReward({ rewardType: null, now: taipeiNoon('2026-12-19') }), '2026-12-20');
assert.equal(nextCheckinDateForReward({ rewardType: 'points', now: taipeiNoon('2026-12-31') }), '2027-01-01');

// Due checks compare Taipei calendar dates.
assert.equal(isCheckinDue({ nextCheckinDate: '2027-01-01', now: taipeiNoon('2026-12-20') }), false);
assert.equal(isCheckinDue({ nextCheckinDate: '2027-01-01', now: taipeiNoon('2026-12-31') }), false);
assert.equal(isCheckinDue({ nextCheckinDate: '2027-01-01', now: taipeiNoon('2027-01-01') }), true);
assert.equal(isCheckinDue({ nextCheckinDate: null, now: taipeiNoon('2026-12-20') }), true);

const registry = {
  accounts: [
    {
      account: 4,
      label: 'fengwithting0831-checkin (4)',
      status: 'checked_in',
      rewardType: 'coupon',
      discountRate: 10,
      nextCheckinDate: '2027-01-01'
    },
    {
      account: 6,
      label: 'samafengtu-checkin (6)',
      status: 'checked_in',
      rewardType: 'points',
      nextCheckinDate: '2026-12-21'
    }
  ]
};

// Scheduled run: coupon account skips until the 1st, points account runs as usual.
const skipped = findScheduledSkip(registry, { account: 4, now: taipeiNoon('2026-12-20') });
assert.equal(skipped.skip, true);
assert.equal(skipped.nextCheckinDate, '2027-01-01');
assert.equal(skipped.rewardType, 'coupon');
assert.equal(skipped.discountRate, 10);
assert.equal(findScheduledSkip(registry, { account: 4, now: taipeiNoon('2027-01-01') }).skip, false);
// Points account already checked in on the 20th: its next date is the 21st.
assert.equal(findScheduledSkip(registry, { account: 6, now: taipeiNoon('2026-12-20') }).skip, true);
assert.equal(findScheduledSkip(registry, { account: 6, now: taipeiNoon('2026-12-21') }).skip, false);
assert.equal(findScheduledSkip(null, { account: 4, now: taipeiNoon('2026-12-20') }).skip, false);

// Gate decisions.
assert.equal(
  decideGate({ account: 4, hasSecret: false, scheduled: true, registry, now: taipeiNoon('2026-12-20') }).kind,
  'missing_secret'
);
assert.equal(
  decideGate({ account: 4, hasSecret: true, scheduled: true, registry, now: taipeiNoon('2026-12-20') }).kind,
  'coupon_jump'
);
assert.equal(
  decideGate({ account: 4, hasSecret: true, scheduled: false, registry, now: taipeiNoon('2026-12-20') }).skip,
  false,
  'manual workflow_dispatch bypasses the coupon jump'
);
assert.equal(
  decideGate({ account: 4, hasSecret: true, scheduled: true, registry, now: taipeiNoon('2027-01-01') }).skip,
  false
);

// Gate CLI: writes skip output + a carried-forward result row.
const testDir = await mkdtemp(join(tmpdir(), 'litmedia-gate-'));
try {
  const statePath = join(testDir, 'schedule-state.json');
  const outputPath = join(testDir, 'github-output.txt');
  const summaryPath = join(testDir, 'summary.md');
  await writeFile(statePath, JSON.stringify(registry));

  const runGate = async (today) => {
    await writeFile(outputPath, '');
    await writeFile(summaryPath, '');
    execFileSync(process.execPath, [fileURLToPath(new URL('./checkin-gate.mjs', import.meta.url))], {
      cwd: testDir,
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: 'schedule',
        GITHUB_OUTPUT: outputPath,
        GITHUB_STEP_SUMMARY: summaryPath,
        ACCOUNT: '4',
        LABEL: 'fengwithting0831-checkin',
        LITMEDIA_STORAGE_STATE_BASE64: 'c3RhdGU=',
        LITMEDIA_SCHEDULE_STATE: statePath,
        LITMEDIA_TODAY: today
      }
    });
    return {
      output: await readFile(outputPath, 'utf8'),
      summary: await readFile(summaryPath, 'utf8'),
      row: JSON.parse(await readFile(join(testDir, 'test-results', 'checkin-result-4.json'), 'utf8'))
    };
  };

  const paused = await runGate('2026-12-20');
  assert.match(paused.output, /skip=true/);
  assert.match(paused.summary, /coupon reward — next check-in jumps to 2027-01-01/);
  assert.equal(paused.row.status, 'skipped');
  assert.equal(paused.row.rewardType, 'coupon');
  assert.equal(paused.row.discountRate, 10);
  assert.equal(paused.row.nextCheckinDate, '2027-01-01');

  const due = await runGate('2027-01-01');
  assert.match(due.output, /skip=false/);
} finally {
  await rm(testDir, { recursive: true, force: true });
}

console.log('checkin-schedule.test.mjs: ok');
