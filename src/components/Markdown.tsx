"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Renders agent replies (which are markdown) inside chat bubbles. Kept compact:
// headings are tamed (the bubble is small, h1/h2 would dominate), paragraphs
// stay tight, and links inherit the global <a> styling from globals.css.
export function Markdown({ children }: { children: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => <strong style={{ fontSize: "1.05rem" }}>{children}</strong>,
          h2: ({ children }) => <strong style={{ fontSize: "1.05rem" }}>{children}</strong>,
          h3: ({ children }) => <strong>{children}</strong>,
          ul: ({ children }) => <ul style={{ paddingLeft: "1.25rem" }}>{children}</ul>,
          ol: ({ children }) => <ol style={{ paddingLeft: "1.25rem" }}>{children}</ol>,
          a: ({ children, href }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          code: ({ children }) => (
            <code
              style={{
                background: "oklch(0.55 0.01 100 / 0.12)",
                padding: "0.1em 0.35em",
                borderRadius: 4,
                fontSize: "0.875em",
              }}
            >
              {children}
            </code>
          ),
          pre: ({ children }) => (
            <pre
              style={{
                background: "oklch(0.55 0.01 100 / 0.1)",
                padding: "0.6rem 0.75rem",
                borderRadius: 8,
                overflowX: "auto",
                margin: "0.4rem 0",
                fontSize: "0.85rem",
              }}
            >
              {children}
            </pre>
          ),
          blockquote: ({ children }) => (
            <blockquote
              style={{
                borderLeft: "3px solid var(--border)",
                margin: "0.4rem 0",
                paddingLeft: "0.75rem",
                color: "var(--muted)",
              }}
            >
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            <div style={{ overflowX: "auto", margin: "0.4rem 0" }}>
              <table
                style={{
                  borderCollapse: "collapse",
                  fontSize: "0.85rem",
                  width: "100%",
                }}
              >
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th style={{ border: "1px solid var(--border)", padding: "0.25rem 0.5rem", textAlign: "left" }}>
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td style={{ border: "1px solid var(--border)", padding: "0.25rem 0.5rem" }}>{children}</td>
          ),
          hr: () => (
            <hr style={{ border: "none", borderTop: "1px solid var(--border)", margin: "0.5rem 0" }} />
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
