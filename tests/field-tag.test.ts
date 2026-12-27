// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect } from "vitest";
import { classifyField, fieldTagMatch, isPlausibleValue } from "../src/content/fieldTag.js";
import type { FieldElementLike } from "../src/content/fieldTag.js";
import { isFinding, normalizeFindingArray } from "../src/shared/messageValidationCore.js";

function el(attrs: Record<string, string> = {}, extra: Partial<FieldElementLike> = {}): FieldElementLike {
  return {
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    ...extra,
  };
}

describe("classifyField autocomplete/type", () => {
  it("maps autocomplete tokens high", () => {
    expect(classifyField(el({ autocomplete: "name" }))).toEqual({
      category: "possible_name", confidence: "high", source: "autocomplete", signal: "name",
    });
    expect(classifyField(el({ autocomplete: "email" }))?.category).toBe("email");
    expect(classifyField(el({ autocomplete: "cc-number" }))?.category).toBe("payment_card");
    expect(classifyField(el({ autocomplete: "username" }))?.category).toBe("username");
    expect(classifyField(el({ autocomplete: "bday" }))?.category).toBe("dob");
  });
  it("uses final meaningful token in section/modifier grammar", () => {
    expect(classifyField(el({ autocomplete: "section-billing shipping street-address" }))?.category).toBe("address");
    expect(classifyField(el({ autocomplete: "home email" }))?.category).toBe("email");
    expect(classifyField(el({ autocomplete: "work tel" }))?.category).toBe("phone");
  });
  it("off/on give no autocomplete signal but other signals still work", () => {
    expect(classifyField(el({ autocomplete: "off" }))).toBeNull();
    expect(classifyField(el({ autocomplete: "on" }))).toBeNull();
    expect(classifyField(el({ autocomplete: "off", placeholder: "Email" }))?.category).toBe("email");
  });
  it("cc-csc/cc-exp/password/otp veto tagging entirely", () => {
    expect(classifyField(el({ autocomplete: "cc-csc", placeholder: "Card number" }))).toBeNull();
    expect(classifyField(el({ autocomplete: "cc-exp", placeholder: "Card number" }))).toBeNull();
    expect(classifyField(el({ autocomplete: "current-password", placeholder: "Password" }))).toBeNull();
    expect(classifyField(el({ autocomplete: "one-time-code", placeholder: "Phone" }))).toBeNull();
  });
  it("type email/tel high; date/url no forced mapping", () => {
    expect(classifyField(el({ type: "email" }))).toMatchObject({ category: "email", confidence: "high", source: "type" });
    expect(classifyField(el({ type: "tel" }))).toMatchObject({ category: "phone", confidence: "high" });
    expect(classifyField(el({ type: "date" }))).toBeNull();
    expect(classifyField(el({ type: "url" }))).toBeNull();
    expect(classifyField(el({ type: "date", placeholder: "Date of birth" }))?.category).toBe("dob");
  });
  it("password/hidden/search types veto", () => {
    expect(classifyField(el({ type: "password", placeholder: "Password" }))).toBeNull();
    expect(classifyField(el({ type: "hidden", placeholder: "Email" }))).toBeNull();
    expect(classifyField(el({ type: "search", placeholder: "Name" }))).toBeNull();
  });
});

describe("classifyField exact labels EN+ES", () => {
  it.each([
    ["Name", "possible_name"], ["First name", "possible_name"], ["Last name *", "possible_name"],
    ["Patient name:", "possible_name"], ["Nombre", "possible_name"], ["Apellido", "possible_name"],
    ["Nombre completo", "possible_name"], ["Email", "email"], ["Correo electrónico", "email"],
    ["Phone", "phone"], ["Teléfono", "phone"], ["Address", "address"], ["Dirección", "address"],
    ["SSN", "ssn"], ["Social security number", "ssn"], ["Date of birth", "dob"],
    ["Fecha de nacimiento", "dob"], ["Card number", "payment_card"],
    ["Número de tarjeta", "payment_card"], ["Medical record number", "medical_record_number"],
    ["Member ID", "member_id"], ["Medical card", "member_id"], ["Username", "username"],
    ["Usuario", "username"],
  ] as const)("placeholder %s -> %s high", (placeholder, category) => {
    expect(classifyField(el({ placeholder }))).toMatchObject({ category, confidence: "high", source: "placeholder" });
  });
  it("trims optional/required markers", () => {
    expect(classifyField(el({ placeholder: "Email (optional)" }))?.category).toBe("email");
    expect(classifyField(el({ placeholder: "* Nombre" }))?.category).toBe("possible_name");
  });
  it("aria-label and label exact are high; title exact is medium", () => {
    expect(classifyField(el({ "aria-label": "Nombre" }))).toMatchObject({ category: "possible_name", confidence: "high", source: "aria-label" });
    expect(classifyField(el({}, { labels: [{ textContent: "Patient name" }] })))
      .toMatchObject({ category: "possible_name", confidence: "high", source: "label" });
    expect(classifyField(el({}, { closest: () => ({ textContent: "Correo" }) })))
      .toMatchObject({ category: "email", confidence: "high", source: "label" });
    expect(classifyField(el({ title: "Email" }))).toMatchObject({ category: "email", confidence: "medium", source: "title" });
  });
  it("aria-labelledby resolves associated label text", () => {
    const tag = classifyField(el({ "aria-labelledby": "lbl1" }, {
      ownerDocument: { getElementById: (id) => (id === "lbl1" ? { textContent: "Fecha de nacimiento" } : null) },
    }));
    expect(tag).toMatchObject({ category: "dob", confidence: "high", source: "label" });
  });
  it("data-placeholder exact high; other data exact medium; data prose low", () => {
    expect(classifyField(el({ "data-placeholder": "Name" })))
      .toMatchObject({ category: "possible_name", confidence: "high", source: "data-attr" });
    expect(classifyField(el({}, { dataset: { label: "Email" } })))
      .toMatchObject({ category: "email", confidence: "medium", source: "data-attr" });
    expect(classifyField(el({}, { dataset: { hint: "enter your email here" } })))
      .toMatchObject({ category: "email", confidence: "low", source: "data-attr" });
  });
});

describe("classifyField prose and boundaries", () => {
  it("prose placeholders are low, never high", () => {
    for (const placeholder of ["Search names...", "Enter your name to continue", "Company name", "File name", "Name of your pet"]) {
      const tag = classifyField(el({ placeholder }));
      expect(tag?.confidence, placeholder).not.toBe("high");
    }
    expect(classifyField(el({ placeholder: "Search names..." }))).toMatchObject({ category: "possible_name", confidence: "low" });
  });
  it("label prose is medium context only", () => {
    expect(classifyField(el({}, { labels: [{ textContent: "Company name" }] })))
      .toMatchObject({ category: "possible_name", confidence: "medium", source: "label" });
    expect(classifyField(el({ "aria-label": "Email preferences" })))
      .toMatchObject({ category: "email", confidence: "medium" });
  });
  it("name/id exact tokens high, compounds medium", () => {
    expect(classifyField(el({ name: "email" }))).toMatchObject({ category: "email", confidence: "high", source: "name-id" });
    expect(classifyField(el({ name: "full_name" }))).toMatchObject({ category: "possible_name", confidence: "high" });
    expect(classifyField(el({ id: "firstName" }))).toMatchObject({ category: "possible_name", confidence: "high" });
    expect(classifyField(el({ name: "patient_email_input" }))).toMatchObject({ category: "email", confidence: "medium" });
    expect(classifyField(el({ name: "correo" }))).toMatchObject({ category: "email", confidence: "high" });
  });
  it("filename/hostname/namespace never match name; username is username", () => {
    expect(classifyField(el({ name: "filename" }))).toBeNull();
    expect(classifyField(el({ id: "hostname" }))).toBeNull();
    expect(classifyField(el({ name: "namespace" }))).toBeNull();
    expect(classifyField(el({ name: "username" }))).toMatchObject({ category: "username", confidence: "high" });
  });
  it("signal is normalized, raw sensitive label text never appears", () => {
    const tag = classifyField(el({ placeholder: "Email for jane.doe@example.com" }));
    expect(tag?.signal).toBe("email");
    expect(JSON.stringify(tag)).not.toContain("jane.doe");
    const tag2 = classifyField(el({ "aria-label": "SSN 123-45-6789 on file" }));
    expect(tag2?.signal).toBe("ssn");
    expect(JSON.stringify(tag2)).not.toContain("123-45");
  });
  it("higher confidence wins over lower; autocomplete wins ties", () => {
    expect(classifyField(el({ placeholder: "enter your email", "aria-label": "Name" }))?.category).toBe("possible_name");
    expect(classifyField(el({ autocomplete: "email", placeholder: "Name" }))?.source).toBe("autocomplete");
  });
  it("no signal returns null", () => {
    expect(classifyField(el({ placeholder: "Type here" }))).toBeNull();
    expect(classifyField(el({}))).toBeNull();
  });
});

describe("isPlausibleValue", () => {
  it("name shape", () => {
    expect(isPlausibleValue("possible_name", "Maria")).toBe(true);
    expect(isPlausibleValue("possible_name", "María José")).toBe(true);
    expect(isPlausibleValue("possible_name", "123456789")).toBe(false);
    expect(isPlausibleValue("possible_name", "call me at 555 123 4567 please")).toBe(false);
    expect(isPlausibleValue("possible_name", "https://example.com")).toBe(false);
    expect(isPlausibleValue("possible_name", "")).toBe(false);
  });
  it("email/phone/ssn/card shapes", () => {
    expect(isPlausibleValue("email", "jane@example.com")).toBe(true);
    expect(isPlausibleValue("email", "not an email")).toBe(false);
    expect(isPlausibleValue("phone", "+1 (210) 555-0142")).toBe(true);
    expect(isPlausibleValue("phone", "call me")).toBe(false);
    expect(isPlausibleValue("ssn", "123-45-6789")).toBe(true);
    expect(isPlausibleValue("ssn", "abcdefghi")).toBe(false);
    expect(isPlausibleValue("payment_card", "4111 1111 1111 1111")).toBe(true);
    expect(isPlausibleValue("payment_card", "4111")).toBe(false);
  });
  it("dob/address/username shapes", () => {
    expect(isPlausibleValue("dob", "1996-07-04")).toBe(true);
    expect(isPlausibleValue("dob", "07/04/1996")).toBe(true);
    expect(isPlausibleValue("dob", "not a date")).toBe(false);
    expect(isPlausibleValue("dob", "1996-13-40")).toBe(false);
    expect(isPlausibleValue("address", "123 Main St")).toBe(true);
    expect(isPlausibleValue("address", "hello there friend")).toBe(false);
    expect(isPlausibleValue("username", "jane_doe1")).toBe(true);
    expect(isPlausibleValue("username", "jane doe")).toBe(false);
  });
  it("id-like categories bounded", () => {
    expect(isPlausibleValue("medical_record_number", "MRN-123456")).toBe(true);
    expect(isPlausibleValue("member_id", "MBR123456")).toBe(true);
    expect(isPlausibleValue("npi", "1234567893")).toBe(true);
    expect(isPlausibleValue("npi", "12345")).toBe(false);
    expect(isPlausibleValue("bank_account", "123456789")).toBe(true);
    expect(isPlausibleValue("financial", "$1,234.56")).toBe(true);
    expect(isPlausibleValue("ip_address", "192.168.1.1")).toBe(true);
  });
});

describe("field-tag finding validation", () => {
  const finding = {
    id: "f1", category: "possible_name", confidence: 0.9, source: "field-tag",
    preview: "***", nodeId: "n1", startOffset: 0, endOffset: 9, rects: [],
    mismatch: { declaredCategory: "possible_name", detectedCategory: "ssn" },
    selected: true,
  };
  it("isFinding accepts field-tag + mismatch and normalize preserves it", () => {
    expect(isFinding(finding)).toBe(true);
    expect(normalizeFindingArray([finding])?.[0].mismatch).toEqual(finding.mismatch);
    expect(normalizeFindingArray([finding])?.[0].source).toBe("field-tag");
  });
  it("rejects invalid mismatch categories", () => {
    expect(isFinding({ ...finding, mismatch: { declaredCategory: "nope" } })).toBe(false);
    expect(isFinding({ ...finding, mismatch: { declaredCategory: "ssn", detectedCategory: "nope" } })).toBe(false);
  });
});

describe("combined9 hidden-field gaps", () => {
  it.each([
    ["Given name", "possible_name"], ["Family name", "possible_name"], ["Surname", "possible_name"],
    ["Birthday", "dob"], ["Cell", "phone"], ["City", "address"], ["State", "address"],
    ["ZIP", "address"], ["Postal", "address"], ["Insurance", "member_id"],
    ["Policy number", "member_id"], ["Group number", "member_id"],
    ["Patient ID", "member_id"], ["Medications", "medical_record_number"],
    ["Diagnosis", "medical_record_number"], ["Allergies", "medical_record_number"],
    ["Driver's license", "government_id"], ["Drivers license", "government_id"],
    ["License number", "government_id"], ["DL number", "government_id"],
    ["State ID", "government_id"], ["ID number", "government_id"],
    ["Emergency contact", "possible_name"], ["Emergency contact phone", "phone"],
  ] as const)("placeholder %s -> %s high", (placeholder, category) => {
    expect(classifyField(el({ placeholder }))).toMatchObject({ category, confidence: "high" });
  });
  it("name/id tokens for new types", () => {
    for (const [name, category] of [["givenName","possible_name"],["surname","possible_name"],
      ["cell","phone"],["birthday","dob"],["city","address"],["patientId","member_id"],
      ["policyNumber","member_id"],["driversLicense","government_id"],["dl_number","government_id"],
      ["stateId","government_id"]] as const)
      expect(classifyField(el({ name }))?.category, name).toBe(category);
  });
  it("city/state/zip/meds values are plausible under their signal, no mismatch", () => {
    const all = ["address","medical_record_number","government_id"] as const;
    expect(fieldTagMatch(el({ placeholder: "City" }), "San Antonio", [...all])?.mismatch).toBeUndefined();
    expect(fieldTagMatch(el({ placeholder: "State" }), "TX", [...all])?.mismatch).toBeUndefined();
    expect(fieldTagMatch(el({ placeholder: "ZIP" }), "78205", [...all])?.mismatch).toBeUndefined();
    expect(fieldTagMatch(el({ placeholder: "Medications" }), "Metformin 500mg, Lisinopril", [...all])?.mismatch).toBeUndefined();
    expect(fieldTagMatch(el({ placeholder: "Allergies" }), "Penicillin", [...all])?.mismatch).toBeUndefined();
    // Generic address/MRN shapes unchanged.
    expect(isPlausibleValue("address", "hello there friend")).toBe(false);
    expect(isPlausibleValue("medical_record_number", "Metformin 500mg daily dose")).toBe(false);
  });
  it("government_id plausibility and mismatch governs", () => {
    expect(isPlausibleValue("government_id", "A1234567")).toBe(true);
    expect(isPlausibleValue("government_id", "12345678")).toBe(true);
    expect(isPlausibleValue("government_id", "hello")).toBe(false);
    const m = fieldTagMatch(el({ placeholder: "DL number" }), "not an id!!", ["government_id"]);
    expect(m).toMatchObject({ category: "government_id", mismatch: { declaredCategory: "government_id" } });
  });
  it("gender/free-text/password stay untagged", () => {
    expect(classifyField(el({ placeholder: "Gender" }))).toBeNull();
    expect(classifyField(el({ placeholder: "Notes" }))).toBeNull();
    expect(classifyField(el({ type: "password", placeholder: "Password" }))).toBeNull();
  });
});
