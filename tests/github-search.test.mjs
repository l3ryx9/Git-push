// Recherche GitHub : adresse ouverte et reconnaissance de la page affichée.
import assert from "node:assert/strict";
import test from "node:test";

import { filterQualifiers, isGitHubUrl, LANGUAGES, NO_FILTERS, repoFromUrl, searchAddress, searchTerms, searchWords } from "../utils/githubWeb.ts";

test("seul github.com en HTTPS est accepté", () => {
  for (const ok of ["https://github.com", "https://github.com/", "https://www.github.com/a/b", "https://GitHub.com/a/b?tab=x", "https://github.com:443/a"]) {
    assert.ok(isGitHubUrl(ok), ok);
  }
  for (const bad of [
    "http://github.com/a/b",
    "https://github.com.evil.example/a/b",
    "https://github.com@evil.example/a/b",
    "https://github.com:8080/a",
    "https://github.com\\@evil.example",
    "https://evil.example/https://github.com/a/b",
    "https://gist.github.com/a",
    "javascript:alert(1)",
    "intent://github.com/#Intent;end",
    "",
  ]) {
    assert.ok(!isGitHubUrl(bad), bad);
  }
});

test("la barre ouvre la recherche de dépôts, ou l'adresse GitHub collée", () => {
  assert.equal(searchAddress("  react native & git "), "https://github.com/search?q=react%20native%20%26%20git&type=repositories");
  assert.equal(searchAddress("https://github.com/l3ryx9/Git-push"), "https://github.com/l3ryx9/Git-push");
  // Une autre adresse n'est pas ouverte : elle est cherchée.
  assert.equal(searchAddress("https://evil.example"), "https://github.com/search?q=https%3A%2F%2Fevil.example&type=repositories");
});

test("le bouton Cloner n'apparaît que sur la page d'un dépôt", () => {
  const repo = { owner: "l3ryx9", name: "Git-push", cloneUrl: "https://github.com/l3ryx9/Git-push.git" };
  for (const url of [
    "https://github.com/l3ryx9/Git-push",
    "https://github.com/l3ryx9/Git-push/",
    "https://github.com/l3ryx9/Git-push.git",
    "https://github.com/l3ryx9/Git-push/tree/main/utils",
    "https://github.com/l3ryx9/Git-push/issues?q=is%3Aopen#top",
  ]) {
    assert.deepEqual(repoFromUrl(url), repo, url);
  }
  for (const url of [
    "https://github.com",
    "https://github.com/l3ryx9",
    "https://github.com/search?q=a/b&type=repositories",
    "https://github.com/topics/react",
    "https://github.com/orgs/expo/repositories",
    "https://github.com/settings/tokens",
    "https://github.com/login/oauth",
    "https://github.com/sponsors/explore",
    "https://github.com/a/..",
    "https://github.com/a/%2e%2e",
    "https://evil.example/a/b",
  ]) {
    assert.equal(repoFromUrl(url), null, url);
  }
});

test("les mots cherchés sont affichés lisiblement, seulement sur la page de résultats", () => {
  assert.equal(searchTerms(searchAddress("client git android")), "client git android");
  assert.equal(searchTerms("https://github.com/search?q=client+git%2Bandroid&type=repositories"), "client git+android");
  assert.equal(searchTerms("https://github.com/search?type=repositories&q=%C3%A9diteur%20%26%20%24%26&p=2"), "éditeur & $&");
  for (const url of [
    "https://github.com/search",
    "https://github.com/search?q=&type=repositories",
    "https://github.com/search?q=%E0%A4%A",
    "https://github.com/a/b/issues?q=is%3Aopen",
    "https://evil.example/search?q=x",
    "",
  ]) {
    assert.equal(searchTerms(url), null, url);
  }
});

test("les filtres deviennent des qualificateurs GitHub, le tri un paramètre d'adresse", () => {
  const now = Date.parse("2027-01-31T12:00:00Z");
  const filters = { sort: "stars", language: "C++", stars: 100, days: 30, license: "gpl-3.0", forks: true, activeOnly: true };
  assert.deepEqual(filterQualifiers(filters, now), ["language:c++", "stars:>=100", "pushed:>=2027-01-01", "license:gpl-3.0", "fork:true", "archived:false"]);
  const url = new URL(searchAddress("git client", filters, now));
  assert.equal(url.searchParams.get("q"), "git client language:c++ stars:>=100 pushed:>=2027-01-01 license:gpl-3.0 fork:true archived:false");
  assert.equal(url.searchParams.get("s"), "stars");
  assert.equal(url.searchParams.get("o"), "desc");
  assert.equal(searchWords(searchTerms(url.href)), "git client");
});

test("sans filtre rien n'est ajouté ; on peut chercher avec des filtres seuls", () => {
  assert.deepEqual(filterQualifiers(NO_FILTERS), []);
  assert.equal(searchAddress("git", NO_FILTERS), "https://github.com/search?q=git&type=repositories");
  const only = searchAddress("  ", { ...NO_FILTERS, language: "C#" });
  assert.equal(only, "https://github.com/search?q=language%3Ac%23&type=repositories");
  assert.equal(searchWords(searchTerms(only)), "");
  // Une adresse collée reste telle quelle, quels que soient les filtres.
  assert.equal(searchAddress("https://github.com/a/b", { ...NO_FILTERS, stars: 10 }), "https://github.com/a/b");
  // Aucun langage proposé ne contient d'espace (il faudrait des guillemets).
  assert.ok(LANGUAGES.every((l) => !/\s/.test(l)));
});
