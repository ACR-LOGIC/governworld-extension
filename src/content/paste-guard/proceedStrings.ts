// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Proceed-anyway / insert-outcome copy, all 7 locales. Mirrors the
 * locked_proceed_* keys in src/shared/i18n.ts (kept inline here so the
 * content bundle does not pull the full translation dictionary); a test
 * asserts the two stay identical. The copy must match behavior exactly:
 * success is claimed only after a verified insertion, failure says the
 * paste did not go in and the clipboard text is still available, and a
 * pre-existing field value disclosed on focus is left in place.
 */
export interface ProceedStrings {
  pastedAsIsLocked: string;
  pastedAsIsCategoryOff: string;
  pastedAsIsLockedCategoryOff: string;
  insertFailed: string;
  insertFailedSanitized: string;
  existingTextKept: string;
  autofillExistingKept: string;
  autofillNewValueRemoved: string;
}

export const PROCEED_STRINGS: Record<string, ProceedStrings> = {
  en: {
    pastedAsIsLocked: "Pasted as-is (Priority Items locked).",
    pastedAsIsCategoryOff: "Pasted as-is (category turned off; not checked).",
    pastedAsIsLockedCategoryOff:
      "Pasted as-is (Priority Items locked; category turned off and not checked).",
    insertFailed:
      "The paste did not go in as expected — check the field. Your text is still on the clipboard; try pasting again.",
    insertFailedSanitized:
      "The sanitized text did not go in as expected — check the field. Paste again and choose Sanitize again.",
    existingTextKept:
      "The existing text was left in place; sending or submitting it will ask again.",
    autofillExistingKept:
      "{count} sensitive item(s) detected in this field ({trigger}). The existing text was left in place until you choose.",
    autofillNewValueRemoved:
      "{count} sensitive item(s) detected in autofilled field ({trigger}). The new value was removed until you choose; your existing text was kept.",
  },
  es: {
    pastedAsIsLocked: "Pegado tal cual (Priority Items bloqueados).",
    pastedAsIsCategoryOff: "Pegado tal cual (categoría desactivada; no comprobado).",
    pastedAsIsLockedCategoryOff:
      "Pegado tal cual (Priority Items bloqueados; categoría desactivada y no comprobada).",
    insertFailed:
      "El pegado no se insertó como se esperaba; revisa el campo. Tu texto sigue en el portapapeles; intenta pegarlo de nuevo.",
    insertFailedSanitized:
      "El texto saneado no se insertó como se esperaba; revisa el campo. Pega de nuevo y elige Sanitize otra vez.",
    existingTextKept:
      "El texto existente se dejó en su sitio; al enviarlo o remitirlo se volverá a preguntar.",
    autofillExistingKept:
      "{count} elemento(s) sensible(s) detectado(s) en este campo ({trigger}). El texto existente se dejó en su sitio hasta que elijas.",
    autofillNewValueRemoved:
      "{count} elemento(s) sensible(s) detectado(s) en el campo autocompletado ({trigger}). El valor nuevo se retiró hasta que elijas; tu texto existente se conservó.",
  },
  fr: {
    pastedAsIsLocked: "Collé tel quel (Priority Items verrouillés).",
    pastedAsIsCategoryOff: "Collé tel quel (catégorie désactivée ; non vérifié).",
    pastedAsIsLockedCategoryOff:
      "Collé tel quel (Priority Items verrouillés ; catégorie désactivée et non vérifiée).",
    insertFailed:
      "Le collage ne s'est pas inséré comme prévu — vérifiez le champ. Votre texte est toujours dans le presse-papiers ; réessayez de le coller.",
    insertFailedSanitized:
      "Le texte assaini ne s'est pas inséré comme prévu — vérifiez le champ. Collez à nouveau et choisissez à nouveau Sanitize.",
    existingTextKept:
      "Le texte existant a été laissé en place ; l'envoyer ou le soumettre redemandera confirmation.",
    autofillExistingKept:
      "{count} élément(s) sensible(s) détecté(s) dans ce champ ({trigger}). Le texte existant a été laissé en place jusqu'à votre choix.",
    autofillNewValueRemoved:
      "{count} élément(s) sensible(s) détecté(s) dans le champ rempli automatiquement ({trigger}). La nouvelle valeur a été retirée jusqu'à votre choix ; votre texte existant a été conservé.",
  },
  de: {
    pastedAsIsLocked: "Unverändert eingefügt (Priority Items gesperrt).",
    pastedAsIsCategoryOff: "Unverändert eingefügt (Kategorie deaktiviert; nicht geprüft).",
    pastedAsIsLockedCategoryOff:
      "Unverändert eingefügt (Priority Items gesperrt; Kategorie deaktiviert und nicht geprüft).",
    insertFailed:
      "Das Einfügen hat nicht wie erwartet funktioniert — prüfen Sie das Feld. Ihr Text ist noch in der Zwischenablage; fügen Sie ihn erneut ein.",
    insertFailedSanitized:
      "Der bereinigte Text wurde nicht wie erwartet eingefügt — prüfen Sie das Feld. Fügen Sie erneut ein und wählen Sie erneut Sanitize.",
    existingTextKept:
      "Der vorhandene Text wurde belassen; beim Senden oder Übermitteln wird erneut gefragt.",
    autofillExistingKept:
      "{count} sensible(s) Element(e) in diesem Feld erkannt ({trigger}). Der vorhandene Text wurde bis zu Ihrer Wahl belassen.",
    autofillNewValueRemoved:
      "{count} sensible(s) Element(e) im automatisch ausgefüllten Feld erkannt ({trigger}). Der neue Wert wurde bis zu Ihrer Wahl entfernt; Ihr vorhandener Text wurde behalten.",
  },
  ja: {
    pastedAsIsLocked: "そのまま貼り付けました（Priority Itemsはロック中）。",
    pastedAsIsCategoryOff: "そのまま貼り付けました（カテゴリがオフのため未チェック）。",
    pastedAsIsLockedCategoryOff:
      "そのまま貼り付けました（Priority Itemsはロック中、カテゴリはオフで未チェック）。",
    insertFailed:
      "貼り付けが想定どおりに入りませんでした。フィールドを確認してください。テキストはクリップボードに残っています。もう一度貼り付けてください。",
    insertFailedSanitized:
      "サニタイズ済みテキストが想定どおりに入りませんでした。フィールドを確認してください。もう一度貼り付けてSanitizeを選び直してください。",
    existingTextKept:
      "既存のテキストはそのまま残しました。送信または提出時に再度確認します。",
    autofillExistingKept:
      "このフィールドで機密項目が{count}件検出されました（{trigger}）。選択するまで既存のテキストはそのまま残しています。",
    autofillNewValueRemoved:
      "自動入力フィールドで機密項目が{count}件検出されました（{trigger}）。選択するまで新しい値は取り除き、既存のテキストは保持しています。",
  },
  pt: {
    pastedAsIsLocked: "Colado tal como está (Priority Items bloqueados).",
    pastedAsIsCategoryOff: "Colado tal como está (categoria desativada; não verificado).",
    pastedAsIsLockedCategoryOff:
      "Colado tal como está (Priority Items bloqueados; categoria desativada e não verificada).",
    insertFailed:
      "A colagem não entrou como esperado — verifique o campo. O seu texto continua na área de transferência; tente colar novamente.",
    insertFailedSanitized:
      "O texto sanitizado não entrou como esperado — verifique o campo. Cole novamente e escolha Sanitize outra vez.",
    existingTextKept:
      "O texto existente foi mantido no lugar; ao enviar ou submeter, será perguntado novamente.",
    autofillExistingKept:
      "{count} item(ns) sensível(eis) detetado(s) neste campo ({trigger}). O texto existente foi mantido no lugar até escolher.",
    autofillNewValueRemoved:
      "{count} item(ns) sensível(eis) detetado(s) no campo preenchido automaticamente ({trigger}). O novo valor foi removido até escolher; o seu texto existente foi mantido.",
  },
  zh: {
    pastedAsIsLocked: "已原样粘贴（Priority Items 已锁定）。",
    pastedAsIsCategoryOff: "已原样粘贴（类别已关闭；未检查）。",
    pastedAsIsLockedCategoryOff: "已原样粘贴（Priority Items 已锁定；类别已关闭且未检查）。",
    insertFailed: "粘贴未按预期插入——请检查该字段。您的文本仍在剪贴板中；请重新粘贴。",
    insertFailedSanitized: "清理后的文本未按预期插入——请检查该字段。请重新粘贴并再次选择 Sanitize。",
    existingTextKept: "现有文本已保留在原处；发送或提交时将再次询问。",
    autofillExistingKept: "在此字段中检测到 {count} 个敏感项（{trigger}）。在您选择之前，现有文本已保留在原处。",
    autofillNewValueRemoved:
      "在自动填充字段中检测到 {count} 个敏感项（{trigger}）。在您选择之前，新值已被移除；您的现有文本已保留。",
  },
};

export function proceedStrings(lang: string | undefined): ProceedStrings {
  const code = (lang ?? "en").slice(0, 2).toLowerCase();
  // eslint-disable-next-line security/detect-object-injection
  return PROCEED_STRINGS[code] ?? PROCEED_STRINGS.en;
}
