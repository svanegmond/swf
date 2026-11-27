import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown.tsx";

const render = (source: string) => renderToStaticMarkup(createElement(Markdown, { source }));

describe("Markdown links", () => {
  it("links a bare URL and leaves trailing punctuation outside it", () => {
    expect(render("See https://www.google.com/search?q=a-1.")).toBe(
      '<div class="md"><p>See <a href="https://www.google.com/search?q=a-1" target="_blank" rel="noreferrer">https://www.google.com/search?q=a-1</a>.</p></div>',
    );
  });

  it("leaves a closing paren outside a bare URL", () => {
    expect(render("(https://x.y) See https://x.y/foo).")).toBe(
      '<div class="md"><p>(<a href="https://x.y" target="_blank" rel="noreferrer">https://x.y</a>) See <a href="https://x.y/foo" target="_blank" rel="noreferrer">https://x.y/foo</a>).</p></div>',
    );
  });

  it("renders Markdown and page links as before", () => {
    expect(render("[text](https://x.y) and [page](#pages/research)")).toBe(
      '<div class="md"><p><a href="https://x.y" target="_blank" rel="noreferrer">text</a> and <a href="#pages/research" rel="noreferrer">page</a></p></div>',
    );
  });

  it("leaves URLs inside code spans unlinked", () => {
    expect(render("Run `curl https://code.test` first")).toBe('<div class="md"><p>Run <code>curl https://code.test</code> first</p></div>');
  });

  it("does not link other schemes", () => {
    expect(render("ftp://files.test and javascript:alert(1)")).toBe('<div class="md"><p>ftp://files.test and javascript:alert(1)</p></div>');
  });
});

describe("Markdown math", () => {
  it("renders \\( \\) as MathML instead of raw delimiters", () => {
    const html = render("so \\(x=1\\) and \\(y=x+2=1+2=3\\)");
    expect(html).toContain("<math");
    expect(html).not.toContain("\\(");
    expect(html).not.toContain("\\)");
  });
});
