// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { formatZoneQuote, readZoneQuote } from "./zone-quote.js";

test("formatZoneQuote and readZoneQuote round-trip with browser source and reply", () => {
  const formatted = formatZoneQuote({
    source: "navegador",
    label: "Panel de control",
    detail: "https://example.com/dashboard",
    rect: { x: 0.14, y: 0.33, w: 0.25, h: 0.33 },
    reply: "¿Qué significa este gráfico?",
  });

  assert.equal(
    formatted,
    "Sobre una zona del navegador «Panel de control» (https://example.com/dashboard) [x .14–.39, y .33–.66]:\n\n**Respuesta a la cita**\n\n¿Qué significa este gráfico?",
  );

  const lines = formatted.split("\n");
  const parsed = readZoneQuote(lines, 0);
  assert.ok(parsed);
  assert.equal(parsed.last, 0);
  assert.deepEqual(parsed.ref, {
    source: "navegador",
    label: "Panel de control",
    detail: "https://example.com/dashboard",
    rect: { x: 0.14, y: 0.33, w: 0.25, h: 0.33 },
  });
});

test("formatZoneQuote handles generic sources without detail and clamps coordinates", () => {
  const pdf = { source: "PDF", label: "Memoria anual" };
  const formatted = formatZoneQuote({ ...pdf, rect: { x: 0, y: 0.5, w: 1, h: 0.5 } });
  assert.equal(formatZoneQuote({ ...pdf, rect: { x: -0.1, y: 0.5, w: 1.1, h: 0.6 } }), formatted);

  assert.equal(
    formatted,
    "Sobre una zona de PDF «Memoria anual» [x .00–1.00, y .50–1.00]:",
  );

  const parsed = readZoneQuote(formatted.split("\n"), 0);
  assert.ok(parsed);
  assert.deepEqual(parsed.ref, {
    source: "PDF",
    label: "Memoria anual",
    detail: undefined,
    rect: { x: 0, y: 0.5, w: 1, h: 0.5 },
  });
});

test("formatZoneQuote sanitizes guillemets and closing parens", () => {
  const formatted = formatZoneQuote({
    source: "navegador",
    label: "Guía «rápida»",
    detail: "https://example.com/a(1)",
    rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
  });
  const parsed = readZoneQuote(formatted.split("\n"), 0);
  assert.ok(parsed);
  assert.equal(parsed.ref.label, "Guía «rápida›");
  assert.equal(parsed.ref.detail, "https://example.com/a(1）");
});

test("readZoneQuote returns undefined for non-zone lines", () => {
  assert.equal(readZoneQuote(["Hola mundo"], 0), undefined);
  assert.equal(readZoneQuote(["Sobre el artefacto «Doc» (id: abc):"], 0), undefined);
  assert.equal(readZoneQuote(["Sobre una zona del navegador «Sin coords»:"], 0), undefined);
});
