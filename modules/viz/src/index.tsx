/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Api, Module, ModuleFactory } from "@element-hq/element-web-module-api";
import { parseVizMessage } from "./schema";
import { Viz } from "./Viz";
import { loadS2dlTheme } from "./theme";
import style from "./style.css" with { type: "css" };
class VizModule implements Module {
    public static readonly moduleApiVersion = "^1.12.0 || ^2.0.0";
    public constructor(private api: Api) {}
    public async load(): Promise<void> {
        if (style instanceof CSSStyleSheet) document.adoptedStyleSheets.push(style);
        await loadS2dlTheme(this.api);
        this.api.customComponents.registerMessageRenderer(
            (event) => {
                try {
                    return Boolean(parseVizMessage(event.content.body));
                } catch {
                    return false;
                }
            },
            (props, original) => {
                try {
                    const block = parseVizMessage(props.mxEvent.content.body);
                    return block ? <Viz block={block} /> : (original?.() ?? <></>);
                } catch {
                    return original?.() ?? <></>;
                }
            },
            { allowDownloadingMedia: async () => false },
        );
    }
}
export default VizModule satisfies ModuleFactory;
