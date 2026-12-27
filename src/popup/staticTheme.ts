// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
//
// Theme bootstrap for the static legal/privacy pages: they ship no other
// script, so this entry only stamps data-theme-resolved (+ high contrast)
// from the stored preference. Their inline CSS keys the light palette off
// that attribute, same contract as popup/sidepanel/review.
import { applyThemeFromStorage } from "../ui/theme.js";

void applyThemeFromStorage();
