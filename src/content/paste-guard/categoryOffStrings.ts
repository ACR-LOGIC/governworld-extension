// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { decodeLocaleTable } from "./proceedStrings.js";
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

// String-encoded (locale -> values in key order) to keep content.js
// inside its size gate; exported shape is unchanged.
const KEYS = "title subtitle openSettings proceed cancel mixedNote badge fieldsCleared".split(" ");
const TABLE: Record<string, string[]> = {
  en: [
    "GovernWorld — Category turned off",
    "This looks like {categories}, but that category is turned off, so GovernWorld did not check or protect it. Proceed anyway will paste, send, or submit it unchanged, exactly as typed.",
    "Open Settings to re-enable",
    "Proceed anyway",
    "Cancel",
    "Also found {categories}: that category is turned off and was not checked or protected. Sanitize will redact it too; proceeding unchanged will include it exactly as typed.",
    "{count} sensitive item(s)",
    "Sensitive fields were cleared until you choose; Cancel leaves them cleared.",
  ],
  es: [
    "GovernWorld — Categoría desactivada",
    "Esto parece {categories}, pero esa categoría está desactivada, así que GovernWorld no lo comprobó ni lo protegió. Continuar de todos modos lo pegará, enviará o remitirá sin cambios, tal como se escribió.",
    "Abrir Ajustes para reactivarla",
    "Continuar de todos modos",
    "Cancelar",
    "También se encontró {categories}: esa categoría está desactivada y no se comprobó ni se protegió. Sanitize también lo redactará; continuar sin cambios lo incluirá tal como se escribió.",
    "{count} elemento(s) sensible(s)",
    "Los campos sensibles se borraron hasta que elijas; Cancelar los deja borrados.",
  ],
  fr: [
    "GovernWorld — Catégorie désactivée",
    "Ceci ressemble à {categories}, mais cette catégorie est désactivée, donc GovernWorld ne l'a ni vérifié ni protégé. Continuer quand même le collera, l'enverra ou le soumettra inchangé, exactement tel que saisi.",
    "Ouvrir les réglages pour la réactiver",
    "Continuer quand même",
    "Annuler",
    "{categories} également détecté : cette catégorie est désactivée et n'a été ni vérifiée ni protégée. Sanitize le masquera aussi ; continuer inchangé l'inclura exactement tel que saisi.",
    "{count} élément(s) sensible(s)",
    "Les champs sensibles ont été effacés jusqu'à votre choix ; Annuler les laisse effacés.",
  ],
  de: [
    "GovernWorld — Kategorie deaktiviert",
    "Das sieht nach {categories} aus, aber diese Kategorie ist deaktiviert, daher hat GovernWorld es nicht geprüft oder geschützt. Trotzdem fortfahren fügt es unverändert ein, sendet oder übermittelt es genau wie eingegeben.",
    "Einstellungen öffnen zum Aktivieren",
    "Trotzdem fortfahren",
    "Abbrechen",
    "Auch gefunden: {categories} — diese Kategorie ist deaktiviert und wurde nicht geprüft oder geschützt. Sanitize schwärzt es ebenfalls; unverändert fortfahren enthält es genau wie eingegeben.",
    "{count} sensible(s) Element(e)",
    "Sensible Felder wurden bis zu Ihrer Wahl geleert; Abbrechen lässt sie geleert.",
  ],
  ja: [
    "GovernWorld — カテゴリがオフです",
    "これは{categories}のようですが、そのカテゴリはオフのため、GovernWorldはチェックも保護もしていません。このまま続行すると、入力どおり変更なしで貼り付け・送信・提出されます。",
    "設定を開いて有効化",
    "このまま続行",
    "キャンセル",
    "{categories}も見つかりました。そのカテゴリはオフで、チェックも保護もされていません。Sanitizeではそれも墨消しされます。変更なしで続行すると入力どおり含まれます。",
    "機密項目 {count} 件",
    "選択するまで機密フィールドは消去されています。キャンセルすると消去されたままになります。",
  ],
  pt: [
    "GovernWorld — Categoria desativada",
    "Isto parece {categories}, mas essa categoria está desativada, por isso o GovernWorld não verificou nem protegeu. Continuar mesmo assim colará, enviará ou submeterá sem alterações, exatamente como digitado.",
    "Abrir Definições para reativar",
    "Continuar mesmo assim",
    "Cancelar",
    "Também encontrado {categories}: essa categoria está desativada e não foi verificada nem protegida. Sanitize também o ocultará; continuar sem alterações incluirá exatamente como digitado.",
    "{count} item(ns) sensível(eis)",
    "Os campos sensíveis foram limpos até escolher; Cancelar mantém-nos limpos.",
  ],
  zh: [
    "GovernWorld — 类别已关闭",
    "这看起来像{categories}，但该类别已关闭，因此 GovernWorld 未检查也未保护它。仍要继续将按原样粘贴、发送或提交，不做任何更改。",
    "打开设置以重新启用",
    "仍要继续",
    "取消",
    "还发现{categories}：该类别已关闭，未检查也未保护。Sanitize 也会将其涂黑；原样继续将按输入内容包含它。",
    "{count} 个敏感项",
    "在您选择之前，敏感字段已被清空；取消将保持清空状态。",
  ],
};
export const CATEGORY_OFF_DISCLOSURE_STRINGS = decodeLocaleTable<CategoryOffDisclosureStrings>(KEYS, TABLE);


export function categoryOffDisclosureStrings(
  lang: string | undefined
): CategoryOffDisclosureStrings {
  const code = (lang ?? "en").slice(0, 2).toLowerCase();
  // eslint-disable-next-line security/detect-object-injection
  return CATEGORY_OFF_DISCLOSURE_STRINGS[code] ?? CATEGORY_OFF_DISCLOSURE_STRINGS.en;
}
