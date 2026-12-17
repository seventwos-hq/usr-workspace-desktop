/// <reference lib="dom" />
/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

const MAX_THUMBNAIL_PX = 640;
const MEDIA_SIZE_ATTR = "data-s2-media-size";
const ORIGINAL_SRC_ATTR = "data-s2-original-src";

export type DataSaverMode = "normal" | "warning" | "strict";

export interface DataSaverPolicyInput {
    enabled: boolean;
    mode?: DataSaverMode;
}

export function isValidDataSaverMode(mode: unknown): mode is DataSaverMode {
    return mode === "normal" || mode === "warning" || mode === "strict";
}

function finiteSize(value: unknown): number | undefined {
    const size = typeof value === "number" ? value : Number(value);
    return Number.isFinite(size) && size >= 0 ? size : undefined;
}

export function formatFileSize(bytes: number): string | undefined {
    if (!Number.isFinite(bytes) || bytes < 0) return undefined;
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
    if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MiB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
}

export function thumbnailUrl(url: string, baseUrl = "https://localhost"): string | undefined {
    try {
        const parsed = new URL(url, baseUrl);
        if (!/^https?:$/.test(parsed.protocol)) return undefined;
        if (parsed.pathname.includes("/_matrix/media/")) {
            parsed.searchParams.set("width", String(MAX_THUMBNAIL_PX));
            parsed.searchParams.set("height", String(MAX_THUMBNAIL_PX));
            parsed.searchParams.set("method", "scale");
        }
        return parsed.href;
    } catch {
        return undefined;
    }
}

function ensureBadge(file: Element, size: number): void {
    if (!(file instanceof HTMLElement) || file.querySelector("[data-s2-file-size]")) return;
    const text = formatFileSize(size);
    if (!text) return;
    const badge = document.createElement("span");
    badge.dataset.s2FileSize = "";
    badge.className = "s2-data-saver-size";
    badge.textContent = text;
    file.append(badge);
}

function applyImage(img: HTMLImageElement, enabled: boolean): void {
    if (!enabled) {
        const original = img.getAttribute(ORIGINAL_SRC_ATTR);
        if (original !== null) {
            if (img.getAttribute("src") !== original && img.src !== original) {
                img.src = original;
            }
            img.removeAttribute(ORIGINAL_SRC_ATTR);
            delete img.dataset.s2GifClick;
        }
        if (img.dataset.s2DeferredSrc) {
            img.src = img.dataset.s2DeferredSrc;
            delete img.dataset.s2DeferredSrc;
            if (img.dataset.s2DeferredSrcset !== undefined) {
                img.setAttribute("srcset", img.dataset.s2DeferredSrcset);
                delete img.dataset.s2DeferredSrcset;
            }
        }
        return;
    }

    const source = img.currentSrc || img.src;
    if (!source) return;
    const isGif = /(?:\.gif(?:[?#]|$)|[?&](?:mimetype|format)=image%2Fgif)/i.test(source);
    if (isGif && img.dataset.s2GifClick !== "loaded") {
        if (img.dataset.s2GifClick !== "ready") {
            if (!img.hasAttribute(ORIGINAL_SRC_ATTR)) {
                img.setAttribute(ORIGINAL_SRC_ATTR, source);
            }
            img.dataset.s2GifClick = "ready";
            img.addEventListener(
                "click",
                () => {
                    const original = img.getAttribute(ORIGINAL_SRC_ATTR);
                    if (original) img.src = original;
                    img.dataset.s2GifClick = "loaded";
                },
                { once: true },
            );
        }
        const target = thumbnailUrl(source) ?? source;
        if (img.getAttribute("src") !== target && img.src !== target) {
            img.src = target;
        }
        return;
    }

    const bounded = thumbnailUrl(source);
    if (bounded && img.getAttribute("src") !== bounded && img.src !== bounded) {
        if (!img.hasAttribute(ORIGINAL_SRC_ATTR)) {
            img.setAttribute(ORIGINAL_SRC_ATTR, source);
        }
        img.src = bounded;
    }
}

function applyVideo(video: HTMLVideoElement, enabled: boolean): void {
    if (!enabled) {
        if (video.dataset.s2OriginalPreload !== undefined) {
            const orig = video.dataset.s2OriginalPreload;
            video.preload = orig === "auto" || orig === "metadata" || orig === "none" ? orig : "";
            delete video.dataset.s2OriginalPreload;
        }
        if (video.dataset.s2OriginalAutoplay !== undefined) {
            video.autoplay = video.dataset.s2OriginalAutoplay === "true";
            delete video.dataset.s2OriginalAutoplay;
        }
        return;
    }
    if (video.dataset.s2OriginalPreload === undefined) {
        video.dataset.s2OriginalPreload = video.preload;
    }
    if (video.dataset.s2OriginalAutoplay === undefined) {
        video.dataset.s2OriginalAutoplay = String(video.autoplay);
    }
    video.preload = "none";
    video.autoplay = false;
    if (!video.paused) video.pause();
}

function applyCollapsedComposer(root: ParentNode, enabled: boolean): void {
    if (!enabled) return;
    root.querySelectorAll<HTMLElement>(".mx_MessageComposer_input, [contenteditable='true']").forEach((composer) => {
        const collapsed = composer.closest<HTMLElement>(
            ".mx_MessageComposer, .mx_Composer, [data-composer-collapsed='true']",
        );
        if (
            !collapsed ||
            (!collapsed.classList.contains("mx_MessageComposer") &&
                !collapsed.classList.contains("mx_Composer") &&
                collapsed.getAttribute("data-composer-collapsed") !== "true")
        )
            return;
        collapsed.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
            const source = img.currentSrc || img.src;
            if (!source || img.dataset.s2DeferredSrc) return;
            img.dataset.s2DeferredSrc = source;
            const srcset = img.getAttribute("srcset");
            if (srcset !== null) {
                img.dataset.s2DeferredSrcset = srcset;
            }
            img.loading = "lazy";
            img.removeAttribute("src");
            img.removeAttribute("srcset");
        });
    });
}

export function installDataSaverPolicy(
    getInitial: () => Promise<DataSaverPolicyInput>,
    subscribe?: (listener: (input: Partial<DataSaverPolicyInput>) => void) => () => void,
    doc: Document = document,
): () => void {
    const state: DataSaverPolicyInput = { enabled: true, mode: "normal" };

    const effectiveEnabled = (): boolean => state.mode === "strict" || state.enabled;

    const apply = (root: ParentNode): void => {
        const enabled = effectiveEnabled();
        root.querySelectorAll<HTMLImageElement>("img").forEach((img) => applyImage(img, enabled));
        root.querySelectorAll<HTMLVideoElement>("video").forEach((video) => applyVideo(video, enabled));
        root.querySelectorAll<HTMLElement>(`[${MEDIA_SIZE_ATTR}], .mx_MFileBody, .mx_FileBody`).forEach((file) => {
            const size = finiteSize(file.getAttribute(MEDIA_SIZE_ATTR));
            if (size !== undefined) ensureBadge(file, size);
        });
        applyCollapsedComposer(root, enabled);
    };

    const updateState = (next: Partial<DataSaverPolicyInput>): void => {
        const prevEnabled = effectiveEnabled();
        const prevMode = state.mode;

        if (isValidDataSaverMode(next.mode)) {
            state.mode = next.mode;
        }
        if (state.mode === "strict") {
            state.enabled = true;
        } else if (typeof next.enabled === "boolean") {
            state.enabled = next.enabled;
        }

        if (effectiveEnabled() !== prevEnabled || state.mode !== prevMode) {
            apply(doc);
        }
    };

    const style = doc.createElement("style");
    style.textContent = `
        .s2-data-saver-size { margin-inline-start: .4em; opacity: .72; font-size: .85em; white-space: nowrap; }
    `;
    doc.head?.append?.(style);

    let observer: MutationObserver | undefined;
    if (typeof MutationObserver !== "undefined" && doc.body) {
        observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (!(node instanceof Element)) continue;
                    if (node.hasAttribute("data-s2-file-size")) continue;
                    apply(node);
                }
            }
        });
        observer.observe(doc.body, { childList: true, subtree: true });
    }

    apply(doc);

    void getInitial()
        .then((initial) => {
            if (initial && typeof initial === "object") {
                updateState(initial);
            }
        })
        .catch(() => {
            // Fail open: keep normal policy on initial fetch error.
            apply(doc);
        });

    const unsubscribe = subscribe ? subscribe((next) => updateState(next)) : undefined;

    return (): void => {
        observer?.disconnect();
        unsubscribe?.();
        style.remove();
    };
}
