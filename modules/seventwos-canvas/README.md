# Seventwos canvas S2DL verifier

This protected module owns verification and application of the client-deploy
`seventwos-theme-envelope` v1 envelope carrying S2DL 0.3 light or dark tokens.
The authoritative source was pinned at client-deploy commit
`5e38ac2ea722b245653bf2f568c9791a3a1f02b0` (2026-12-07).

The verifier enforces the exact envelope fields, integer version 1, approved key
ID `s2-theme-2026-v1`, Ed25519 algorithm, the
`seventwos-theme-envelope-v1\0` signing domain, the strict S2DL 0.3 payload
shape, UTF-8 input, and the release pipeline's 60 KiB maximum. Runtime callers
must supply a trusted 32-byte public key. No production key is checked into
client-deploy or this module.

Only the explicit CSS variable allowlist in `themeVariables` is applied, and it
is scoped by the caller to its module root. On every error the consumer removes
any prior overlay state and applies the neutral fallback in
`NEUTRAL_THEME_VARIABLES`. The fallback uses a white canvas, dark text, and
high-contrast semantic colors; an error status is retained in
`data-s2dl-theme-error`.

`apply` rejects reuse of a signature within the current consumer session.
`reload` is an explicit cache rehydration path: it re-verifies cached bytes with
the current trust set, does not trust the cache record itself, and restores no
values if verification fails. The envelope contract has no nonce or issuance
time, so replay rejection is intentionally session-local rather than a claim of
cross-restart freshness.
