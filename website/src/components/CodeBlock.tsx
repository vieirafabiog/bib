import { useState } from 'react';

interface CodeBlockProps {
  code: string;
  label?: string;
  attachedTop?: boolean;
}

export function CodeBlock({ code, label, attachedTop }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code.trim()).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className={`code-block ${attachedTop ? 'attached-top' : ''}`}>
      <div className="code-block-header">
        <span>{label ?? 'code'}</span>
        <button type="button" className="code-copy-btn" onClick={handleCopy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>{code.trim()}</code>
      </pre>
    </div>
  );
}
