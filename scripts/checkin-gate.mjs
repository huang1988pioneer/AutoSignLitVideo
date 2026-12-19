import { existsSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCheckinRecord, formatCompactResultLine } from './checkin-result.mjs';
import { findScheduledSkip, taipeiDateString } from './checkin-schedule.mjs';

/**
 * Decide whether an account job should skip its check-in.
 *
 * - Missing secret: always skip (unchanged behaviour).
 * - Scheduled run + coupon reward previously collected: skip until the stored
 *   `nextCheckinDate` (the 1st of next month, Asia/Taipei).
 * - Manual workflow_dispatch: never gated, so a run can always be forced.
 *
 * @param {{ account: number | string, hasSecret: boolean, scheduled: boolean, registry?: { accounts?: Array<Record<string, any>> } | null, now?: Date }} options
 */
export function decideGate({ account, hasSecret, scheduled, registry, now = new Date() }) {
  if (!hasSecret) {
    return {
      skip: true,
      kind: 'missing_secret',
      message: `Secret LITMEDIA_STORAGE_STATE_BASE64_${account} is not configured.`,
      nextCheckinDate: null,
      rewardType: null,
      discountRate: null
    };
  }

  if (!scheduled) {
    return { skip: false, kind: 'manual', message: '' };
  }

  const decision = findScheduledSkip(registry, { account, now });
  if (!decision.skip) {
    return { skip: false, kind: 'due', message: '' };
  }

  return {
    skip: true,
    kind: 'coupon_jump',
    message: `Coupon reward (折價券): next check-in jumps to ${decision.nextCheckinDate} (Taipei today ${taipeiDateString(now)}).`,
    nextCheckinDate: decision.nextCheckinDate,
    rewardType: decision.rewardType,
    discountRate: decision.discountRate
  };
}

function loadRegistry(path) {
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.warn(
      `Could not read schedule state ${path}: ${error instanceof Error ? error.message : error}`
    );
    return null;
  }
}

async function writeOutput(line) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  await appendFile(outputPath, `${line}\n`, 'utf8');
}

async function appendStepSummary(account, label, decision) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;

  const reason =
    decision.kind === 'coupon_jump'
      ? `coupon reward — next check-in jumps to ${decision.nextCheckinDate}`
      : 'secret not configured';
  const lines = [
    `## Account ${account} — ${label}`,
    '',
    `⏭️ Skipped (${reason}).`,
    '',
    decision.message ? `_${decision.message}_` : null,
    decision.nextCheckinDate ? `下次簽到：**${decision.nextCheckinDate}**（台北時間）` : null,
    '',
    '連續簽到天數：—',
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

async function main() {
  const account = Number(process.env.ACCOUNT);
  const label = process.env.LABEL || '';
  const today = process.env.LITMEDIA_TODAY?.trim();
  const now = today ? new Date(`${today}T12:00:00+08:00`) : new Date();
  const registry = loadRegistry(process.env.LITMEDIA_SCHEDULE_STATE || 'schedule-state.json');

  const decision = decideGate({
    account,
    hasSecret: Boolean(process.env.LITMEDIA_STORAGE_STATE_BASE64),
    scheduled: process.env.GITHUB_EVENT_NAME === 'schedule',
    registry,
    now
  });

  await writeOutput(`skip=${decision.skip ? 'true' : 'false'}`);

  if (!decision.skip) {
    console.log(`Account ${account} (${label}): check-in is due (${decision.kind}).`);
    return;
  }

  // Skipped accounts still emit a result row so the summary keeps their
  // carried-forward next check-in date.
  const record = buildCheckinRecord({
    accountIndex: account,
    accountLabel: label,
    result: {
      status: 'skipped',
      message: decision.message,
      rewardType: decision.rewardType ?? undefined,
      discountRate: decision.discountRate ?? undefined,
      nextCheckinDate: decision.nextCheckinDate ?? undefined
    }
  });
  await mkdir('test-results', { recursive: true });
  await writeFile(
    join('test-results', `checkin-result-${account}.json`),
    `${JSON.stringify(record, null, 2)}\n`,
    'utf8'
  );
  console.log(formatCompactResultLine(record));
  await appendStepSummary(account, label, decision);
}

const isMain =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
