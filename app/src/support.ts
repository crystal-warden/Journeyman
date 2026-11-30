/** Where a learner sends a problem report. The company site lists the same address. */
export const SUPPORT_EMAIL = "support@crystalwardenlabs.com";
export const SUPPORT_SITE = "crystalwardenlabs.com";

/** How to reach support, in one phrase. */
export function supportContact(): string {
  return SUPPORT_EMAIL ? SUPPORT_EMAIL : `the support address on ${SUPPORT_SITE}`;
}
