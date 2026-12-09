{
  description = "Personal fork of T3 Code with Nix packaging";

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixpkgs-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
      mkPackages =
        pkgs:
        let
          pnpm = pkgs.callPackage ./nix/pnpm.nix { };
          t3code-cloudflared = pkgs.callPackage ./nix/cloudflared.nix { };
          t3code-material-icons = pkgs.callPackage ./nix/material-icons.nix { };
          t3code-unwrapped = pkgs.callPackage ./nix/unwrapped.nix {
            inherit pnpm t3code-material-icons;
          };
          t3code = pkgs.callPackage ./nix/package.nix {
            inherit t3code-unwrapped;
            cloudflared = t3code-cloudflared;
          };
          t3code-desktop = pkgs.callPackage ./nix/desktop.nix {
            inherit t3code;
          };
        in
        {
          inherit
            t3code-cloudflared
            t3code-material-icons
            t3code-unwrapped
            t3code
            t3code-desktop
            ;
          default = t3code-desktop;
        };
    in
    {
      overlays.default = _final: prev: mkPackages prev;

      packages = forAllSystems (system: mkPackages nixpkgs.legacyPackages.${system});

      devShells = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          packages = self.packages.${system};
          playwrightBrowsers = pkgs.playwright-driver.browsers.override {
            withFirefox = false;
            withWebkit = false;
          };
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_26
              (pkgs.callPackage ./nix/pnpm.nix { })
              pkgs.cargo
              pkgs.rustc
              pkgs.python3
            ]
            ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.pkg-config
              pkgs.libsecret
            ];

            T3CODE_MATERIAL_ICONS = "${packages.t3code-material-icons}/share/t3code-material-icons";
            T3CODE_PLAYWRIGHT_BROWSERS = "${playwrightBrowsers}";
            PLAYWRIGHT_BROWSERS_PATH = "${playwrightBrowsers}";
            PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
            PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";

            shellHook = ''
              if [[ -d apps/web/src && ! -f apps/web/src/material-icon-manifest.json ]]; then
                mkdir -p apps/web/public/material-icons
                cp -r "$T3CODE_MATERIAL_ICONS/icons/." apps/web/public/material-icons/
                cp "$T3CODE_MATERIAL_ICONS/manifest.json" apps/web/src/material-icon-manifest.json
              fi

              # Alias Nix-packaged Playwright browsers when workspace playwright-core asks for a newer revision.
              _pw_browsers_json="$(ls -1 node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/browsers.json apps/web/node_modules/playwright-core/browsers.json 2>/dev/null | head -n 1 || true)"
              if [[ -n "$_pw_browsers_json" && -d "$T3CODE_PLAYWRIGHT_BROWSERS" ]]; then
                _pw_dir="$PWD/.t3/playwright-browsers"
                if _pw_resolved="$(node -e '
                  const fs = require("fs");
                  const path = require("path");
                  const srcDir = process.argv[1];
                  const jsonPath = process.argv[2];
                  const outDir = process.argv[3];
                  const { browsers } = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
                  const entries = fs.readdirSync(srcDir);
                  const prefixes = ["chromium", "chromium_headless_shell", "ffmpeg"];
                  const findSrc = (prefix) => entries.find((e) => e.startsWith(prefix + "-"));
                  const links = [];
                  for (const b of browsers) {
                    const prefix = b.name.replaceAll("-", "_");
                    if (!prefixes.includes(prefix)) continue;
                    const expected = prefix + "-" + b.revision;
                    if (entries.includes(expected)) continue;
                    const actual = findSrc(prefix);
                    if (actual) links.push([expected, path.join(srcDir, actual)]);
                  }
                  if (links.length === 0) {
                    process.stdout.write(srcDir);
                    process.exit(0);
                  }
                  fs.rmSync(outDir, { recursive: true, force: true });
                  fs.mkdirSync(outDir, { recursive: true });
                  for (const entry of entries) {
                    fs.symlinkSync(path.join(srcDir, entry), path.join(outDir, entry));
                  }
                  for (const [name, target] of links) {
                    fs.symlinkSync(target, path.join(outDir, name));
                  }
                  process.stdout.write(outDir);
                ' "$T3CODE_PLAYWRIGHT_BROWSERS" "$_pw_browsers_json" "$_pw_dir")"; then
                  export PLAYWRIGHT_BROWSERS_PATH="$_pw_resolved"
                fi
              fi
              unset _pw_browsers_json _pw_dir _pw_resolved
            '';
          };
        }
      );
    };
}
