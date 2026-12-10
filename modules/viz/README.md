# Seventwos viz overlay module

`modules/viz` consumes the verifier owned by `modules/seventwos-canvas`. It
accepts only the approved S2DL key ID, configured public key, one selected mode,
and an HTTP(S) envelope URL. Redirects are disabled, credentials are omitted,
responses are capped at 60 KiB while streaming, and the verified values are
applied only to the module root.

Configuration is intentionally explicit:

```json
{
    "org.seventwos.workspace.viz": {
        "theme_url": "https://themes.example/current.json",
        "mode": "light",
        "trusted_keys": {
            "s2-theme-2026-v1": "<32-byte public key in strict base64 or hex>"
        }
    }
}
```

Production public-key material belongs to deployment configuration, not this
repository. Every failed source, shape, key, signature, mode, or cache operation
renders the accessible `role="status"` message as unavailable and uses the
neutral fallback. No success label is rendered for fallback state.
