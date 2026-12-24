// Wrangler bundles an imported .html file as a string (its built-in "Text" module rule).
declare module "*.html" {
  const html: string;
  export default html;
}
