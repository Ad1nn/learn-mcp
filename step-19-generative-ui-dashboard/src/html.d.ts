// Vite hands over a file imported with "?raw" as a string: the built widgets and the skills.
declare module "*?raw" {
  const text: string;
  export default text;
}
