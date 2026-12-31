// Highlight only known lexical tokens. All content stays escaped React text.
export function highlight(text: string, language: string) {
  if (language === "text") return [{ value: text, tone: "" }];
  const tokens = language === "blood"
    ? /(\/\/[^\n]*|r#"[^\n]*?"#|"(?:\\.|[^"\\])*"|\b(?:priv|pub|let|test|fn|if|else|match|return|assert|provide|needs|fails|try|move|struct|enum|impl|defer|mut|for|true|false)\b)/g
    : /(^#.*$|\b(?:blood|curl|npm|node|bash|git|clang|unset|cd|for|done)\b)/gm;
  return text.split(tokens).map((value, i) => ({
    value, tone: i % 2 === 0 ? "" : /^(?:#|\/\/)/.test(value) ? "comment" : /^(?:r#)?"/.test(value) ? "string" : "keyword",
  }));
}
