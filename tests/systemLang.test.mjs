import test from "node:test";
import assert from "node:assert/strict";
import { langFromLocale } from "../utils/systemLang.ts";

test("la langue suit la locale système, anglais par défaut", () => {
  assert.equal(langFromLocale("fr-CA"), "fr");
  assert.equal(langFromLocale("zh_Hans_CN"), "zh");
  assert.equal(langFromLocale("es-419"), "es");
  assert.equal(langFromLocale("ru"), "ru");
  assert.equal(langFromLocale("de-DE"), "de");
  assert.equal(langFromLocale("pl-PL"), "en");
  assert.equal(langFromLocale(undefined), "en");
});
