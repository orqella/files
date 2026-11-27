import { build } from "esbuild";

await build({
  entryPoints: ["ui/src/main.jsx"],
  bundle: true,
  format: "esm",
  target: ["es2020"],
  outfile: "ui/app.js",
  jsx: "automatic",
  minify: true,
  sourcemap: false,
  legalComments: "none",
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  loader: {
    ".js": "jsx",
  },
});

console.log("built ui/app.js");
