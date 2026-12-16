import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const here = path.dirname(fileURLToPath(import.meta.url));

// The built page goes to src/page.html, with the licences of the packages inside it next to it.
const publish = (): Plugin => {
  const packages = new Set<string>(["@fontsource-variable/geist", "tailwindcss", "tw-animate-css"]);
  return {
    name: "publish",
    moduleParsed({ id }) {
      const found = id.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/);
      if (found) packages.add(found[1]);
    },
    closeBundle() {
      const texts = [...packages].sort().map(name => {
        const dir = path.join(here, "node_modules", name);
        const { version, license } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
        const file = fs.readdirSync(dir).find(f => /^licen[cs]e/i.test(f));
        return `${name} ${version} (${license})\n\n${file ? fs.readFileSync(path.join(dir, file), "utf8").trim() : "No licence file in the package."}`;
      });
      fs.writeFileSync(path.join(here, "../src/page.licenses.txt"), `src/page.html is built from ui/ and contains these packages.\n\n${texts.join(`\n\n${"-".repeat(72)}\n\n`)}\n`);
      fs.copyFileSync(path.join(here, "dist/index.html"), path.join(here, "../src/page.html"));
    },
  };
};

export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile(), publish()],
  resolve: { alias: { "@": path.join(here, "src") } },
});
