import { PRIVACY_POLICY_VERSION } from '@job-seeker/contracts';

/** A test user who has agreed to the privacy policy, as everyone has before using the api. */
export const CONSENTED = { privacyConsentAt: new Date(), privacyPolicyVersion: PRIVACY_POLICY_VERSION };
