{
  lib,
  stdenvNoCC,
  makeBinaryWrapper,
  t3code-unwrapped,
  cloudflared ? null,
  providerPackages ? [ ],
}:
let
  providerBinPath = lib.makeBinPath providerPackages;
  pathPrefixFlag = lib.optionalString (
    providerBinPath != ""
  ) "--prefix PATH : ${lib.escapeShellArg providerBinPath}";
  # The desktop app passes its environment to the server it starts.
  telemetryFlag = "--set-default T3CODE_TELEMETRY_ENABLED false";
  cloudflaredFlag = lib.optionalString (
    cloudflared != null
  ) "--set-default T3CODE_CLOUDFLARED_PATH ${lib.escapeShellArg (lib.getExe cloudflared)}";
  # Without this the desktop app falls back to process.execPath (bare electron)
  # for `Exec=` in the t3code:// URL handler entry it writes on Linux.
  launcherPathFlag = lib.optionalString stdenvNoCC.hostPlatform.isLinux ''--set-default T3CODE_DESKTOP_LAUNCHER_PATH "$desktop/bin/t3code-desktop"'';
in
stdenvNoCC.mkDerivation {
  pname = "t3code";
  inherit (t3code-unwrapped) version;

  outputs = [
    "out"
    "desktop"
  ];

  dontUnpack = true;
  strictDeps = true;

  nativeBuildInputs = [ makeBinaryWrapper ];

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/bin" "$desktop/bin"

    makeWrapper ${t3code-unwrapped}/bin/t3 "$out/bin/t3" \
      ${pathPrefixFlag} \
      ${telemetryFlag} \
      ${cloudflaredFlag}
    cp -rs --no-preserve=mode ${t3code-unwrapped}/share "$out/share"

    ${lib.optionalString stdenvNoCC.hostPlatform.isLinux ''
      makeWrapper ${t3code-unwrapped.desktop}/bin/t3code-desktop \
        "$desktop/bin/t3code-desktop" \
        ${pathPrefixFlag} \
        ${telemetryFlag} \
        ${cloudflaredFlag} \
        ${launcherPathFlag} \
        --inherit-argv0
      cp -rs --no-preserve=mode ${t3code-unwrapped.desktop}/share "$desktop/share"
    ''}

    ${lib.optionalString stdenvNoCC.hostPlatform.isDarwin ''
      sourceApp=${lib.escapeShellArg "${t3code-unwrapped.desktop}/Applications/${t3code-unwrapped.appName}.app"}
      targetApp="$desktop/Applications/${t3code-unwrapped.appName}.app"
      mkdir -p "$targetApp/Contents/"{MacOS,Resources}
      cp --no-preserve=mode "$sourceApp/Contents/Info.plist" "$targetApp/Contents/Info.plist"
      if [[ -f "$sourceApp/Contents/PkgInfo" ]]; then
        cp --no-preserve=mode "$sourceApp/Contents/PkgInfo" "$targetApp/Contents/PkgInfo"
      fi
      # The launcher always executes Electron in this bundle, even after Home
      # Manager copies it. Electron traps on startup if Frameworks resolves into
      # a different app bundle.
      cp -a "$sourceApp/Contents/Frameworks" "$targetApp/Contents/Frameworks"
      shopt -s nullglob
      helpers=("$targetApp/Contents/Frameworks"/*.app/Contents/MacOS/*)
      (( ''${#helpers[@]} > 0 ))
      for helper in "''${helpers[@]}"; do
        test -x "$helper"
      done
      for item in "$sourceApp/Contents/Resources"/*; do
        name=$(basename "$item")
        if [[ "$name" == "icon.icns" ]]; then
          cp --no-preserve=mode "$item" "$targetApp/Contents/Resources/$name"
        else
          ln -s "$(realpath "$item")" "$targetApp/Contents/Resources/$name"
        fi
      done
      shopt -u nullglob
      install -Dm755 "$sourceApp/Contents/MacOS/${t3code-unwrapped.appName}" \
        "$targetApp/Contents/MacOS/.${t3code-unwrapped.appName}-wrapped"
      makeWrapper "$targetApp/Contents/MacOS/.${t3code-unwrapped.appName}-wrapped" \
        "$targetApp/Contents/MacOS/${t3code-unwrapped.appName}" \
        ${pathPrefixFlag} \
        ${telemetryFlag} \
        ${cloudflaredFlag} \
        --inherit-argv0
      makeWrapper "$targetApp/Contents/MacOS/${t3code-unwrapped.appName}" \
        "$desktop/bin/t3code-desktop"
    ''}

    runHook postInstall
  '';

  passthru = {
    inherit cloudflared providerPackages;
    inherit (t3code-unwrapped)
      hyprlandSnapShot
      kdeSnapShot
      pnpmDeps
      resourceMonitor
      ;
    unwrapped = t3code-unwrapped;
  };

  meta = t3code-unwrapped.meta // {
    description = "Control surface for coding agents (personal fork)";
  };
}
