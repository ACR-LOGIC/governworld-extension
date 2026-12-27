// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Locale strings must be emitted as UTF-8, not \uXXXX escapes: the escaped
// form pushed dist/content.js over its 370,000-byte gate with no behavior
// benefit, since extension scripts and pages are UTF-8.
describe("bundle charset", () => {
  it.each(["build.mjs", "scripts/build-firefox.mjs", "scripts/build-safari.mjs"])(
    "%s emits utf8",
    (file) => {
      expect(readFileSync(file, "utf8")).toContain('charset: "utf8"');
    },
  );
});
