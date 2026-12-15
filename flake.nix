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
        pkgs: final:
        let
          nodejs = pkgs.nodejs_26;
          pnpm = pkgs.callPackage ./nix/pnpm.nix { };
        in
        {
          t3code-cloudflared = pkgs.callPackage ./nix/cloudflared.nix { };
          t3code-material-icons = pkgs.callPackage ./nix/material-icons.nix {
            inherit nodejs;
          };
          t3code-unwrapped = pkgs.callPackage ./nix/unwrapped.nix {
            inherit nodejs pnpm;
            inherit (final) t3code-material-icons;
          };
          t3code = pkgs.callPackage ./nix/package.nix {
            inherit (final) t3code-unwrapped;
            cloudflared = final.t3code-cloudflared;
          };
          t3code-desktop = pkgs.callPackage ./nix/desktop.nix {
            inherit (final) t3code;
          };
        };
    in
    {
      overlays.default = final: _prev: mkPackages final final;

      packages = forAllSystems (
        system:
        let
          ps = nixpkgs.lib.fix (mkPackages nixpkgs.legacyPackages.${system});
        in
        ps // { default = ps.t3code-desktop; }
      );

      devShells = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          packages = self.packages.${system};
          mkDevShell =
            {
              playwrightBrowsers ? null,
            }:
            pkgs.mkShell {
              packages = [
                packages.t3code-unwrapped.nodejs
                packages.t3code-unwrapped.pnpm
                pkgs.cargo
                pkgs.rustc
                pkgs.python3
              ]
              ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
                pkgs.pkg-config
                pkgs.libsecret
              ];

              env = {
                T3CODE_CLOUDFLARED_PATH = pkgs.lib.getExe packages.t3code-cloudflared;
                T3CODE_MATERIAL_ICONS = "${packages.t3code-material-icons}/share/t3code-material-icons";
              }
              // pkgs.lib.optionalAttrs (playwrightBrowsers != null) {
                T3CODE_PLAYWRIGHT_BROWSERS = "${playwrightBrowsers}";
                PLAYWRIGHT_BROWSERS_PATH = "${playwrightBrowsers}";
                PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
                PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
              };

              shellHook = ''
                _t3_root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"

                _t3_icons_stamp="$_t3_root/.t3/material-icons.store-path"
                if [[ -d "$_t3_root/apps/web/src" && -d "$T3CODE_MATERIAL_ICONS" ]]; then
                  _t3_icons_prev=""
                  if [[ -f "$_t3_icons_stamp" ]]; then
                    IFS= read -r _t3_icons_prev <"$_t3_icons_stamp" || true
                  fi
                  if [[ "$_t3_icons_prev" != "$T3CODE_MATERIAL_ICONS" \
                    || ! -f "$_t3_root/apps/web/src/material-icon-manifest.json" \
                    || ! -d "$_t3_root/apps/web/public/material-icons" ]]; then
                    mkdir -p "$_t3_root/.t3" "$_t3_root/apps/web/public"
                    _t3_icons_tmp="$_t3_root/apps/web/public/.material-icons.tmp.$$"
                    rm -rf "$_t3_icons_tmp"
                    cp -R "$T3CODE_MATERIAL_ICONS/icons" "$_t3_icons_tmp"
                    chmod -R u+w "$_t3_icons_tmp"
                    if [[ -e "$_t3_root/apps/web/public/material-icons" ]]; then
                      chmod -R u+w "$_t3_root/apps/web/public/material-icons" 2>/dev/null || true
                      rm -rf "$_t3_root/apps/web/public/material-icons"
                    fi
                    mv "$_t3_icons_tmp" "$_t3_root/apps/web/public/material-icons"
                    rm -f "$_t3_root/apps/web/src/material-icon-manifest.json"
                    cp "$T3CODE_MATERIAL_ICONS/manifest.json" "$_t3_root/apps/web/src/material-icon-manifest.json"
                    chmod u+w "$_t3_root/apps/web/src/material-icon-manifest.json"
                    printf '%s\n' "$T3CODE_MATERIAL_ICONS" >"$_t3_icons_stamp.tmp.$$"
                    mv "$_t3_icons_stamp.tmp.$$" "$_t3_icons_stamp"
                  fi
                fi
                unset _t3_icons_stamp _t3_icons_prev _t3_icons_tmp
              ''
              + pkgs.lib.optionalString (playwrightBrowsers != null) ''
                _t3_pw_json=""
                _t3_pw_web_dir=""
                _t3_pw_web_json=""
                if [[ -d "$_t3_root/apps/web/node_modules/playwright" ]]; then
                  _t3_pw_web_dir="$(cd "$_t3_root/apps/web/node_modules/playwright" && pwd -P)"
                  _t3_pw_web_json="$(dirname "$_t3_pw_web_dir")/playwright-core/browsers.json"
                fi
                for _t3_pw_candidate in \
                  "$_t3_root/apps/web/node_modules/playwright-core/browsers.json" \
                  "$_t3_pw_web_json" \
                  "$_t3_root/apps/desktop/node_modules/playwright-core/browsers.json" \
                  "$_t3_root/node_modules/playwright-core/browsers.json" \
                  "$_t3_root"/node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/browsers.json; do
                  if [[ -n "$_t3_pw_candidate" && -f "$_t3_pw_candidate" ]]; then
                    _t3_pw_json="$_t3_pw_candidate"
                    break
                  fi
                done

                if [[ -n "$_t3_pw_json" && -d "$T3CODE_PLAYWRIGHT_BROWSERS" ]]; then
                  _t3_pw_real="$(cd "$(dirname "$_t3_pw_json")" && pwd -P)/$(basename "$_t3_pw_json")"
                  _t3_pw_dir="$_t3_root/.t3/playwright-browsers"
                  _t3_pw_stamp="$_t3_root/.t3/playwright-browsers.stamp"
                  _t3_pw_key="$T3CODE_PLAYWRIGHT_BROWSERS|$_t3_pw_real"
                  _t3_pw_stamp_key=""
                  _t3_pw_cached_path=""
                  if [[ -f "$_t3_pw_stamp" ]]; then
                    {
                      IFS= read -r _t3_pw_stamp_key || true
                      IFS= read -r _t3_pw_cached_path || true
                    } <"$_t3_pw_stamp"
                  fi
                  if [[ "$_t3_pw_stamp_key" == "$_t3_pw_key" \
                    && -n "$_t3_pw_cached_path" \
                    && -d "$_t3_pw_cached_path" \
                    && ! "$_t3_pw_json" -nt "$_t3_pw_stamp" ]]; then
                    export PLAYWRIGHT_BROWSERS_PATH="$_t3_pw_cached_path"
                  elif _t3_pw_resolved="$(node ${./nix/setup-playwright-browsers.mjs} \
                    "$T3CODE_PLAYWRIGHT_BROWSERS" \
                    "$_t3_pw_json" \
                    "$_t3_pw_dir" \
                    "$_t3_pw_stamp" \
                    "$_t3_pw_key")"; then
                    export PLAYWRIGHT_BROWSERS_PATH="$_t3_pw_resolved"
                  fi
                fi
                unset _t3_pw_json _t3_pw_web_dir _t3_pw_web_json _t3_pw_candidate _t3_pw_real _t3_pw_dir _t3_pw_stamp _t3_pw_key _t3_pw_stamp_key _t3_pw_cached_path _t3_pw_resolved
              ''
              + ''
                unset _t3_root
              '';
            };
        in
        {
          default = mkDevShell {
            playwrightBrowsers = pkgs.playwright-driver.browsers.override {
              withChromium = false;
              withFirefox = false;
              withWebkit = false;
              withFfmpeg = false;
            };
          };
          browser = mkDevShell {
            playwrightBrowsers = pkgs.playwright-driver.browsers.override {
              withFirefox = false;
              withWebkit = false;
            };
          };
          minimal = mkDevShell { };
        }
      );

      formatter = forAllSystems (
        system:
        nixpkgs.legacyPackages.${system}.nixfmt-tree.override {
          settings.global.excludes = [ ".repos/**" ];
        }
      );
    };
}
