// Phase 4 frontend cleanup: popup/sidepanel markup comes from the one
// shared shell template (src/ui/shell.html), rendered exactly as the
// builds render it. Tests read the rendered surfaces through here
// instead of per-surface source files, which no longer exist.
import { renderSurfaceHtml } from "../../scripts/lib/render-shell.mjs";

export function renderPopupHtml(): string {
  return renderSurfaceHtml(process.cwd(), "popup");
}

export function renderSidepanelHtml(): string {
  return renderSurfaceHtml(process.cwd(), "sidepanel");
}

/** Both rendered surfaces as [dist name, markup] pairs, popup first. */
export function shellSurfaces(): Array<[string, string]> {
  return [
    ["popup.html", renderPopupHtml()],
    ["sidepanel.html", renderSidepanelHtml()],
  ];
}
