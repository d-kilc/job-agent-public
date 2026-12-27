import type { FillPlan, FillPlanItem, FormQuestions, QuestionKind } from "@job-agent/core";
import { detectAts } from "@job-agent/ats";
import type { Locator, Page } from "playwright-core";
import { classifySubmit, type PageState } from "../outcome.ts";
import type {
  ApplyAdapter,
  FillFailure,
  FillReport,
  FormSnapshot,
  OpenResult,
  SnapshotField,
  SubmitOutcome,
} from "./types.ts";

/**
 * Greenhouse hosted forms (docs/ats.md#greenhouse, facts verified 2026-12-16). The page is
 * server-rendered React; inputs carry the API question's field name as `id` and `name`, selects
 * are react-select comboboxes, files are plain `<input type=file>`.
 */

const FORM = "#application-form";
const SUBMIT = `${FORM} button[type="submit"]`;
/** Greenhouse's emailed security code field (docs/ats.md); the last is the generic OTP hint. */
const CODE_INPUT =
  '#security_code, input[name="security_code"], input[autocomplete="one-time-code"]';
/** Inputs the page keeps for itself: hidden geo fields filled by the location autocomplete. */
const SKIPPED_NAMES = new Set(["latitude", "longitude", "security_code", "csrf", "fingerprint"]);
/** The phone's country picker: not an API question; derived from the phone's dial code. */
const COUNTRY = "country";
/** API key → page element id, where they differ. */
const ID_BY_KEY: Record<string, string> = { location: "candidate-location" };
const SETTLE_MS = 400;
const SUBMIT_WAIT_MS = 30_000;
const CLOSED_TEXT =
  /no longer accepting applications|this job is no longer open|job (?:is )?not found|the job you are looking for (?:is no longer|could not be found)/i;

const DIAL_CODES: [string, string][] = [
  ["+1", "United States"],
  ["+44", "United Kingdom"],
  ["+353", "Ireland"],
  ["+49", "Germany"],
  ["+33", "France"],
  ["+31", "Netherlands"],
  ["+34", "Spain"],
  ["+39", "Italy"],
  ["+41", "Switzerland"],
  ["+43", "Austria"],
  ["+45", "Denmark"],
  ["+46", "Sweden"],
  ["+47", "Norway"],
  ["+48", "Poland"],
  ["+351", "Portugal"],
  ["+358", "Finland"],
  ["+61", "Australia"],
  ["+64", "New Zealand"],
  ["+65", "Singapore"],
  ["+81", "Japan"],
  ["+91", "India"],
  ["+52", "Mexico"],
  ["+55", "Brazil"],
];

/** The hosted page for any Greenhouse URL (embeds included); other URLs pass through unchanged. */
export function hostedUrl(applyUrl: string): string {
  const detected = detectAts(applyUrl);
  if (detected.ats !== "greenhouse" || detected.token === null || detected.jobId === null) {
    return applyUrl;
  }
  const host =
    detected.region === "eu" ? "job-boards.eu.greenhouse.io" : "job-boards.greenhouse.io";
  return `https://${host}/${detected.token}/jobs/${detected.jobId}`;
}

/** The country the picker should show for a phone number; null when the number has no dial code. */
export function countryForPhone(phone: string): string | null {
  const digits = phone.trim();
  if (!digits.startsWith("+")) return null;
  const match = [...DIAL_CODES]
    .sort((a, b) => b[0].length - a[0].length)
    .find(([code]) => digits.startsWith(code));
  return match === undefined ? null : match[1];
}

function elementId(key: string): string {
  return ID_BY_KEY[key] ?? key;
}

/** The API key for a page element id: field keys reported anywhere are API keys. */
export function keyOfElementId(id: string): string {
  return Object.entries(ID_BY_KEY).find(([, elementIdOf]) => elementIdOf === id)?.[0] ?? id;
}

function byId(page: Page, id: string): Locator {
  return page.locator(`[id="${id.replace(/"/g, '\\"')}"]`).first();
}

function optionLabel(item: FillPlanItem, value: string, questions: FormQuestions | null): string {
  const question = questions?.questions.find((q) => q.key === item.fieldKey);
  return question?.options.find((o) => o.value === value)?.label ?? value;
}

const AFFIRMATIVE = new Set(["true", "yes", "1", "on", "accept", "agree", "checked"]);

export const greenhouseAdapter: ApplyAdapter = {
  ats: "greenhouse",
  submissionHosts: ["greenhouse.io"],

  canHandle(url) {
    return detectAts(url).ats === "greenhouse";
  },

  async open(page, applyUrl): Promise<OpenResult> {
    const response = await page.goto(hostedUrl(applyUrl), { waitUntil: "domcontentloaded" });
    if (response !== null && (response.status() === 404 || response.status() === 410)) {
      return "closed";
    }
    const form = page.locator(FORM);
    try {
      await form.waitFor({ state: "visible", timeout: 15_000 });
      return "form";
    } catch {
      const text = await bodyText(page);
      if (CLOSED_TEXT.test(text)) return "closed";
      throw new Error("the application form did not appear");
    }
  },

  async inspect(page): Promise<FormSnapshot> {
    const form = page.locator(FORM);
    const raw = await form.evaluate((root) => {
      const out: {
        key: string;
        id: string;
        label: string;
        tag: string;
        type: string;
        role: string;
        required: boolean;
        multiple: boolean;
      }[] = [];
      const seen = new Set<string>();
      const controls = root.querySelectorAll<HTMLElement>("input, textarea, select");
      for (const el of controls) {
        const type = (el.getAttribute("type") ?? "").toLowerCase();
        if (type === "hidden" || type === "submit" || type === "button") continue;
        const name = el.getAttribute("name") ?? el.id;
        if (name === "" || seen.has(name)) continue;
        seen.add(name);
        const labelEl =
          el.id === ""
            ? null
            : root.querySelector<HTMLElement>(`label[for="${CSS.escape(el.id)}"]`);
        const label = (labelEl?.textContent ?? el.getAttribute("aria-label") ?? name)
          .replace(/\*/g, "")
          .replace(/\s+/g, " ")
          .trim();
        const required =
          el.getAttribute("aria-required") === "true" ||
          el.hasAttribute("required") ||
          (labelEl?.textContent ?? "").includes("*");
        out.push({
          key: name,
          id: el.id,
          label,
          tag: el.tagName.toLowerCase(),
          type,
          role: el.getAttribute("role") ?? "",
          required,
          multiple:
            el.getAttribute("aria-multiselectable") === "true" ||
            (el.closest("[class*=select]")?.className ?? "").includes("multi"),
        });
      }
      return out;
    });
    const fields: SnapshotField[] = [];
    for (const r of raw) {
      if (SKIPPED_NAMES.has(r.key)) continue;
      const key = r.id === "candidate-location" ? "location" : r.key;
      const kind = kindOf(r, key);
      const options =
        kind === "select" || kind === "multiselect" ? await readOptions(page, r.id) : [];
      fields.push({
        key,
        label: r.label,
        kind,
        required: r.required,
        options,
        derived: key === COUNTRY,
      });
    }
    return { url: page.url(), fields };
  },

  async fill(page, plan: FillPlan, files, questions): Promise<FillReport> {
    const filled: string[] = [];
    const failed: FillFailure[] = [];
    const fail = (key: string, reason: string) => {
      failed.push({ key, reason });
    };
    for (const item of plan) {
      const id = elementId(item.fieldKey);
      const input = byId(page, id);
      try {
        if ((await input.count()) === 0) {
          fail(item.fieldKey, "not on the form");
          continue;
        }
        switch (item.kind) {
          case "text":
          case "number":
          case "textarea": {
            const value = typeof item.value === "string" ? item.value : "";
            await input.fill(value);
            if ((await input.inputValue()) !== value) {
              fail(item.fieldKey, "the value did not stick");
              continue;
            }
            if (item.fieldKey === "phone") await fillCountry(page, value, fail);
            break;
          }
          case "file": {
            const path = item.document === "cover_letter" ? files.coverLetter : files.resume;
            if (path === null) {
              fail(item.fieldKey, "no file was downloaded for this field");
              continue;
            }
            await input.setInputFiles(path);
            const count = await input.evaluate((el) => (el as HTMLInputElement).files?.length ?? 0);
            if (count !== 1) {
              fail(item.fieldKey, "the file was not attached");
              continue;
            }
            break;
          }
          case "select":
          case "multiselect": {
            const values = Array.isArray(item.value)
              ? item.value
              : item.value === null
                ? []
                : [item.value];
            let ok = true;
            for (const value of values) {
              const label = optionLabel(item, value, questions);
              if (!(await chooseOption(page, id, label))) {
                fail(item.fieldKey, "the option could not be selected");
                ok = false;
                break;
              }
            }
            if (!ok) continue;
            break;
          }
          case "checkbox": {
            const value = typeof item.value === "string" ? item.value.toLowerCase() : "";
            const on = AFFIRMATIVE.has(value);
            await (on ? input.check() : input.uncheck());
            if ((await input.isChecked()) !== on) {
              fail(item.fieldKey, "the checkbox did not change");
              continue;
            }
            break;
          }
          case "location": {
            const value = typeof item.value === "string" ? item.value : "";
            if (!(await fillLocation(page, input, value))) {
              fail(item.fieldKey, "no matching location suggestion");
              continue;
            }
            break;
          }
        }
        filled.push(item.fieldKey);
      } catch (error) {
        fail(item.fieldKey, error instanceof Error ? error.constructor.name : "error");
      }
    }
    return { filled, failed };
  },

  async submit(page): Promise<SubmitOutcome> {
    await page.locator(SUBMIT).first().click();
    return settle(page, "unknown");
  },

  async observe(page): Promise<SubmitOutcome> {
    return classifySubmit(await readState(page));
  },

  async enterCode(page, code): Promise<SubmitOutcome> {
    // Typing works for a single field and for one-box-per-character fields that auto-advance.
    const field = page.locator(CODE_INPUT).first();
    await field.click();
    await field.fill("").catch(() => undefined);
    await page.keyboard.type(code);
    await page.waitForTimeout(SETTLE_MS);
    const submit = page.locator(
      `${FORM} button[type="submit"]:visible, button[type="submit"]:visible`,
    );
    if ((await submit.count()) > 0) await submit.first().click();
    // Until the page moves on it still asks for the code; the caller decides what that means.
    return settle(page, "verification_code");
  },
};

/** Waits for the page to show a recognisable outcome other than `waiting`, up to SUBMIT_WAIT_MS. */
async function settle(page: Page, waiting: SubmitOutcome["kind"]): Promise<SubmitOutcome> {
  const deadline = Date.now() + SUBMIT_WAIT_MS;
  let last: SubmitOutcome = { kind: "unknown", url: page.url() };
  while (Date.now() < deadline) {
    await page.waitForTimeout(SETTLE_MS);
    last = classifySubmit(await readState(page));
    if (last.kind !== "unknown" && last.kind !== waiting) return last;
  }
  return last;
}

function kindOf(
  r: { tag: string; type: string; role: string; multiple: boolean; id: string },
  key: string,
): QuestionKind {
  if (key === "location") return "location";
  if (r.tag === "textarea") return "textarea";
  if (r.tag === "select") return r.multiple ? "multiselect" : "select";
  if (r.type === "file") return "file";
  if (r.type === "checkbox") return "checkbox";
  if (r.role === "combobox") return r.multiple ? "multiselect" : "select";
  return "text";
}

/** Opens a react-select combobox, reads its options, closes it again. */
async function readOptions(page: Page, id: string): Promise<string[]> {
  const input = byId(page, id);
  try {
    await input.click({ timeout: 2000 });
    const options = page.locator(
      `[id^="react-select-${cssId(id)}-option-"]:visible, [role="option"]:visible`,
    );
    await options.first().waitFor({ state: "visible", timeout: 2000 });
    const labels = (await options.allTextContents()).map((t) => t.trim()).filter((t) => t !== "");
    await page.keyboard.press("Escape");
    return [...new Set(labels)];
  } catch {
    await page.keyboard.press("Escape").catch(() => undefined);
    return [];
  }
}

function cssId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "");
}

/** Open, type, pick the option whose text matches, confirm the control shows it. */
async function chooseOption(page: Page, id: string, label: string): Promise<boolean> {
  const input = byId(page, id);
  await input.click();
  await input.fill(label).catch(() => undefined);
  const options = page.locator(
    `[id^="react-select-${cssId(id)}-option-"]:visible, [role="option"]:visible`,
  );
  await options.first().waitFor({ state: "visible", timeout: 5000 });
  const wanted = label.trim().toLowerCase();
  const texts = await options.allTextContents();
  const index = texts.findIndex((t) => t.trim().toLowerCase() === wanted);
  if (index === -1) {
    await page.keyboard.press("Escape");
    return false;
  }
  await options.nth(index).click();
  await page.waitForTimeout(SETTLE_MS);
  const shown = await input.evaluate(
    (el) => el.closest('[class*="control"]')?.textContent ?? el.parentElement?.textContent ?? "",
  );
  return shown.toLowerCase().includes(wanted);
}

async function fillCountry(
  page: Page,
  phone: string,
  fail: (key: string, reason: string) => void,
): Promise<void> {
  const picker = byId(page, COUNTRY);
  if ((await picker.count()) === 0) return;
  const country = countryForPhone(phone);
  if (country === null) {
    // Guessing would be improvising an answer; stop before submit instead (D-031).
    fail(COUNTRY, "the phone number has no known dial code to choose the country from");
    return;
  }
  if (!(await chooseOption(page, COUNTRY, country))) {
    fail(COUNTRY, "the phone country could not be selected");
  }
}

/** Type the reviewed location and take the first suggestion that mentions its first part. */
async function fillLocation(page: Page, input: Locator, value: string): Promise<boolean> {
  await input.fill(value);
  const city = value.split(",")[0]?.trim().toLowerCase() ?? "";
  const options = page.locator('[role="option"]:visible');
  try {
    await options.first().waitFor({ state: "visible", timeout: 5000 });
    const texts = await options.allTextContents();
    const index = texts.findIndex((t) => t.toLowerCase().includes(city));
    if (index === -1) return false;
    await options.nth(index).click();
  } catch {
    // No suggestions: Greenhouse keeps the typed text; the hidden coordinates stay empty.
  }
  await page.waitForTimeout(SETTLE_MS);
  return (await input.inputValue()).trim() !== "";
}

async function bodyText(page: Page): Promise<string> {
  return page
    .evaluate(() => (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 4000))
    .catch(() => "");
}

async function readState(page: Page): Promise<PageState> {
  const url = page.url();
  const state = await page
    .evaluate(() => {
      const visible = (el: Element | null): boolean => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const errorFields = [...document.querySelectorAll<HTMLElement>('[id$="-error"]')]
        .filter((el) => visible(el) && el.textContent.trim() !== "")
        .map((el) => el.id.replace(/-error$/, ""));
      const frames = [...document.querySelectorAll<HTMLIFrameElement>("iframe")];
      const challengeVisible = frames.some(
        (f) =>
          /challenges\.cloudflare\.com|recaptcha.*bframe|hcaptcha\.com/i.test(f.src) && visible(f),
      );
      const codeInput = document.querySelector(
        '#security_code, input[name="security_code"], input[autocomplete="one-time-code"]',
      );
      return {
        formVisible: visible(document.querySelector("#application-form")),
        text: (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 4000),
        errorFields,
        challengeVisible,
        codeInputVisible: visible(codeInput),
      };
    })
    .catch(() => ({
      formVisible: true,
      text: "",
      errorFields: [],
      challengeVisible: false,
      codeInputVisible: false,
    }));
  return { url, ...state, errorFields: state.errorFields.map(keyOfElementId) };
}
