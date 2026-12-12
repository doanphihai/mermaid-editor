/// A lightweight Mermaid language definition for CodeMirror 6.
///
/// Intent: keep syntax highlighting dependency-free (no lezer grammar pkg)
/// while covering the constructs that matter: diagram headers, node/edge
/// arrows, quoted strings and %% comments.
import { StreamLanguage, type StreamParser } from "@codemirror/language";

const keywords = new Set([
  "flowchart", "graph", "sequencediagram", "classdiagram", "statediagram",
  "statemachine", "erd", "journey", "gantt", "pie", "mindmap", "timeline",
  "sankey", "xychart", "block", "packet", "kanban", "quasmindmap",
  "subgraph", "end", "participant", "actor", "note", "title", "accTitle",
  "accDescr", "direction", "click", "style", "class", "classDef", "linkStyle",
]);

const parser: StreamParser<string> = {
  token(stream, _state) {
    if (stream.sol() && stream.match(/^%%.*/)) return "comment";
    if (stream.eatSpace()) return null;
    if (stream.match(/^(->>|-->|---|-\.->|==>|==|~~~|-\)|\(\)|\[\]|\(\(\)\>)/))
      return "keyword";
    if (stream.match(/^".*?"/)) return "string";
    const word = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (word) {
      const w = (word as RegExpMatchArray)[0].toLowerCase();
      return keywords.has(w) ? "keyword" : "variableName";
    }
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "%%" } },
};

export const mermaidLanguage = StreamLanguage.define(parser);