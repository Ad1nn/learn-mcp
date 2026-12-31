// Wrangler bundles an imported .html file as a string (its built-in "Text" module rule), and a
// .md file too (the rule in wrangler.jsonc).
declare module "*.md" {
  const markdown: string;
  export default markdown;
}
declare module "*.html" {
  const html: string;
  export default html;
}
