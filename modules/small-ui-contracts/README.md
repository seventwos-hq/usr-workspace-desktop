# Small UI contract probe

This protected overlay module is a compatibility fixture and session probe. It is
not production UI and is not wired into the desktop application.

The probe freezes:

- wrapped login/session exchange and redacted profile correlation;
- active room and room metadata observed from the room header hook;
- agent action fixtures;
- task/Plan sequencer conflict outcomes;
- Files & Memory and WebAccess states;
- an ES256 signed theme envelope with a fixture public key.

The module can observe structured credentials only while the login component's
`onLoggedIn` callback is wrapped. It never stores access or refresh tokens. It can
observe profile identity in restored sessions, but the protected API does not
expose credentials for an already-restored session.

Likewise, room identity is obtained only when the registered room hook renders.
The module API does not expose a globally watchable active-room value. Continuous
room observation or restored-session token access would require an explicit
`module-api` extension and is an architectural blocker outside this probe.
