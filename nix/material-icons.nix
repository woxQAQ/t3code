{
  lib,
  stdenvNoCC,
  fetchurl,
  nodejs_26,
  versionInfo ? import ./version.nix,
}:
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "t3code-material-icons";
  inherit (versionInfo.materialIcons) version;

  src = fetchurl {
    url = "https://registry.npmjs.org/material-icon-theme/-/material-icon-theme-${finalAttrs.version}.tgz";
    inherit (versionInfo.materialIcons) hash;
  };

  nativeBuildInputs = [ nodejs_26 ];

  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    shareDir="$out/share/t3code-material-icons"
    mkdir -p "$shareDir/icons"
    cp -a icons/. "$shareDir/icons/"
    install -Dm444 ${../fork/material-icons/nushell.svg} "$shareDir/icons/nushell.svg"
    install -Dm444 LICENSE "$out/share/licenses/t3code-material-icons/LICENSE"

    node ${../fork/material-icons/build-manifest.mjs} \
      dist/material-icons.json \
      "$shareDir/icons" \
      "$shareDir/manifest.json"

    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    shareDir="$out/share/t3code-material-icons"
    test -f "$shareDir/icons/nix.svg"
    test -f "$shareDir/icons/nushell.svg"
    test -f "$shareDir/icons/folder.svg"
    test -f "$shareDir/icons/folder-open.svg"
    node -e '
      const m = require(process.argv[1]);
      if (m.fileExtensions.nix !== "nix") throw new Error("nix icon missing");
      if (m.fileExtensions.nu !== "nushell") throw new Error("nu icon missing");
      if (m.defaultFolder !== "folder" || m.defaultFolderExpanded !== "folder-open") {
        throw new Error("default folder icons missing");
      }
    ' "$shareDir/manifest.json"
    runHook postInstallCheck
  '';

  meta = {
    description = "Material Design file and folder icon assets for T3 Code (with Nix and Nushell support)";
    homepage = "https://github.com/material-extensions/vscode-material-icon-theme";
    license = lib.licenses.mit;
    platforms = lib.platforms.all;
  };
})
