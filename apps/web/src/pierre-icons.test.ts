import { assert, describe, it } from "vite-plus/test";

import { getT3PierreIcons } from "./pierre-icons";

describe("Pierre file icons", () => {
  it("ships every custom icon referenced by the extended resolver", () => {
    for (const mode of ["light", "dark"] as const) {
      const icons = getT3PierreIcons(mode);
      for (const mapping of [
        icons.byFileName,
        icons.byFileExtension,
        icons.byFolderName,
        icons.byFolderNameExpanded,
      ]) {
        for (const icon of Object.values(mapping ?? {})) {
          if (typeof icon === "object" && "src" in icon) {
            assert.match(String(icon.src), /\/material-icons\/.+\.svg$/);
          } else {
            const name = typeof icon === "string" ? icon : icon.name;
            if (name.startsWith("t3-")) assert.include(icons.spriteSheet ?? "", `id="${name}"`);
          }
        }
      }
    }
  });
});
