import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nextCheckinDateForReward, normalizeRewardType } from './checkin-schedule.mjs';

/**
 * @typedef {object} CheckinRecord
 * @property {number | null} account
 * @property {string | null} label
 * @property {string} status
 * @property {string} message
 * @property {number | null} streakDays
 * @property {number | null} pointsAwarded
 * @property {number | null} creditBalance
 * @property {string | null} lastSignDay
 * @property {'points' | 'coupon' | null} rewardType
 * @property {number | null} discountRate
 * @property {string | null} nextCheckinDate YYYY-MM-DD in Asia/Taipei
 * @property {string} finishedAt
 */

/**
 * Build a stable per-account result row (streak = LitMedia continue_day).
 * @param {object} options
 * @param {string | number | undefined | null} options.accountIndex
 * @param {string | undefined | null} options.accountLabel
 * @param {{ status?: string, message?: string, continueDay?: number, pointsAwarded?: number, creditBalance?: number, lastSignDay?: string, rewardType?: string | null, discountRate?: number | null, nextCheckinDate?: string | null } | null | undefined} options.result
 * @param {string | undefined | null} options.error
 * @param {Date} [options.now]
 * @returns {CheckinRecord}
 */
export function buildCheckinRecord({ accountIndex, accountLabel, result, error, now = new Date() } = {}) {
  const account =
    accountIndex === undefined || accountIndex === null || String(accountIndex).trim() === ''
      ? null
      : Number(accountIndex);

  const streakRaw = result?.continueDay;
  const streakDays =
    streakRaw != null && Number.isFinite(Number(streakRaw)) ? Number(streakRaw) : null;

  const status = result?.status || (error ? 'failed' : 'unknown');
  const rewardType = normalizeRewardType(result?.rewardType);
  const discountRate =
    result?.discountRate != null && Number.isFinite(Number(result.discountRate))
      ? Number(result.discountRate)
      : null;
  const nextCheckinDate = resolveNextCheckinDate({
    status,
    rewardType,
    explicit: result?.nextCheckinDate,
    now
  });

  return {
    account: Number.isFinite(account) ? account : null,
    label: accountLabel ? String(accountLabel) : null,
    status,
    message: String(result?.message || error || '').trim(),
    streakDays,
    pointsAwarded:
      result?.pointsAwarded != null && Number.isFinite(Number(result.pointsAwarded))
        ? Number(result.pointsAwarded)
        : null,
    creditBalance:
      result?.creditBalance != null && Number.isFinite(Number(result.creditBalance))
        ? Number(result.creditBalance)
        : null,
    lastSignDay: result?.lastSignDay ? String(result.lastSignDay) : null,
    rewardType,
    discountRate,
    nextCheckinDate,
    finishedAt: new Date().toISOString()
  };
}

/**
 * Coupon rewards jump to the 1st of next month; points keep the daily cadence.
 * Only confirmed outcomes schedule the next run — failures retry on the next window.
 */
function resolveNextCheckinDate({ status, rewardType, explicit, now }) {
  if (explicit) return String(explicit);
  if (status === 'checked_in' || status === 'already_done') {
    return nextCheckinDateForReward({ rewardType, now });
  }
  return null;
}

/**
 * Human-readable reward for Markdown tables.
 * @param {{ rewardType?: string | null, discountRate?: number | null, pointsAwarded?: number | null }} record
 */
export function formatRewardLabel(record) {
  if (record?.rewardType === 'coupon') {
    return record.discountRate != null ? `折價券 ${record.discountRate}%` : '折價券';
  }
  if (record?.pointsAwarded != null) {
    return `+${record.pointsAwarded}`;
  }
  return '';
}

/**
 * Compact line parsed by LitMediaFlow desktop (`streak=N`, `points=N`).
 * Example: `- #6 samafengtu-checkin: checked_in reward=+10 streak=4 points=2291 next=2026-11-30`
 * `points=` is remaining user points (header balance), not the daily reward.
 * Coupon rewards print `reward=coupon:10%` instead of `reward=+N`.
 * @param {CheckinRecord} record
 */
export function formatCompactResultLine(record) {
  const index = record.account != null ? record.account : '?';
  const label = shortLabel(record.label) || `account-${index}`;
  const parts = [record.status || 'unknown'];

  if (record.rewardType === 'coupon') {
    parts.push(
      record.discountRate != null ? `reward=coupon:${record.discountRate}%` : 'reward=coupon'
    );
  } else if (record.pointsAwarded != null) {
    parts.push(`reward=+${record.pointsAwarded}`);
  }
  if (record.streakDays != null) {
    parts.push(`streak=${record.streakDays}`);
  }
  if (record.creditBalance != null) {
    parts.push(`points=${record.creditBalance}`);
  }
  if (record.nextCheckinDate) {
    parts.push(`next=${record.nextCheckinDate}`);
  }
  if (record.status === 'failed' && record.message) {
    parts.push(`error=${compactMessage(record.message)}`);
  }

  return `- #${index} ${label}: ${parts.join(' ')}`;
}

/**
 * Write JSON + log compact line + optional GitHub Step Summary for one account.
 * @param {CheckinRecord} record
 * @param {{ resultDir?: string }} [options]
 */
export async function recordCheckinResult(record, options = {}) {
  const resultDir = options.resultDir || 'test-results';
  await mkdir(resultDir, { recursive: true });

  const accountSuffix = record.account != null ? String(record.account) : 'single';
  const jsonPath = join(resultDir, `checkin-result-${accountSuffix}.json`);
  const body = `${JSON.stringify(record, null, 2)}\n`;
  await writeFile(jsonPath, body, 'utf8');

  // Unnumbered file only for single-account local runs (avoid matrix artifact name clashes).
  if (record.account == null) {
    await writeFile(join(resultDir, 'checkin-result.json'), body, 'utf8');
  }

  const compact = formatCompactResultLine(record);
  console.log(compact);
  if (record.streakDays != null) {
    console.log(
      `Recorded streak for account ${record.account ?? 'single'}: ${record.streakDays} day(s).`
    );
  }

  await writeAccountStepSummary(record);
  return { record, jsonPath, compact };
}

/**
 * Write aggregate streak registry for multi-account local / summarize runs.
 * @param {CheckinRecord[]} records
 * @param {{ resultDir?: string, scheduledAccountCount?: number }} [options]
 */
export async function writeStreakRegistry(records, options = {}) {
  const resultDir = options.resultDir || 'test-results';
  await mkdir(resultDir, { recursive: true });

  const accounts = [...records]
    .filter((row) => row && typeof row === 'object')
    .sort((a, b) => (a.account ?? 9999) - (b.account ?? 9999));

  const withStreak = accounts.filter((row) => row.streakDays != null && row.streakDays > 0);
  const withPoints = accounts.filter((row) => row.creditBalance != null);
  const payload = {
    generatedAt: new Date().toISOString(),
    accountCount: accounts.length,
    scheduledAccountCount: Number.isSafeInteger(options.scheduledAccountCount)
      ? Math.max(accounts.length, options.scheduledAccountCount)
      : accounts.length,
    streakReportedCount: withStreak.length,
    totalStreakDays: withStreak.reduce((sum, row) => sum + (row.streakDays || 0), 0),
    pointsReportedCount: withPoints.length,
    totalPoints: withPoints.reduce((sum, row) => sum + (row.creditBalance || 0), 0),
    accounts: accounts.map((row) => ({
      account: row.account,
      label: row.label,
      status: row.status,
      streakDays: row.streakDays,
      lastSignDay: row.lastSignDay,
      pointsAwarded: row.pointsAwarded,
      creditBalance: row.creditBalance,
      rewardType: row.rewardType ?? null,
      discountRate: row.discountRate ?? null,
      nextCheckinDate: row.nextCheckinDate ?? null,
      finishedAt: row.finishedAt
    }))
  };

  const jsonPath = join(resultDir, 'streaks.json');
  const mdPath = join(resultDir, 'streaks.md');
  await writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await writeFile(mdPath, buildStreaksMarkdown(payload), 'utf8');

  console.log(
    `Wrote streak registry: ${withStreak.length}/${accounts.length} account(s) reported streak (total ${payload.totalStreakDays} day(s)).`
  );

  return { payload, jsonPath, mdPath };
}

/**
 * @param {CheckinRecord} record
 */
async function writeAccountStepSummary(record) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;

  const index = record.account != null ? record.account : '—';
  const label = escapeMd(shortLabel(record.label) || 'account');
  const streak =
    record.streakDays != null ? String(record.streakDays) : '—';
  const rewardLabel = formatRewardLabel(record);
  const reward = rewardLabel || '—';
  const points =
    record.creditBalance != null ? String(record.creditBalance) : '—';
  const status = statusBadge(record.status);

  const lines = [
    `## Account ${index} — ${label}`,
    '',
    '| 項目 | 值 |',
    '| --- | --- |',
    `| 狀態 | ${status} |`,
    `| 連續簽到天數 | **${streak}** |`,
    `| 本次獎勵 | ${reward} |`,
    `| 剩餘點數 | **${points}** |`,
    record.lastSignDay ? `| 最近簽到日 | ${escapeMd(record.lastSignDay)} |` : null,
    record.nextCheckinDate ? `| 下次簽到 | ${escapeMd(record.nextCheckinDate)} |` : null,
    '',
    record.message ? `_${escapeMd(compactMessage(record.message, 200))}_` : null,
    '',
    '```',
    formatCompactResultLine(record),
    '```',
    ''
  ].filter((line) => line !== null);

  try {
    await appendFile(summaryPath, `${lines.join('\n')}\n`, 'utf8');
  } catch (error) {
    console.warn(
      `Could not write GITHUB_STEP_SUMMARY: ${error instanceof Error ? error.message : error}`
    );
  }
}

/**
 * @param {{ generatedAt: string, accountCount: number, scheduledAccountCount?: number, streakReportedCount: number, totalStreakDays: number, pointsReportedCount: number, totalPoints: number, accounts: Array<object> }} payload
 */
export function buildStreaksMarkdown(payload) {
  const pointsReported = payload.pointsReportedCount ?? 0;
  const pointsTotal = pointsReported > 0 ? payload.totalPoints.toLocaleString('en-US') : '—';
  const lines = [
    '## LitMedia 連續簽到天數',
    '',
    '| 項目 | 值 |',
    '| --- | ---: |',
    `| 回報連續天數帳號 | **${payload.streakReportedCount}** / ${payload.accountCount} |`,
    `| 連續天數合計 | **${payload.totalStreakDays}** |`,
    `| 回報剩餘點數帳號 | **${pointsReported}** / ${payload.scheduledAccountCount ?? payload.accountCount} |`,
    `| 剩餘點數合計 | **${pointsTotal}** |`,
    '',
    `<sub>${payload.generatedAt}</sub>`,
    '',
    '### 各帳號',
    '',
    '| # | 帳號 | 狀態 | 連續天數 | 剩餘點數 | 最近簽到 | 獎勵 | 下次簽到 |',
    '| ---: | --- | --- | ---: | ---: | --- | ---: | --- |'
  ];

  for (const row of payload.accounts) {
    const no = row.account ?? '—';
    const label = escapeMd(shortLabel(row.label) || `account-${no}`);
    const streak = row.streakDays != null ? String(row.streakDays) : '—';
    const last = row.lastSignDay ? escapeMd(row.lastSignDay) : '—';
    const reward = escapeMd(formatRewardLabel(row) || '—');
    const points = row.creditBalance != null ? String(row.creditBalance) : '—';
    const next = row.nextCheckinDate ? escapeMd(row.nextCheckinDate) : '—';
    lines.push(
      `| ${no} | ${label} | ${statusBadge(row.status)} | **${streak}** | **${points}** | ${last} | ${reward} | ${next} |`
    );
  }

  lines.push(
    '',
    '---',
    '',
    '<sub>連續天數來自 LitMedia `continue_day`；剩餘點數來自 `get-user-info`（帳號餘額，不是每日簽到 +N）；獎勵為折價券時下次簽到跳到隔月 1 號（台北時間）。</sub>',
    ''
  );

  return `${lines.join('\n')}\n`;
}

export function shortLabel(label) {
  if (!label) return '';
  return String(label)
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/-checkin$/i, '')
    .trim();
}

export function compactMessage(message, max = 120) {
  const text = String(message || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function statusBadge(status) {
  switch (status) {
    case 'checked_in':
      return '✅ checked_in';
    case 'already_done':
      return '☑️ already_done';
    case 'failed':
    case 'missing':
      return '❌ failed';
    case 'skipped':
      return '⏭️ skipped';
    default:
      return `❓ ${status || 'unknown'}`;
  }
}

function escapeMd(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}
