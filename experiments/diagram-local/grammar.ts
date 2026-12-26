// The diagram answer as a GBNF grammar: same JSON as architectureOutputSchema, but with no
// spaces between tokens, the schema's own length limits, and ids the parser accepts.
const q = (text: string) => JSON.stringify(text);

export function diagramGrammar(paths?: string[]): string {
  const path = paths
    ? `"\\"" (${paths.map(q).join(" | ")}) "\\""`
    : `"\\"" [^"\\\\\\n]{1,200} "\\""`;
  return [
    `root ::= ${q('{"explanation":"')} char{40,900} ${q('","graph":{"groups":[')} (group ("," group){0,9})? ${q('],"nodes":[')} node ("," node){0,33} ${q('],"edges":[')} (edge ("," edge){0,47})? ${q("]}}")}`,
    `group ::= ${q('{"id":"')} id ${q('","label":"')} label ${q('"}')}`,
    `node ::= ${q('{"id":"')} id ${q('","label":"')} label ${q('","groupId":')} (ref | "null") ${q(',"path":')} (path | "null") ${q(',"shape":')} shape "}"`,
    `edge ::= ${q('{"from":"')} id ${q('","to":"')} id ${q('","label":"')} label ${q('","style":')} style ${q(',"evidencePath":')} (path | "null") "}"`,
    `ref ::= "\\"" id "\\""`,
    `id ::= [a-z] [a-z0-9_]{0,40}`,
    `label ::= [^"\\\\\\n]{1,72}`,
    `char ::= [^"\\\\\\n] | "\\\\" ["\\\\/n]`,
    `shape ::= ${["box", "database", "queue", "document", "circle", "hexagon"].map((s) => q(`"${s}"`)).join(" | ")}`,
    `style ::= ${q('"solid"')} | ${q('"dashed"')}`,
    `path ::= ${path}`,
  ].join("\n");
}
