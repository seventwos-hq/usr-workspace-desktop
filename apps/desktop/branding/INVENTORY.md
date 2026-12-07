# Seventwos Desktop branding inventory

The product-branding owner is `manifest.json`. Every row has an owned source,
SHA-256, concrete package path, rights statement, and replacement status.

| Classification                 | Surface                                                                              | Treatment                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Customer-visible               | Windows installer, app, taskbar, tray, titlebar and About                            | Approved stacked `2/7` ICO                                                  |
| Customer-visible               | Linux app, taskbar, tray, titlebar and About                                         | Approved stacked `2/7` 512 PNG                                              |
| Customer-visible               | macOS app, Dock, installer and DMG                                                   | Approved stacked `2/7` 1024 PNG                                             |
| Customer-visible               | Installer spinner/splash                                                             | Approved stacked `2/7` GIF                                                  |
| Customer-visible               | PWA manifest and Apple touch icons, browser favicon, desktop notification favicon    | All seven production icon sizes replaced                                    |
| Customer-visible               | Welcome/auth, in-app theme, desktop promotion, loading, mobile-guide and error pages | Approved compact dark-backed `2/7` asset                                    |
| Customer-visible               | Open Graph preview                                                                   | Owned 1200x630 Seventwos mark                                               |
| Customer-visible               | Help/About legal action                                                              | Versioned downloads.seventwos.com source offer                              |
| Fixture only                   | Playwright snapshots, module fixtures, upstream test fixtures                        | Preserved                                                                   |
| Legal/provenance               | Copyright, AGPL, LICENSE, NOTICE, AUTHORS, changelogs and upstream package names     | Preserved                                                                   |
| Non-brand utility              | Generic Compound, Matrix and protocol glyphs                                         | Preserved; not Element product logo marks                                   |
| Disabled compatibility payload | Element Call assets and labels                                                       | Preserved for AGPL upstream provenance; blocked by capability configuration |

`prepare-web-bundle.ts` applies only the concrete webapp allowlist. Missing
upstream paths, hash drift, or an original Element fingerprint in that allowlist
fail packaging. The native outputs are checked directly by the same manifest.
