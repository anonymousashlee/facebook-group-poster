# First-Visit Facebook Login Option — Short Design

Date: 2026-12-29
Status: Approved by user instruction ("add an option first login with facebook")
Amends: facebook-login-sync + facebook-page-sync designs (both unchanged otherwise)

## Intent

Offer Facebook login as the first thing a new visitor sees, without
ever blocking manual use of the app.

## Decided design

- A **non-modal welcome panel** at the very top of the page, before
  the header/tabs, shown only when all are true: the visitor has not
  dismissed it (`state.fbWelcomeDismissed !== true`) and there is no
  connected Facebook session (`sessionStorage` session).
- Contents: heading "Welcome — login with Facebook first?", one line
  that connecting syncs groups automatically, a primary
  **Login with Facebook** button, a secondary **Continue manually**
  button, and a note that connecting can happen anytime later in the
  Groups tab.
- **Login with Facebook** behaviour:
  - No App ID saved yet → switch to the Groups tab, open the Connect
    card's setup help, focus the App ID field (the existing setup
    steps), and leave the welcome shown until dismissal/connection.
  - App ID saved → run the existing connect flow (refactored into a
    named `startFacebookConnect()` used by both buttons). On a
    successful login the welcome is dismissed+persisted immediately,
    before sync runs, so even a sync that returns 0 groups dismisses it.
- **Continue manually** persists `fbWelcomeDismissed=true` and hides
  the panel; if that save fails, the panel stays (with the failure
  toast) but never blocks the tabs below it.
- Returning connected sessions never see it; disconnecting later in
  the same page session never brings it back (rendered once at boot).

## Non-goals

- No forced login, no auth wall, no account creation in this app.
- No change to login sync, page sync, queueing, or storage keys
  beyond the one new state field.

## Verification limits

Real Facebook login still requires the user's own Meta app (manual
README checklist). The welcome show/dismiss/connect-with-saved-App-ID
paths are harness-verified with the fake FB seam.
