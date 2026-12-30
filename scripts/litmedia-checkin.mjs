import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyRewardType } from './checkin-schedule.mjs';
import { decodeStorageStateSecret } from './storage-state-secret.mjs';

export const defaultTargetUrl = 'https://www.litmedia.ai/tw/app/litvideo/home/';
export const checkinUrls = [
  defaultTargetUrl,
  'https://www.litmedia.ai/tw/app/litvideo/ai-video/',
  'https://www.litmedia.ai/tw/app/litvideo/ai-image/',
  'https://www.litmedia.ai/tw/app/litvideo/my-library'
];

/** @typedef {'already_done' | 'checked_in' | 'enabled' | 'missing' | 'login_required'} CheckinStatus */

/**
 * @typedef {object} CheckinResult
 * @property {CheckinStatus} status
 * @property {string} message
 * @property {import('playwright').Locator} [button]
 * @property {number} [continueDay]
 * @property {number} [pointsAwarded]
 * @property {'points' | 'coupon' | null} [rewardType] LitMedia reward `type`: 1 = points, 2 = coupon (折價券)
 * @property {number} [discountRate] Coupon discount percentage when rewardType is `coupon`
 * @property {number} [discountType] LitMedia coupon target: 1 = subscription, 2 = recharge
 * @property {string} [lastSignDay]
 * @property {number} [creditBalance]
 */

const TEXTS = {
  rewardHeading: '每日簽到獎勵',
  streak: /已連續簽到\s*(\d+)\s*天/,
  alreadySigned: /已連續簽到|已簽到|今天已簽|今日已簽|already checked/i,
  success: /簽到成功|領取成功|已簽到|獲得\s*\+?\d+|credits?\s*\+?\d+|\+\d+\s*(點|積分|credit)?/i,
  loginHints: /登入|登錄|sign\s*in|log\s*in|註冊/i
};

// The 7-day check-in popup (2026-11 redesign) has no stable heading: the title
// switches between "7 天新人福利" and "會員簽到福利". Detect it by its content.
const CHECKIN_PANEL_MARKERS = /第\s*1\s*天|開啟盲盒|領取規則|已領取|剩餘\s*\d+\s*天/;

// Buttons inside the popup that must never be mistaken for the claim button.
const NON_CLAIM_BUTTON_TEXT = /領取規則|我的獎勵|訂閱|登入|關閉|規則/;

// API button_status values observed from get-web-sign-list.
const BUTTON_STATUS = {
  AVAILABLE: 1,
  CLAIMABLE: 2,
  ALREADY_DONE: 3
};

export async function runLitMediaCheckin(browser, options = {}) {
  const {
    accountIndex,
    accountLabel,
    storageStateBase64,
    storageStatePath = 'auth/litmedia.storageState.json',
    targetUrl = defaultTargetUrl
  } = options;

  const accountSuffix = accountIndex ? `-${accountIndex}` : '';
  const resolvedStorageState = await resolveStorageState({
    accountIndex,
    storageStateBase64,
    storageStatePath
  });

  if (!resolvedStorageState) {
    return {
      status: 'missing',
      message: `Skipped account ${accountIndex}: storage state is not configured.`
    };
  }

  const context = await browser.newContext({
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    storageState: resolvedStorageState
  });
  const page = await context.newPage();
  const apiTracker = attachApiTracker(page);

  try {
    // The sale can appear after the reward panel opens, including during a click's actionability checks.
    const sale = page.getByRole('dialog')
      .filter({ has: page.locator('section.pass-stub') })
      .filter({ has: page.getByRole('button', { name: '立即購買', exact: true }) });
    await page.addLocatorHandler(sale, async (dialog) => {
      await dialog.getByRole('button', { name: '關閉', exact: true }).click();
      console.log('Dismissed the limited-time offer.');
    });

    if (accountIndex) {
      const displayLabel = accountLabel ? `${accountIndex} (${accountLabel})` : accountIndex;
      console.log(`Running LitMedia check-in for account ${displayLabel}`);
    }

    const result = await checkDailyCheckinAcrossPages(page, buildCheckinUrls(targetUrl), apiTracker);

    await mkdir('.auth', { recursive: true });
    await context.storageState({ path: `.auth/latest${accountSuffix}.storageState.json` });
    return await attachUserPoints(result, page, apiTracker);
  } catch (error) {
    await mkdir('test-results', { recursive: true });
    await page
      .screenshot({ path: `test-results/checkin-failure${accountSuffix}.png`, fullPage: true })
      .catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

async function resolveStorageState({ accountIndex, storageStateBase64, storageStatePath }) {
  if (storageStateBase64) {
    const runtimeDir = process.env.RUNNER_TEMP ?? tmpdir();
    const decodedPath = join(runtimeDir, `litmedia-${accountIndex ?? 'single'}.storageState.json`);
    // Accepts both gzip+base64 and the legacy plain-base64 secret format.
    await writeFile(decodedPath, decodeStorageStateSecret(storageStateBase64));
    return decodedPath;
  }

  if (!existsSync(storageStatePath)) {
    const secretName = accountIndex
      ? `LITMEDIA_STORAGE_STATE_BASE64_${accountIndex}`
      : 'LITMEDIA_STORAGE_STATE_BASE64';

    if (process.env.GITHUB_ACTIONS === 'true' && accountIndex) {
      console.log(`Skipping account ${accountIndex}: ${secretName} is not configured.`);
      return null;
    }

    throw new Error(
      `Missing storage state file: ${storageStatePath}\n` +
        `Run \`npm run auth\` locally first, or set ${secretName} in GitHub Secrets.`
    );
  }

  await readFile(storageStatePath, 'utf8');
  return storageStatePath;
}

/**
 * Track sign-list / check-in / user-info API responses so we can verify rewards
 * without reverse-engineering request signatures.
 */
function attachApiTracker(page) {
  /** @type {{ signList: any | null, checkin: any | null, userInfo: any | null, login: any | null, credit: any | null }} */
  const state = {
    signList: null,
    checkin: null,
    userInfo: null,
    login: null,
    credit: null
  };

  const waiters = {
    signList: new Set(),
    checkin: new Set(),
    userInfo: new Set(),
    login: new Set(),
    credit: new Set()
  };

  page.on('response', async (response) => {
    const url = response.url();
    let key = null;
    if (url.includes('/lit-video/get-web-sign-list')) key = 'signList';
    else if (url.includes('/lit-video/web-checkin')) key = 'checkin';
    else if (url.includes('/lit-video/get-user-info')) key = 'userInfo';
    else if (url.includes('/account/check-login')) key = 'login';
    else if (url.includes('/user/credit/detail') || url.includes('/credit/detail')) key = 'credit';
    if (!key) return;

    try {
      const json = await response.json();
      state[key] = { status: response.status(), json, at: Date.now() };
      for (const resolve of waiters[key]) resolve(state[key]);
      waiters[key].clear();
    } catch {
      // ignore non-json responses
    }
  });

  return {
    get(key) {
      return state[key];
    },
    clear(key) {
      if (key) {
        state[key] = null;
        return;
      }
      state.signList = null;
      state.checkin = null;
    },
    async waitFor(key, timeoutMs = 15_000) {
      if (state[key]) return state[key];
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters[key].delete(onData);
          reject(new Error(`Timed out waiting for ${key} API response.`));
        }, timeoutMs);

        const onData = (data) => {
          clearTimeout(timer);
          resolve(data);
        };
        waiters[key].add(onData);
      });
    }
  };
}

function giftIconLocator(page) {
  // Keep selectors simple: the live site uses alt="Gift credit" and gift-credit-*.png.
  return page.locator(
    'img[alt="Gift credit"], img[alt*="Gift"], img[src*="gift-credit"], img[src*="gift"]'
  );
}

function headerCheckinTrigger(page) {
  // New 7-day check-in UI: an icon-only popover trigger in the header, next to
  // the coupons button. It only renders while the check-in is not finished.
  return page.locator('header button[aria-haspopup="dialog"]:not([aria-label])');
}

async function visibleCheckinPanel(page) {
  const dialogs = page.locator('[role="dialog"], dialog');
  const count = await dialogs.count().catch(() => 0);
  for (let i = 0; i < count; i += 1) {
    const dialog = dialogs.nth(i);
    if (!(await dialog.isVisible().catch(() => false))) continue;
    const text = await dialog.innerText().catch(() => '');
    if (CHECKIN_PANEL_MARKERS.test(text)) return dialog;
  }
  return null;
}

async function dismissOverlays(page) {
  // Only dismiss known top banners; avoid generic "close" which can hit the reward dialog.
  const bannerClose = page.getByRole('button', { name: '關閉頂部橫幅' });
  const count = await bannerClose.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 3); i += 1) {
    const item = bannerClose.nth(i);
    if (await item.isVisible().catch(() => false)) {
      await item.click({ timeout: 2_000 }).catch(() => {});
    }
  }
}

async function waitForAppShell(page) {
  // The check-in trigger hydrates a few seconds after first paint; user menu appears earlier.
  const gift = giftIconLocator(page).first();
  const trigger = headerCheckinTrigger(page).first();
  const userMenu = page.getByRole('button', { name: /user menu/i }).first();

  await Promise.race([
    gift.waitFor({ state: 'visible', timeout: 25_000 }),
    trigger.waitFor({ state: 'visible', timeout: 25_000 }),
    userMenu.waitFor({ state: 'visible', timeout: 25_000 }),
    page.waitForTimeout(12_000)
  ]).catch(() => {});

  // Give the check-in trigger a short grace period when the menu already showed up.
  if (
    !(await gift.isVisible().catch(() => false)) &&
    !(await trigger.isVisible().catch(() => false))
  ) {
    await Promise.race([
      gift.waitFor({ state: 'visible', timeout: 5_000 }),
      trigger.waitFor({ state: 'visible', timeout: 5_000 })
    ]).catch(() => {});
  }
}

async function ensureLoggedIn(page, apiTracker) {
  // Give check-login a moment if the request is still in flight.
  if (!apiTracker.get('login')) {
    await apiTracker.waitFor('login', 8_000).catch(() => null);
  }

  const login = apiTracker.get('login');
  if (login?.json?.code === 200) {
    return true;
  }
  if (login && login.json?.code !== 200) {
    return false;
  }

  const userMenu = page.getByRole('button', { name: /user menu|account|個人|帳戶/i }).first();
  if (await userMenu.isVisible({ timeout: 2_000 }).catch(() => false)) {
    return true;
  }

  const gift = giftIconLocator(page).first();
  if (await gift.isVisible({ timeout: 2_000 }).catch(() => false)) {
    return true;
  }

  const loginButton = page.getByRole('button', { name: TEXTS.loginHints }).first();
  if (await loginButton.isVisible({ timeout: 1_500 }).catch(() => false)) {
    return false;
  }

  // No positive login signal and no gift chrome — treat as logged out.
  return false;
}

async function openRewardPanelIfNeeded(page, apiTracker) {
  const heading = page.getByRole('heading', { name: TEXTS.rewardHeading }).first();
  const headingText = page.getByText(TEXTS.rewardHeading, { exact: true }).first();

  const panelVisible = async (timeout = 2_000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (await heading.isVisible({ timeout: 250 }).catch(() => false)) return true;
      if (await headingText.isVisible({ timeout: 200 }).catch(() => false)) return true;
      if (await visibleCheckinPanel(page)) return true;
      if (Date.now() >= deadline) return false;
      await page.waitForTimeout(250);
    }
  };

  if (await panelVisible(1_500)) {
    await apiTracker.waitFor('signList', 5_000).catch(() => null);
    return true;
  }

  apiTracker.clear('signList');

  // New 7-day check-in popup: open it from the header trigger when it did not auto-open.
  const trigger = headerCheckinTrigger(page).first();
  if (await trigger.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await trigger.click({ timeout: 5_000 }).catch(() => {});
    if (await panelVisible(8_000)) {
      await apiTracker.waitFor('signList', 10_000).catch(() => null);
      return true;
    }
  }

  const gift = giftIconLocator(page).first();
  const giftReady = await gift.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false);

  if (giftReady) {
    // Click nearest interactive ancestor when present; otherwise force-click the image.
    const parentButton = gift.locator('xpath=ancestor::button[1]');
    const parentClickable = gift.locator(
      'xpath=ancestor::*[@role="button" or self::button or contains(@class,"cursor-pointer")][1]'
    );

    let clicked = false;
    if ((await parentButton.count()) > 0) {
      clicked = await parentButton
        .click({ timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
    }
    if (!clicked && (await parentClickable.count()) > 0) {
      clicked = await parentClickable
        .click({ timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
    }
    if (!clicked) {
      clicked = await gift
        .click({ force: true, timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
    }

    if (clicked && (await panelVisible(8_000))) {
      await apiTracker.waitFor('signList', 10_000).catch(() => null);
      return true;
    }

    // Second attempt: force click the image again after a short settle.
    await page.waitForTimeout(800);
    await gift.click({ force: true, timeout: 5_000 }).catch(() => {});
    if (await panelVisible(8_000)) {
      await apiTracker.waitFor('signList', 10_000).catch(() => null);
      return true;
    }
  }

  // Fallback text/role triggers if the gift image is unavailable.
  const fallbackTriggers = [
    page.getByRole('button', { name: /每日簽到|簽到獎勵|禮物|gift|reward/i }).first(),
    page.locator('[aria-label*="簽到"], [aria-label*="獎勵"], [aria-label*="gift" i]').first()
  ];

  for (const trigger of fallbackTriggers) {
    if (!(await trigger.isVisible({ timeout: 1_500 }).catch(() => false))) {
      continue;
    }
    await trigger.click({ timeout: 5_000 }).catch(() => {});
    if (await panelVisible(6_000)) {
      await apiTracker.waitFor('signList', 8_000).catch(() => null);
      return true;
    }
  }

  console.log('Reward panel was not visible; continuing to look for the check-in button.');
  return false;
}

/**
 * @returns {Promise<CheckinResult>}
 */
async function getDailyCheckinState(page, apiTracker) {
  // Panel open usually triggers get-web-sign-list; wait a bit if it is still in flight.
  if (!apiTracker.get('signList')) {
    const headingVisible = await page
      .getByText(TEXTS.rewardHeading, { exact: true })
      .first()
      .isVisible()
      .catch(() => false);
    if (headingVisible) {
      await apiTracker.waitFor('signList', 8_000).catch(() => null);
    }
  }

  const signData = interpretSignList(apiTracker.get('signList')?.json);

  if (signData?.alreadyDone) {
    return {
      status: 'already_done',
      message: formatAlreadyDoneMessage(signData),
      continueDay: signData.continueDay,
      lastSignDay: signData.lastSignDay,
      pointsAwarded: signData.todayPoints,
      ...rewardFieldsFromSignData(signData)
    };
  }

  if (signData?.loginRequired) {
    return { status: 'login_required', message: 'LitMedia reports this session is not logged in.' };
  }

  if (signData?.blocked) {
    return {
      status: 'missing',
      message: `Check-in is not available for this account right now (status: ${signData.status}).`
    };
  }

  const signedHints = [
    page.getByText(TEXTS.alreadySigned).first(),
    page.getByText(/今天已簽|今日已簽到|已領取/i).first()
  ];

  const buttons = await findCheckinButtons(page);
  if (buttons.length === 0) {
    for (const hint of signedHints) {
      if (await hint.isVisible({ timeout: 1_000 }).catch(() => false)) {
        return {
          status: 'already_done',
          message: 'Already checked in or check-in state is visible.',
          continueDay: signData?.continueDay,
          lastSignDay: signData?.lastSignDay,
          pointsAwarded: signData?.todayPoints,
          ...rewardFieldsFromSignData(signData)
        };
      }
    }

    if (signData?.available) {
      return {
        status: 'missing',
        message: 'Sign-list says check-in is available, but no check-in button was found in the UI.'
      };
    }

    return { status: 'missing', message: 'Check-in button was not found.' };
  }

  // Prefer an enabled button; otherwise report the first disabled one as already done.
  for (const button of buttons) {
    const enabled = await button.isEnabled({ timeout: 2_000 }).catch(() => false);
    if (enabled) {
      return {
        status: 'enabled',
        message: 'Check-in button is enabled.',
        button,
        continueDay: signData?.continueDay,
        lastSignDay: signData?.lastSignDay,
        pointsAwarded: signData?.todayPoints,
        ...rewardFieldsFromSignData(signData)
      };
    }
  }

  return {
    status: 'already_done',
    message: formatAlreadyDoneMessage(signData) || 'Check-in button is disabled; likely already checked in.',
    continueDay: signData?.continueDay,
    lastSignDay: signData?.lastSignDay,
    pointsAwarded: signData?.todayPoints,
    ...rewardFieldsFromSignData(signData)
  };
}

/**
 * Today's reward fields from a parsed sign-list, if the payload carried them.
 * @param {ReturnType<typeof interpretSignList>} signData
 */
function rewardFieldsFromSignData(signData) {
  if (!signData) return {};
  return {
    ...(signData.todayRewardType ? { rewardType: signData.todayRewardType } : {}),
    ...(signData.todayDiscountRate != null ? { discountRate: signData.todayDiscountRate } : {}),
    ...(signData.todayDiscountType != null ? { discountType: signData.todayDiscountType } : {})
  };
}

async function findCheckinButtons(page) {
  const candidates = [
    // 7-day check-in popup: day 1 claims points directly, later days open a blind box.
    page.getByRole('button', { name: /^開啟盲盒$/ }),
    page.getByRole('button', { name: /^領取積分/ }),
    page.getByRole('button', { name: /^(立即)?簽到$/ }),
    page.getByRole('button', { name: /^(立即)?簽到|領取獎勵|Check\s*in|Claim$/i }),
    page.locator('button', { hasText: /^簽到$/ }),
    page.locator('button:has-text("簽到")')
  ];

  /** @type {import('playwright').Locator[]} */
  const found = [];
  const seen = new Set();

  for (const locator of candidates) {
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const button = locator.nth(i);
      if (!(await button.isVisible().catch(() => false))) continue;
      const text = (await button.innerText().catch(() => '')).trim();
      if (NON_CLAIM_BUTTON_TEXT.test(text)) continue;
      const box = await button.boundingBox().catch(() => null);
      const key = box ? `${Math.round(box.x)}:${Math.round(box.y)}:${Math.round(box.width)}` : text || String(i);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(button);
    }
  }

  return found;
}

export function interpretSignList(payload) {
  if (!payload || payload.code !== 200 || !payload.data) {
    return null;
  }

  const data = payload.data;

  // 2026-11 redesign: `{ status, day, week, streak_days, remaining_days, days[],
  // claimed_points, claimed_coupons, coupon_pending }` replaces the old
  // `button_status` / `current_rewards_data` shape.
  if (isWebSignListState(data)) {
    return interpretWebSignListState(data);
  }

  const continueDay = Number(data.continue_day ?? data.user_sign_data?.continue_day ?? 0) || 0;
  const lastSignDay = data.user_sign_data?.last_sign_day ?? null;
  const buttonStatus = Number(data.button_status);
  const today = taipeiDateString();
  const signedToday = Boolean(lastSignDay && lastSignDay === today);
  const rewards = Array.isArray(data.current_rewards_data)
    ? data.current_rewards_data.map(parseRewardItem).filter(Boolean)
    : [];

  // button_status=3 is the observed "already signed today" value.
  // last_sign_day matching Asia/Taipei today is the strongest confirmation.
  const alreadyDone = signedToday || buttonStatus === BUTTON_STATUS.ALREADY_DONE;

  // Today's reward: the claimed entry when already signed, otherwise the active
  // entry (`singed_status=1`) that the next check-in will claim.
  const todayReward = pickTodayReward(rewards, { alreadyDone, continueDay });
  const todayPoints = todayReward?.points ?? null;
  const todayRewardType = todayReward?.rewardType ?? null;
  const todayDiscountRate = todayReward?.discountRate ?? null;
  const todayDiscountType = todayReward?.discountType ?? null;

  const available =
    !alreadyDone &&
    (buttonStatus === BUTTON_STATUS.AVAILABLE ||
      buttonStatus === BUTTON_STATUS.CLAIMABLE ||
      // Unknown status: let the UI button state decide.
      !Number.isFinite(buttonStatus));

  return {
    continueDay,
    lastSignDay,
    buttonStatus,
    todayPoints,
    todayRewardType,
    todayDiscountRate,
    todayDiscountType,
    signedToday,
    alreadyDone,
    available,
    raw: data
  };
}

/**
 * LitMedia reward entries: `{ day, type, points_num, discount_rate, discount_type, singed_status }`.
 * `type=1` is points; `type=2` is a coupon (折價券), including the day-7 gift box.
 * @param {any} item
 */
function parseRewardItem(item) {
  if (!item || typeof item !== 'object') return null;
  const day = Number(item.day);
  const signedStatus = Number(item.singed_status);
  return {
    day: Number.isFinite(day) ? day : null,
    type: Number.isFinite(Number(item.type)) ? Number(item.type) : null,
    rewardType: classifyRewardType(item.type),
    points: toNonNegativeNumber(item.points_num),
    discountRate: toNonNegativeNumber(item.discount_rate),
    discountType: toNonNegativeNumber(item.discount_type),
    signedStatus: Number.isFinite(signedStatus) ? signedStatus : null
  };
}

/**
 * @param {Array<ReturnType<typeof parseRewardItem>>} rewards
 * @param {{ alreadyDone: boolean, continueDay: number }} state
 */
function pickTodayReward(rewards, { alreadyDone, continueDay }) {
  if (!rewards.length) return null;

  if (alreadyDone) {
    return (
      rewards.find((item) => item.day === continueDay && (item.signedStatus === 2 || item.signedStatus === 3)) ||
      rewards.find((item) => item.signedStatus === 2) ||
      rewards.find((item) => item.signedStatus === 3) ||
      rewards.find((item) => item.day === continueDay) ||
      null
    );
  }

  return (
    rewards.find((item) => item.signedStatus === 1) ||
    rewards.find((item) => item.day === continueDay + 1) ||
    rewards.find((item) => item.day === continueDay) ||
    null
  );
}

function isWebSignListState(data) {
  return (
    Array.isArray(data.days) ||
    (typeof data.status === 'string' &&
      data.button_status === undefined &&
      data.current_rewards_data === undefined)
  );
}

function parseWebSignDay(item) {
  if (!item || typeof item !== 'object') return null;
  const day = Number(item.day);
  if (!Number.isFinite(day)) return null;

  const reward = item.reward && typeof item.reward === 'object' ? item.reward : {};
  const points = toNonNegativeNumber(reward.points_num);
  const bonus = toNonNegativeNumber(reward.bonus_points) ?? 0;

  return {
    day,
    status: String(item.status ?? '').toLowerCase(),
    reward: {
      type: Number(reward.type),
      pointsNum: points != null ? points + bonus : null,
      discountRate: toNonNegativeNumber(reward.discount_rate),
      discountType: toNonNegativeNumber(reward.discount_type)
    }
  };
}

function interpretWebSignListState(data) {
  const status = String(data.status ?? '').toLowerCase();
  const days = Array.isArray(data.days) ? data.days.map(parseWebSignDay).filter(Boolean) : [];
  const currentDay = Number(data.day) || 0;
  const todayEntry = days.find((item) => item.day === currentDay) ?? null;
  const todayStatus = todayEntry?.status ?? '';

  // status: claimable | claimed | ended | login | ip_limited
  const ended = status === 'ended';
  const claimedToday = ended || status === 'claimed' || todayStatus === 'claimed';
  const loginRequired = status === 'login';
  const blocked = status === 'ip_limited';
  const available =
    !claimedToday &&
    !loginRequired &&
    !blocked &&
    (status === 'claimable' || todayStatus === 'claimable');

  const reward = todayEntry?.reward ?? null;
  const todayPoints = reward?.pointsNum ?? null;
  const todayRewardType = reward ? classifyRewardType(reward.type) : null;
  const continueDay =
    Number(data.streak_days ?? 0) || days.filter((item) => item.status === 'claimed').length;
  const lastSignDay = claimedToday ? taipeiDateString() : null;

  return {
    continueDay,
    lastSignDay,
    buttonStatus: claimedToday
      ? BUTTON_STATUS.ALREADY_DONE
      : available
        ? BUTTON_STATUS.AVAILABLE
        : undefined,
    todayPoints,
    todayRewardType,
    todayDiscountRate: reward?.discountRate ?? null,
    todayDiscountType: reward?.discountType ?? null,
    signedToday: claimedToday,
    alreadyDone: claimedToday,
    available,
    loginRequired,
    blocked,
    status,
    cycleDay: currentDay,
    remainingDays: Number(data.remaining_days) || 0,
    couponPending: Boolean(data.coupon_pending),
    raw: data
  };
}

function formatAlreadyDoneMessage(signData) {
  if (!signData) {
    return 'Already checked in or check-in state is visible.';
  }

  const parts = ['Already checked in today.'];
  if (signData.continueDay) {
    parts.push(`Streak: ${signData.continueDay} day(s).`);
  }
  if (signData.todayRewardType === 'coupon') {
    parts.push(
      signData.todayDiscountRate != null
        ? `Today's reward: ${signData.todayDiscountRate}% off coupon (折價券).`
        : "Today's reward: coupon (折價券)."
    );
  } else if (signData.todayPoints != null) {
    parts.push(`Today's reward tier: +${signData.todayPoints}.`);
  }
  if (signData.lastSignDay) {
    parts.push(`Last sign day: ${signData.lastSignDay}.`);
  }
  return parts.join(' ');
}

/**
 * @returns {Promise<CheckinResult>}
 */
async function clickDailyCheckin(page, apiTracker, state) {
  if (state.status === 'missing') {
    throw new Error('Could not find a check-in button. The page layout may have changed or login expired.');
  }

  if (state.status !== 'enabled') {
    return state;
  }

  const creditBefore = await readCreditBalance(page, apiTracker);

  const preClickDelayMs = randomInt(2_000, 5_000);
  console.log(
    `Check-in button is enabled; waiting ${Math.round(preClickDelayMs / 1_000)} seconds before clicking.`
  );
  await page.waitForTimeout(preClickDelayMs);

  apiTracker.clear('checkin');
  apiTracker.clear('signList');

  await state.button.scrollIntoViewIfNeeded().catch(() => {});
  await state.button.click({ timeout: 10_000 });

  const verified = await verifyCheckinSuccess(page, apiTracker, {
    creditBefore,
    expectedPoints: state.pointsAwarded,
    expectedRewardType: state.rewardType,
    expectedDiscountRate: state.discountRate,
    expectedDiscountType: state.discountType
  });

  if (verified) {
    return verified;
  }

  // One retry: reopen panel and click again if still enabled.
  console.log('First check-in attempt was not confirmed; retrying once.');
  await openRewardPanelIfNeeded(page, apiTracker);
  const retryState = await getDailyCheckinState(page, apiTracker);
  if (retryState.status === 'already_done') {
    return {
      ...retryState,
      status: 'checked_in',
      message: `Daily check-in completed (confirmed on retry). ${retryState.message}`
    };
  }

  if (retryState.status === 'enabled' && retryState.button) {
    apiTracker.clear('checkin');
    await page.waitForTimeout(randomInt(1_000, 2_000));
    await retryState.button.click({ timeout: 10_000 }).catch(() => {});
    const second = await verifyCheckinSuccess(page, apiTracker, {
      creditBefore,
      expectedPoints: retryState.pointsAwarded,
      expectedRewardType: retryState.rewardType,
      expectedDiscountRate: retryState.discountRate,
      expectedDiscountType: retryState.discountType
    });
    if (second) return second;
  }

  throw new Error(
    'Clicked the check-in button but could not confirm that reward points were granted. ' +
      'Check the screenshot artifact and refresh the account storage state if login expired.'
  );
}

/**
 * @returns {Promise<CheckinResult | null>}
 */
async function verifyCheckinSuccess(
  page,
  apiTracker,
  {
    creditBefore,
    expectedPoints,
    expectedRewardType,
    expectedDiscountRate,
    expectedDiscountType
  }
) {
  const expectedReward = {
    ...(expectedRewardType ? { rewardType: expectedRewardType } : {}),
    ...(expectedDiscountRate != null ? { discountRate: expectedDiscountRate } : {}),
    ...(expectedDiscountType != null ? { discountType: expectedDiscountType } : {})
  };

  // Prefer the dedicated check-in API response when available.
  const checkinResponse = await apiTracker.waitFor('checkin', 12_000).catch(() => null);
  if (checkinResponse?.json) {
    const payload = checkinResponse.json;
    if (payload.code === 200) {
      // New web-checkin shape: { state, reward, new_claim }. Legacy shape: flat reward fields.
      const payloadData = payload.data && typeof payload.data === 'object' ? payload.data : {};
      const reward =
        payloadData.reward && typeof payloadData.reward === 'object' ? payloadData.reward : payloadData;
      const nextState =
        payloadData.state && typeof payloadData.state === 'object'
          ? interpretSignList({ code: 200, data: payloadData.state })
          : null;
      // `type`: 1 = points, 2 = coupon (折價券); coupons carry discount_rate / discount_type.
      const rewardType =
        classifyRewardType(reward?.type) ??
        nextState?.todayRewardType ??
        expectedRewardType ??
        undefined;
      const discountRate =
        toNonNegativeNumber(reward?.discount_rate) ??
        nextState?.todayDiscountRate ??
        expectedDiscountRate ??
        undefined;
      const discountType =
        toNonNegativeNumber(reward?.discount_type) ??
        nextState?.todayDiscountType ??
        expectedDiscountType ??
        undefined;
      const points =
        Number(reward?.points_num ?? reward?.points ?? reward?.reward_points) ||
        expectedPoints ||
        nextState?.todayPoints ||
        null;
      const creditAfter = await readCreditBalance(page, apiTracker);
      return {
        status: 'checked_in',
        message: formatCheckedInMessage({
          points,
          rewardType,
          discountRate,
          creditBefore,
          creditAfter,
          source: 'web-checkin API'
        }),
        pointsAwarded: points ?? undefined,
        ...(rewardType ? { rewardType } : {}),
        ...(discountRate != null ? { discountRate } : {}),
        ...(discountType != null ? { discountType } : {}),
        creditBalance: creditAfter ?? undefined,
        continueDay: Number(payloadData.continue_day ?? nextState?.continueDay) || undefined,
        lastSignDay: payloadData.last_sign_day || nextState?.lastSignDay || taipeiDateString()
      };
    }

    // Some responses use non-200 for "already signed" — still a success for our purpose.
    if (/already|signed|簽到|重複/i.test(String(payload.msg ?? ''))) {
      return {
        status: 'already_done',
        message: `Check-in API reports already completed: ${payload.msg}`,
        pointsAwarded: expectedPoints ?? undefined,
        ...expectedReward
      };
    }
  }

  // Fall back to refreshed sign-list / UI state.
  await page.waitForTimeout(1_500);
  await openRewardPanelIfNeeded(page, apiTracker);
  const signList = await apiTracker.waitFor('signList', 8_000).catch(() => apiTracker.get('signList'));
  const signData = interpretSignList(signList?.json);
  if (signData?.alreadyDone || signData?.signedToday) {
    const creditAfter = await readCreditBalance(page, apiTracker);
    const rewardType = signData.todayRewardType ?? expectedRewardType ?? undefined;
    const discountRate = signData.todayDiscountRate ?? expectedDiscountRate ?? undefined;
    const discountType = signData.todayDiscountType ?? expectedDiscountType ?? undefined;
    return {
      status: 'checked_in',
      message: formatCheckedInMessage({
        points: expectedPoints ?? signData.todayPoints,
        rewardType,
        discountRate,
        creditBefore,
        creditAfter,
        source: 'sign-list verification'
      }),
      pointsAwarded: expectedPoints ?? signData.todayPoints ?? undefined,
      ...(rewardType ? { rewardType } : {}),
      ...(discountRate != null ? { discountRate } : {}),
      ...(discountType != null ? { discountType } : {}),
      creditBalance: creditAfter ?? undefined,
      continueDay: signData.continueDay,
      lastSignDay: signData.lastSignDay
    };
  }

  // UI success toasts / disabled button.
  const successHints = [
    page.getByText(TEXTS.success).first(),
    page.getByText(/success|checked in/i).first()
  ];
  for (const hint of successHints) {
    if (await hint.isVisible({ timeout: 1_500 }).catch(() => false)) {
      const postState = await getDailyCheckinState(page, apiTracker);
      if (postState.status === 'already_done' || postState.status === 'enabled') {
        // If still enabled, toast alone is not enough.
        if (postState.status === 'enabled') continue;
      }
      const creditAfter = await readCreditBalance(page, apiTracker);
      const toastReward = {
        rewardType: postState.rewardType ?? expectedRewardType ?? undefined,
        discountRate: postState.discountRate ?? expectedDiscountRate ?? undefined,
        discountType: postState.discountType ?? expectedDiscountType ?? undefined
      };
      return {
        status: 'checked_in',
        message: formatCheckedInMessage({
          points: expectedPoints,
          rewardType: toastReward.rewardType,
          discountRate: toastReward.discountRate,
          creditBefore,
          creditAfter,
          source: 'success toast'
        }),
        pointsAwarded: expectedPoints ?? undefined,
        ...(toastReward.rewardType ? { rewardType: toastReward.rewardType } : {}),
        ...(toastReward.discountRate != null ? { discountRate: toastReward.discountRate } : {}),
        ...(toastReward.discountType != null ? { discountType: toastReward.discountType } : {}),
        creditBalance: creditAfter ?? undefined
      };
    }
  }

  const postState = await getDailyCheckinState(page, apiTracker);
  if (postState.status === 'already_done') {
    const creditAfter = await readCreditBalance(page, apiTracker);
    const rewardType = postState.rewardType ?? expectedRewardType ?? undefined;
    const discountRate = postState.discountRate ?? expectedDiscountRate ?? undefined;
    const discountType = postState.discountType ?? expectedDiscountType ?? undefined;
    return {
      status: 'checked_in',
      message: formatCheckedInMessage({
        points: expectedPoints ?? postState.pointsAwarded,
        rewardType,
        discountRate,
        creditBefore,
        creditAfter,
        source: 'button disabled after click'
      }),
      pointsAwarded: expectedPoints ?? postState.pointsAwarded,
      ...(rewardType ? { rewardType } : {}),
      ...(discountRate != null ? { discountRate } : {}),
      ...(discountType != null ? { discountType } : {}),
      creditBalance: creditAfter ?? undefined,
      continueDay: postState.continueDay,
      lastSignDay: postState.lastSignDay
    };
  }

  // Credit balance increased — treat as success even if toast was missed.
  const creditAfter = await readCreditBalance(page, apiTracker);
  if (
    creditBefore != null &&
    creditAfter != null &&
    creditAfter > creditBefore
  ) {
    return {
      status: 'checked_in',
      message: formatCheckedInMessage({
        points: creditAfter - creditBefore,
        creditBefore,
        creditAfter,
        source: 'credit balance increase'
      }),
      pointsAwarded: creditAfter - creditBefore,
      creditBalance: creditAfter
    };
  }

  return null;
}

function formatCheckedInMessage({ points, rewardType, discountRate, creditBefore, creditAfter, source }) {
  const parts = ['Daily check-in completed successfully.'];
  if (rewardType === 'coupon') {
    parts.push(
      discountRate != null
        ? `Reward: ${discountRate}% off coupon (折價券).`
        : 'Reward: coupon (折價券).'
    );
  } else if (points != null) {
    parts.push(`Reward: +${points} points.`);
  }
  if (creditBefore != null && creditAfter != null) {
    parts.push(`Credits: ${creditBefore} → ${creditAfter}.`);
  } else if (creditAfter != null) {
    parts.push(`Credits now: ${creditAfter}.`);
  }
  if (source) {
    parts.push(`Verified via ${source}.`);
  }
  return parts.join(' ');
}

async function attachUserPoints(result, page, apiTracker) {
  if (!result || result.status === 'missing' || result.status === 'login_required') {
    return result;
  }
  if (result.creditBalance != null) {
    console.log(`User points: ${result.creditBalance}`);
    return result;
  }

  const creditBalance = await readCreditBalance(page, apiTracker);
  if (creditBalance == null) return result;
  console.log(`User points: ${creditBalance}`);
  return { ...result, creditBalance };
}

/**
 * Remaining user points shown in the LitMedia header (e.g. 2291), not the
 * daily check-in reward tier (`points_num` / `pointsAwarded`).
 * @param {unknown} data
 * @returns {number | null}
 */
export function interpretUserPoints(data) {
  if (data == null) return null;
  if (typeof data === 'number') {
    return Number.isFinite(data) && data >= 0 ? data : null;
  }
  if (typeof data !== 'object' || Array.isArray(data)) return null;

  const directKeys = [
    'credit',
    'credits',
    'remain_credit',
    'remaining_credit',
    'remain_credits',
    'user_credit',
    'credit_balance',
    'credit_num',
    'balance'
  ];
  for (const key of directKeys) {
    const n = toNonNegativeNumber(data[key]);
    if (n != null) return n;
  }

  const free = toNonNegativeNumber(data.free_times);
  const vip = toNonNegativeNumber(data.vip_times);
  if (free != null || vip != null) {
    return (free ?? 0) + (vip ?? 0);
  }

  for (const key of ['points', 'point']) {
    const n = toNonNegativeNumber(data[key]);
    if (n != null) return n;
  }

  for (const nestedKey of ['credit_detail', 'credit', 'wallet']) {
    const nested = data[nestedKey];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const n = interpretUserPoints(nested);
      if (n != null) return n;
    }
  }

  return null;
}

function toNonNegativeNumber(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') return null;
  const n = Number(String(value).replace(/[,，]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

async function readCreditBalance(page, apiTracker) {
  if (!apiTracker.get('userInfo')) {
    await apiTracker.waitFor('userInfo', 8_000).catch(() => null);
  }

  const userInfo = apiTracker.get('userInfo')?.json;
  const fromUserInfo = interpretUserPoints(userInfo?.data) ?? interpretUserPoints(userInfo);
  if (fromUserInfo != null) return fromUserInfo;

  const credit = apiTracker.get('credit')?.json;
  const fromCredit = interpretUserPoints(credit?.data) ?? interpretUserPoints(credit);
  if (fromCredit != null) return fromCredit;

  return readCreditBalanceFromPage(page);
}

async function readCreditBalanceFromPage(page) {
  try {
    const n = await page.evaluate(() => {
      // New header shows points next to a star icon (#icon-lit-star); legacy header used the gift image.
      const star = document.querySelector('svg use[href="#icon-lit-star"], use[href="#icon-lit-star"]');
      if (star) {
        const button = star.closest('button');
        const text = (button?.innerText || '').replace(/[,，\s]/g, '');
        const match = text.match(/^(\d{2,7})$/);
        if (match) return Number(match[1]);
      }

      const gift = document.querySelector(
        'img[alt="Gift credit"], img[alt*="Gift"], img[src*="gift-credit"], img[src*="gift"]'
      );
      if (!gift) return null;

      const roots = [];
      let el = gift;
      for (let i = 0; i < 5 && el; i += 1) {
        roots.push(el);
        el = el.parentElement;
      }

      const nums = [];
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const t = String(node.textContent || '')
            .replace(/[,，\s]/g, '')
            .trim();
          const match = t.match(/^(\d{2,7})點?$/);
          if (match) nums.push(Number(match[1]));
        }
      }
      if (!nums.length) return null;
      const candidates = nums.filter((value) => value >= 10);
      return candidates.length ? Math.max(...candidates) : Math.max(...nums);
    });
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

async function checkDailyCheckinAcrossPages(page, urls, apiTracker) {
  let lastState = null;
  let alreadyDoneState = null;
  let loginFailed = false;

  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i];
    console.log(`Opening ${url}`);
    apiTracker.clear();

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    // SPAs often never reach networkidle; wait for header chrome / gift icon hydration.
    await waitForAppShell(page);
    await dismissOverlays(page);

    const loggedIn = await ensureLoggedIn(page, apiTracker);
    if (!loggedIn) {
      loginFailed = true;
      console.log(`Login state not detected on ${url}.`);
      if (i < urls.length - 1) {
        await delayBeforeNextPage();
        continue;
      }
      break;
    }

    if (!apiTracker.get('userInfo')) {
      await apiTracker.waitFor('userInfo', 8_000).catch(() => null);
    }

    // Both the legacy panel and the 7-day popup load get-web-sign-list on page
    // load, so read the API state before opening anything. This avoids waiting
    // for a trigger that no longer renders once the check-in is done.
    if (!apiTracker.get('signList')) {
      await apiTracker.waitFor('signList', 8_000).catch(() => null);
    }

    const preState = interpretSignList(apiTracker.get('signList')?.json);
    if (preState && !preState.alreadyDone && !preState.loginRequired && !preState.blocked) {
      const panelOpened = await openRewardPanelIfNeeded(page, apiTracker);
      if (!panelOpened) {
        console.log(`Reward panel did not open on ${url}.`);
      }
    }

    const state = await getDailyCheckinState(page, apiTracker);

    if (state.status === 'login_required') {
      loginFailed = true;
      console.log(`Login state not detected on ${url}.`);
      if (i < urls.length - 1) {
        await delayBeforeNextPage();
        continue;
      }
      break;
    }

    lastState = state;
    console.log(`Check-in button state on ${url}: ${state.message}`);

    if (state.status === 'already_done') {
      alreadyDoneState = state;
      // Confirmed via API/UI — no need to keep scanning other pages.
      console.log(state.message);
      return state;
    }

    if (state.status === 'enabled') {
      const result = await clickDailyCheckin(page, apiTracker, state);
      console.log(result.message);
      return result;
    }

    if (i < urls.length - 1) {
      await delayBeforeNextPage();
    }
  }

  if (alreadyDoneState) {
    console.log(alreadyDoneState.message);
    return alreadyDoneState;
  }

  if (loginFailed) {
    throw new Error(
      'Login session appears expired. Re-run `npm run auth` and update the GitHub secret storage state.'
    );
  }

  throw new Error(lastState?.message ?? 'Could not find a check-in button on any configured page.');
}

async function delayBeforeNextPage() {
  const redirectDelayMs = randomInt(3_000, 7_000);
  console.log(`Waiting ${Math.round(redirectDelayMs / 1_000)} seconds before opening the next page.`);
  await new Promise((resolve) => setTimeout(resolve, redirectDelayMs));
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function buildCheckinUrls(targetUrl) {
  const normalizedTargetUrl = targetUrl?.trim();
  if (!normalizedTargetUrl || normalizedTargetUrl === defaultTargetUrl) {
    return checkinUrls;
  }

  return [normalizedTargetUrl, ...checkinUrls.filter((url) => url !== normalizedTargetUrl)];
}

function taipeiDateString(date = new Date()) {
  // en-CA yields YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}
