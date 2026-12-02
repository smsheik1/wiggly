// Telegram notices that must not vanish.
//
// Before this, ~a dozen sends ended in `.catch(() => {})`: if Telegram hiccuped (it returned 502s on
// 2026-11-29), you were never told a post half-failed, nobody picked by 8pm, or the studio crashed.
// Now a failed notice is shouted in the log and saved; the next run sends everything it missed first.
// A notice never stops the run: the video work matters more than the message about it.
import fs from "node:fs/promises";
import path from "node:path";

import { getDefaultStudioHome } from "./content-ledger.mjs";
import { escapeTelegramHtml } from "./telegram-approval.mjs";
import { redactSecrets } from "./secrets.mjs";

const MAX_SAVED = 50;

export function getMissedNoticesPath(env = process.env) {
  return path.join(getDefaultStudioHome(env), "missed-notices.json");
}

/** Prints a loud, impossible-to-miss failure banner. Never throws. */
export function shoutFailure(what, err, fix = null) {
  try {
    console.error(redactSecrets(
      "\n================================================================================\n" +
      `❌ ${what} FAILED\n` +
      "================================================================================\n" +
      `${err?.message || String(err)}\n` +
      (fix ? `\n${fix}\n` : "") +
      "================================================================================\n",
    ));
  } catch {
    console.error(`❌ ${what} FAILED`);
  }
}

/** For bookkeeping that must not stop the run: `.catch(shoutOnFail("Usage record"))`. */
export function shoutOnFail(what, fix = null) {
  return (err) => shoutFailure(what, err, fix);
}

const TELEGRAM_FIX =
  "The run keeps going; this notice is saved and sent first thing next run.\n" +
  "If it keeps happening: check https://www.telegramstatus.com and the TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID lines in secrets.env at the repo root.";

async function readSaved(file) {
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8"));
    return Array.isArray(parsed?.notices) ? parsed.notices : [];
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    shoutFailure(`Reading saved Telegram notices (${file})`, err, "Delete or fix that file; it should be JSON like {\"notices\": []}.");
    return [];
  }
}

/**
 * Sends a Telegram notice. If Telegram fails, shouts and saves the notice for the next run.
 * `sendFn` is sendTelegramMessage or editTelegramMessageCaption; `args` is what it is called with
 * (its text or caption is what gets resent). Returns the send result, or null when it failed.
 */
export async function sendNotice(sendFn, args, { what, env = process.env }) {
  const text = args?.text ?? args?.caption ?? "";
  try {
    return await sendFn(args);
  } catch (err) {
    shoutFailure(`Telegram notice "${what}"`, err, TELEGRAM_FIX);
    try {
      const file = getMissedNoticesPath(env);
      const saved = await readSaved(file);
      saved.push({ at: new Date().toISOString(), what, text: String(text || ""), error: redactSecrets(err?.message || String(err)) });
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, `${JSON.stringify({ notices: saved.slice(-MAX_SAVED) }, null, 2)}\n`);
    } catch (saveErr) {
      shoutFailure("Saving the missed Telegram notice", saveErr, "Check the disk is not full and ~/.wiggly is writable.");
    }
    return null;
  }
}

/** Sends one message with every notice the last runs could not deliver, then clears the list. */
export async function flushMissedNotices(sendTelegramMessage, { env = process.env } = {}) {
  const file = getMissedNoticesPath(env);
  const saved = await readSaved(file);
  if (saved.length === 0) return 0;
  const strip = (html) => String(html).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const lines = saved.map((n) => `• <b>${escapeTelegramHtml(n.what)}</b> (${escapeTelegramHtml(n.at.slice(0, 16).replace("T", " "))} UTC)\n${escapeTelegramHtml(strip(n.text).slice(0, 300))}`);
  let text = `📭 <b>Missed while Telegram was down (${saved.length}):</b>\n\n${lines.join("\n\n")}`;
  if (text.length > 3900) text = `${text.slice(0, 3850)}\n\n…more in ${escapeTelegramHtml(file)}`;
  try {
    await sendTelegramMessage({ text });
  } catch (err) {
    shoutFailure("Resending missed Telegram notices", err, `They stay saved in ${file} and are retried next run.`);
    return 0;
  }
  await fs.rm(file, { force: true }).catch(shoutOnFail(`Clearing ${file} (the notices were sent; delete the file by hand)`));
  return saved.length;
}
