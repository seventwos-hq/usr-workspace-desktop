/* Copyright 2026 Element Creations Ltd. SPDX-License-Identifier: AGPL-3.0-only */
import { createRoot } from "react-dom/client";
import { Calendar } from "../src/Calendar";
import "../src/style.css";

document.body.classList.toggle("dark", new URLSearchParams(location.search).has("dark"));
createRoot(document.querySelector("#root")!).render(<Calendar today={new Date("2026-12-01T08:00:00Z")} />);
