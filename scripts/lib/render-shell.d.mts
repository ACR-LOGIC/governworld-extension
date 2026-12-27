// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Type declarations for scripts/lib/render-shell.mjs (plain .mjs tooling;
// this exists so tests importing it typecheck under `tsc --noEmit`).

export declare const SHELL_TEMPLATE_PATH: string;
export declare const SHELL_SURFACES: string[];
export declare function renderShell(template: string, surface: string): string;
export declare function renderSurfaceHtml(root: string, surface: string): string;
