// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeHtmlImages } from "./markdown-images.js";

test("convierte etiquetas <img> de GitHub en imágenes Markdown", () => {
  const input = [
    "En proyectos:",
    '<img width="1155" height="745" alt="image" src="https://github.com/user-attachments/assets/8a54dbe5-3d77-4b44-973c-bdc5409bc4c9" />',
    'Propongo añadir "Abrir carpeta".',
  ].join("\n\n");
  assert.equal(
    normalizeHtmlImages(input),
    [
      "En proyectos:",
      "![image](https://github.com/user-attachments/assets/8a54dbe5-3d77-4b44-973c-bdc5409bc4c9)",
      'Propongo añadir "Abrir carpeta".',
    ].join("\n\n"),
  );
});

test("soporta comillas simples, sin alt, sin barra de cierre y entidades en src", () => {
  assert.equal(
    normalizeHtmlImages("<img src='https://example.com/a.png?w=1&amp;h=2'>"),
    "![](https://example.com/a.png?w=1&h=2)",
  );
  assert.equal(
    normalizeHtmlImages('<IMG alt="captura [1]" src="https://example.com/img (1).png" />'),
    "![captura \\[1\\]](<https://example.com/img (1).png>)",
  );
});

test("convierte imágenes enlazadas con <a> y envueltas en <picture>", () => {
  assert.equal(
    normalizeHtmlImages('<a href="https://dorlab.net"><img src="https://dorlab.net/logo.png" alt="Logo" /></a>'),
    "[![Logo](https://dorlab.net/logo.png)](https://dorlab.net)",
  );
  assert.equal(
    normalizeHtmlImages('<picture><source media="(prefers-color-scheme: dark)" srcset="https://a/dark.png"><img alt="Diagrama" src="https://a/light.png"></picture>'),
    "![Diagrama](https://a/light.png)",
  );
});

test("no transforma código en línea ni bloques de código", () => {
  const inline = 'Usa `<img src="https://example.com/a.png" />` en HTML.';
  assert.equal(normalizeHtmlImages(inline), inline);

  const fenced = '```html\n<img src="https://example.com/a.png" alt="demo" />\n```';
  assert.equal(normalizeHtmlImages(fenced), fenced);
});
