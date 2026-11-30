/**
 * Shared onboarding copy (#1162).
 *
 * Onboarding is passkey-only — there is no wallet fallback to point at — so the
 * unsupported-browser message has to be an honest dead end with a concrete way
 * forward, not advice toward a destination that no longer exists.
 *
 * It lived here to keep two enroll flows from drifting; since #2261 deleted the
 * unreachable `PasskeyEnrollFlow`, `HybridEnrollFlow` is the only consumer. The
 * module stays because this is the one string onboarding shows when the browser
 * cannot do WebAuthn at all, and it is worth reviewing on its own terms rather
 * than buried mid-component.
 *
 * #5109: the way forward is the link the hand-off above this sentence renders,
 * opened in the person's own default browser or on their phone — not a named
 * desktop browser, which is what sent a tester's agent into an embedded pane
 * that could not create a passkey at all.
 */

export const PASSKEY_REQUIRED_MESSAGE =
  "This browser can't create a passkey, and Haven needs one. Open this link in your default browser, or on your phone, and finish there."
