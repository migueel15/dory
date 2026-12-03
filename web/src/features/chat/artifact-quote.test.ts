// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { formatArtifactQuote, readArtifactQuote } from "./artifact-quote.js";

test("formatArtifactQuote and readArtifactQuote round-trip with reply", () => {
  const formatted = formatArtifactQuote({
    id: "7181d863-54e1-42ac-a822-ecd6f0a5fe3f",
    title: "Portátil LG Ultra",
    quote: "Pantalla: 15,6 pulgadas.\nProcesador: Intel Core i5.",
    reply: "Ponlo numerado en vez de con puntos",
  });

  assert.match(formatted, /^Sobre el artefacto «Portátil LG Ultra» \(id: 7181d863-54e1-42ac-a822-ecd6f0a5fe3f\):/);
  assert.match(formatted, /\*\*Respuesta a la cita\*\*\n\nPonlo numerado en vez de con puntos$/);

  const lines = formatted.split("\n");
  const parsed = readArtifactQuote(lines, 0);
  assert.ok(parsed);
  assert.deepEqual(parsed.ref, {
    id: "7181d863-54e1-42ac-a822-ecd6f0a5fe3f",
    title: "Portátil LG Ultra",
    quote: "Pantalla: 15,6 pulgadas.\nProcesador: Intel Core i5.",
  });
  const trailing = lines.slice(parsed.last + 1).join("\n").trim();
  assert.equal(trailing, "**Respuesta a la cita**\n\nPonlo numerado en vez de con puntos");
});

test("formatArtifactQuote sanitizes guillemets and falls back when title is empty", () => {
  const formatted = formatArtifactQuote({
    id: "abc-123",
    title: "   ",
    quote: "Una línea",
  });
  const parsed = readArtifactQuote(formatted.split("\n"), 0);
  assert.ok(parsed);
  assert.equal(parsed.ref.title, "Sin título");
  assert.equal(parsed.ref.quote, "Una línea");

  const withGuillemet = formatArtifactQuote({
    id: "abc-123",
    title: "Nota «importante»",
    quote: "Texto",
  });
  const parsedGuillemet = readArtifactQuote(withGuillemet.split("\n"), 0);
  assert.ok(parsedGuillemet);
  assert.equal(parsedGuillemet.ref.title, "Nota «importante›");
});

test("readArtifactQuote handles multiple quotes in one message", () => {
  const first = formatArtifactQuote({
    id: "11111111-1111-1111-1111-111111111111",
    title: "Doc A",
    quote: "Fragmento 1",
    reply: "Cambiar 1",
  });
  const second = formatArtifactQuote({
    id: "22222222-2222-2222-2222-222222222222",
    title: "Doc B",
    quote: "Fragmento 2",
  });
  const lines = `${first}\n\n${second}\n\nComentario final`.split("\n");

  const p1 = readArtifactQuote(lines, 0);
  assert.ok(p1);
  assert.equal(p1.ref.id, "11111111-1111-1111-1111-111111111111");
  assert.equal(p1.ref.quote, "Fragmento 1");

  const secondStart = lines.findIndex((l) => l.startsWith("Sobre el artefacto «Doc B»"));
  assert.ok(secondStart > p1.last);
  const p2 = readArtifactQuote(lines, secondStart);
  assert.ok(p2);
  assert.equal(p2.ref.id, "22222222-2222-2222-2222-222222222222");
  assert.equal(p2.ref.quote, "Fragmento 2");
  assert.equal(lines.slice(p2.last + 1).join("\n").trim(), "Comentario final");
});

test("readArtifactQuote returns undefined for non-artifact lines", () => {
  assert.equal(readArtifactQuote(["Hola mundo", "> cita"], 0), undefined);
  assert.equal(readArtifactQuote(["Sobre el artefacto «Doc» (id: abc):", "sin cita"], 0), undefined);
});
