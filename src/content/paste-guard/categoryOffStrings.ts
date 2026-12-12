// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Category-off disclosure copy, all 7 locales. Mirrors the
 * category_off_disclosure_* keys in src/shared/i18n.ts (kept inline here so
 * the content bundle does not pull the full translation dictionary); a test
 * asserts the two stay identical. The copy must match behavior exactly:
 * the value was not checked or protected, Proceed anyway uses it unchanged,
 * and the re-enable path is Settings.
 */
export interface CategoryOffDisclosureStrings {
  title: string;
  subtitle: string;
  openSettings: string;
  proceed: string;
  cancel: string;
  mixedNote: string;
  badge: string;
  fieldsCleared: string;
}

export const CATEGORY_OFF_DISCLOSURE_STRINGS: Record<string, CategoryOffDisclosureStrings> = {
  en: {
    title: "GovernWorld — Category turned off",
    subtitle:
      "This looks like {categories}, but that category is turned off, so GovernWorld did not check or protect it. Proceed anyway will paste, send, or submit it unchanged, exactly as typed.",
    openSettings: "Open Settings to re-enable",
    proceed: "Proceed anyway",
    cancel: "Cancel",
    mixedNote:
      "Also found {categories}: that category is turned off and was not checked or protected. Sanitize will redact it too; proceeding unchanged will include it exactly as typed.",
    badge: "{count} sensitive item(s)",
    fieldsCleared: "Sensitive fields were cleared until you choose; Cancel leaves them cleared.",
  },
  es: {
    title: "GovernWorld — Categoría desactivada",
    subtitle:
      "Esto parece {categories}, pero esa categoría está desactivada, así que GovernWorld no lo comprobó ni lo protegió. Continuar de todos modos lo pegará, enviará o remitirá sin cambios, tal como se escribió.",
    openSettings: "Abrir Ajustes para reactivarla",
    proceed: "Continuar de todos modos",
    cancel: "Cancelar",
    mixedNote:
      "También se encontró {categories}: esa categoría está desactivada y no se comprobó ni se protegió. Sanitize también lo redactará; continuar sin cambios lo incluirá tal como se escribió.",
    badge: "{count} elemento(s) sensible(s)",
    fieldsCleared: "Los campos sensibles se borraron hasta que elijas; Cancelar los deja borrados.",
  },
  fr: {
    title: "GovernWorld — Catégorie désactivée",
    subtitle:
      "Ceci ressemble à {categories}, mais cette catégorie est désactivée, donc GovernWorld ne l'a ni vérifié ni protégé. Continuer quand même le collera, l'enverra ou le soumettra inchangé, exactement tel que saisi.",
    openSettings: "Ouvrir les réglages pour la réactiver",
    proceed: "Continuer quand même",
    cancel: "Annuler",
    mixedNote:
      "{categories} également détecté : cette catégorie est désactivée et n'a été ni vérifiée ni protégée. Sanitize le masquera aussi ; continuer inchangé l'inclura exactement tel que saisi.",
    badge: "{count} élément(s) sensible(s)",
    fieldsCleared:
      "Les champs sensibles ont été effacés jusqu'à votre choix ; Annuler les laisse effacés.",
  },
  de: {
    title: "GovernWorld — Kategorie deaktiviert",
    subtitle:
      "Das sieht nach {categories} aus, aber diese Kategorie ist deaktiviert, daher hat GovernWorld es nicht geprüft oder geschützt. Trotzdem fortfahren fügt es unverändert ein, sendet oder übermittelt es genau wie eingegeben.",
    openSettings: "Einstellungen öffnen zum Aktivieren",
    proceed: "Trotzdem fortfahren",
    cancel: "Abbrechen",
    mixedNote:
      "Auch gefunden: {categories} — diese Kategorie ist deaktiviert und wurde nicht geprüft oder geschützt. Sanitize schwärzt es ebenfalls; unverändert fortfahren enthält es genau wie eingegeben.",
    badge: "{count} sensible(s) Element(e)",
    fieldsCleared:
      "Sensible Felder wurden bis zu Ihrer Wahl geleert; Abbrechen lässt sie geleert.",
  },
  ja: {
    title: "GovernWorld — カテゴリがオフです",
    subtitle:
      "これは{categories}のようですが、そのカテゴリはオフのため、GovernWorldはチェックも保護もしていません。このまま続行すると、入力どおり変更なしで貼り付け・送信・提出されます。",
    openSettings: "設定を開いて有効化",
    proceed: "このまま続行",
    cancel: "キャンセル",
    mixedNote:
      "{categories}も見つかりました。そのカテゴリはオフで、チェックも保護もされていません。Sanitizeではそれも墨消しされます。変更なしで続行すると入力どおり含まれます。",
    badge: "機密項目 {count} 件",
    fieldsCleared:
      "選択するまで機密フィールドは消去されています。キャンセルすると消去されたままになります。",
  },
  pt: {
    title: "GovernWorld — Categoria desativada",
    subtitle:
      "Isto parece {categories}, mas essa categoria está desativada, por isso o GovernWorld não verificou nem protegeu. Continuar mesmo assim colará, enviará ou submeterá sem alterações, exatamente como digitado.",
    openSettings: "Abrir Definições para reativar",
    proceed: "Continuar mesmo assim",
    cancel: "Cancelar",
    mixedNote:
      "Também encontrado {categories}: essa categoria está desativada e não foi verificada nem protegida. Sanitize também o ocultará; continuar sem alterações incluirá exatamente como digitado.",
    badge: "{count} item(ns) sensível(eis)",
    fieldsCleared: "Os campos sensíveis foram limpos até escolher; Cancelar mantém-nos limpos.",
  },
  zh: {
    title: "GovernWorld — 类别已关闭",
    subtitle:
      "这看起来像{categories}，但该类别已关闭，因此 GovernWorld 未检查也未保护它。仍要继续将按原样粘贴、发送或提交，不做任何更改。",
    openSettings: "打开设置以重新启用",
    proceed: "仍要继续",
    cancel: "取消",
    mixedNote:
      "还发现{categories}：该类别已关闭，未检查也未保护。Sanitize 也会将其涂黑；原样继续将按输入内容包含它。",
    badge: "{count} 个敏感项",
    fieldsCleared: "在您选择之前，敏感字段已被清空；取消将保持清空状态。",
  },
};

export function categoryOffDisclosureStrings(
  lang: string | undefined
): CategoryOffDisclosureStrings {
  const code = (lang ?? "en").slice(0, 2).toLowerCase();
  // eslint-disable-next-line security/detect-object-injection
  return CATEGORY_OFF_DISCLOSURE_STRINGS[code] ?? CATEGORY_OFF_DISCLOSURE_STRINGS.en;
}
