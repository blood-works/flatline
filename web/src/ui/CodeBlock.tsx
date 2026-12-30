import "./CodeBlock.css";

export interface CodeBlockProps {
  code: string;
  language?: string;
  label?: string;
}

export function CodeBlock({ code, language, label }: CodeBlockProps) {
  return (
    <figure className="fl-code-wrap">
      {(label || language) && (
        <figcaption className="fl-code-bar">
          <span>{label ?? "snippet"}</span>
          <span className="fl-code-lang">{language ?? "text"}</span>
        </figcaption>
      )}
      <pre className="fl-code-pre">
        <code>{code}</code>
      </pre>
    </figure>
  );
}
