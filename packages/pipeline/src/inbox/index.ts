export {
  classifyByRules,
  extractCode,
  extractHints,
  normalizeEmailText,
  type EmailHints,
  type RuleMatch,
} from "./classify.ts";
export {
  MATCHABLE_STATUSES,
  MATCH_WINDOW_DAYS,
  companyMatches,
  jobIdsFromLinks,
  matchEmail,
  normalizeCompany,
  type EmailMatch,
} from "./match.ts";
export {
  decideAction,
  dismissEmail,
  linkEmail,
  processInboundEmail,
  type EmailClassifier,
  type InboxDeps,
  type InboxResult,
  type InboxUserResult,
  type LlmEmailClassification,
} from "./process.ts";
export { verificationCodeFor } from "./verification.ts";
