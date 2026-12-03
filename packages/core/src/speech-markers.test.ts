import test from "node:test";
import assert from "node:assert/strict";
import { speechMarkers } from "./speech-markers.js";

test("marcadores falados por idioma; sem tradução própria cai no inglês", () => {
  assert.equal(speechMarkers().table, "(tabela no chat)");
  assert.equal(speechMarkers("es").codeBlock, "(código en el chat)");
  assert.equal(speechMarkers("de").table, "(table in the chat)");
  assert.equal(speechMarkers("en").imageNamed("logo"), "image logo, in the chat");
});
