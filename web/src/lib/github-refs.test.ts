// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import { closedQuery, linkifyGithubRefs, parseGithubRef, searchGithubRefs, pullState, refTone } from "./github-refs.js";

const repo = "migueel15/dory";

test("#N enlaza en el repositorio del hilo", () => {
  assert.equal(linkifyGithubRefs("La PR #613, lista.", repo), "La PR [#613](#github-ref/migueel15/dory/613), lista.");
  assert.equal(linkifyGithubRefs("La PR #613", undefined), "La PR #613");
  assert.deepEqual(parseGithubRef("#github-ref/migueel15/dory/613"), { owner: "migueel15", repo: "dory", number: "613" });
});

test("owner/repo#N enlaza sin repositorio", () => {
  assert.equal(linkifyGithubRefs("(pingdotgg/t3code#12)"), "([pingdotgg/t3code#12](#github-ref/pingdotgg/t3code/12))");
});

test("no confunde URLs, colores ni posiciones", () => {
  for (const text of ["https://x.com/a/b#12", "x.com/b#12", "#12ab", "color #fff", "# Título", "opción #1", "a#12", "&#39;"]) {
    assert.equal(linkifyGithubRefs(text, repo), text);
  }
  assert.ok(linkifyGithubRefs("cierra #7", repo, (_, n) => n === 7).includes("(#github-ref/migueel15/dory/7)"));
});

test("busca por número o por las palabras del título", () => {
  const items = [{ repo, number: 613, title: "Referencias con su icono", pull: true, url: "" }, { repo, number: 592, title: "Ajustes de la sesión", pull: false, url: "" }];
  assert.deepEqual(searchGithubRefs(items, "61").map((i) => i.number), [613]);
  assert.deepEqual(searchGithubRefs(items, "ajustes sesion").map((i) => i.number), [592]);
  assert.deepEqual(searchGithubRefs(items, "ajustes icono"), []);
});

test("pide las cerradas por número exacto o por palabras", () => {
  assert.equal(closedQuery("610"), "#610");
  assert.equal(closedQuery("selector de modelos"), "selector de modelos");
  for (const q of ["", "se", "una frase que ya no busca nada"]) assert.equal(closedQuery(q), "");
});

test("el color de una referencia sale de su estado", () => {
  assert.equal(refTone(true, pullState({ draft: false, mergeable: "MERGEABLE" })), "open");
  assert.equal(refTone(true, pullState({ draft: true, mergeable: "MERGEABLE" })), "muted");
  assert.equal(refTone(true, pullState({ draft: true, mergeable: "CONFLICTING" })), "alert");
  assert.equal(refTone(true, "merged"), "done");
  assert.equal(refTone(true, "closed"), "alert");
  assert.equal(refTone(false, "open"), "open");
  assert.equal(refTone(false, "closed"), "done");
  assert.equal(refTone(false, "not_planned"), "muted");
  assert.equal(refTone(false), "github");
});
