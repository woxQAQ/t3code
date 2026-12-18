{
  lib,
  stdenv,
  fetchFromGitHub,
  fetchPnpmDeps,
  pnpm,
  pnpmConfigHook,
  pnpmBuildHook,
  nodejs,
  node-gyp,
  pkg-config,
  autoPatchelfHook,
  playwright-driver,
  libsecret,
  libxkbcommon,
  python3,
  cacert,
  electron_44,
  makeBinaryWrapper,
  installShellFiles,
  makeDesktopItem,
  rustPlatform,
  versionCheckHook,
  vulkan-loader,
  apple-sdk_26,
  cctools,
  darwin,
  libicns,
  swift,
  xcbuild,
  t3code-material-icons,
  versionInfo ? import ./version.nix,
}:
let
  pname = "t3code";
  inherit (versionInfo) version;
  upstreamVersion = lib.removePrefix "v" versionInfo.upstreamTag;

  rootPath = ../.;
  excludedTopLevel = [
    ".agents"
    ".claude"
    ".cursor"
    ".devcontainer"
    ".github"
    ".macroscope"
    ".plans"
    ".vscode"
    "AGENTS.md"
    "CLAUDE.md"
    "CONTRIBUTING.md"
    "FORK.md"
    "README.md"
    "SECURITY.md"
    "TRADEMARK.md"
    "docs"
    "flake.lock"
    "flake.nix"
    "nix"
    "result"
  ];

  src = lib.cleanSourceWith {
    src = rootPath;
    filter =
      path: type:
      let
        rel = lib.removePrefix "${toString rootPath}/" (toString path);
        top = builtins.head (lib.splitString "/" rel);
      in
      !(builtins.elem top excludedTopLevel)
      && rel != "scripts/fork"
      && !(lib.hasPrefix "scripts/fork/" rel)
      && lib.cleanSourceFilter path type;
  };

  spdxLicenses = fetchFromGitHub {
    owner = "spdx";
    repo = "license-list-data";
    inherit (versionInfo.spdxLicenses) rev hash;
    sparseCheckout = [ "json/details" ];
  };

  resourceMonitor = rustPlatform.buildRustPackage {
    pname = "t3code-resource-monitor";
    version = upstreamVersion;
    src = ../native/resource-monitor;
    cargoLock.lockFile = ../native/resource-monitor/Cargo.lock;
    checkFlags = [
      # Inspects the test process's own RSS via procfs, 0 on some builders.
      "--skip=tests::loads_details_when_an_existing_process_becomes_selected"
      # Compares against ps, which the darwin sandbox lacks.
      "--skip=mac_process_identities::reports_the_same_process_group_and_start_second_as_ps"
    ];
  };

  hyprlandSnapShot = rustPlatform.buildRustPackage {
    pname = "t3code-hyprland-snap-shot";
    version = upstreamVersion;
    src = ../native/hyprland-snap-shot;
    cargoLock.lockFile = ../native/hyprland-snap-shot/Cargo.lock;
  };

  kdeSnapShot = rustPlatform.buildRustPackage {
    pname = "t3code-kde-snap-shot";
    version = upstreamVersion;
    src = ../native/kde-snap-shot;
    cargoLock.lockFile = ../native/kde-snap-shot/Cargo.lock;
    # Spawns dbus-daemon --session, unavailable in the sandbox.
    checkFlags = [
      "--skip=transport_tests::"
      "--skip=feedback::tests::"
    ];
  };

  appleSpeech =
    if stdenv.hostPlatform.isDarwin then
      stdenv.mkDerivation {
        pname = "t3code-apple-speech";
        version = upstreamVersion;
        src = ../native/apple-speech;

        strictDeps = true;
        __structuredAttrs = true;

        nativeBuildInputs = [
          darwin.autoSignDarwinBinariesHook
          swift
        ];
        buildInputs = [
          apple-sdk_26
        ];

        dontConfigure = true;

        buildPhase = ''
          runHook preBuild
          swiftc \
            -O \
            -swift-version 5 \
            -parse-as-library \
            -target ${stdenv.hostPlatform.darwinArch}-apple-macos26.0 \
            AppleSpeech.swift \
            AppleSpeechEngine.swift \
            -o t3-apple-speech
          runHook postBuild
        '';

        installPhase = ''
          runHook preInstall
          install -Dm755 t3-apple-speech "$out/bin/t3-apple-speech"
          runHook postInstall
        '';
      }
    else
      null;

  platformKeys = {
    x86_64-linux = "linux-x64";
    aarch64-linux = "linux-arm64";
    aarch64-darwin = "darwin-arm64";
  };
  platformKey = platformKeys.${stdenv.hostPlatform.system};

  pnpmWorkspaces = [
    "@t3tools/monorepo"
    "t3..."
    "@t3tools/desktop..."
    "@t3tools/scripts..."
  ];

  appName = "T3 Code (Beta)";
  bundleId = "com.t3tools.t3code";
  desktopIcon =
    if stdenv.hostPlatform.isDarwin then
      "assets/prod/black-macos-1024.png"
    else
      "assets/prod/black-universal-1024.png";

  # Electron's packaged macOS bundle loads Contents/Resources/app/package.json as appRoot.
  appRootPackageJson = builtins.toFile "t3code-app-package.json" (
    builtins.toJSON {
      name = "t3code";
      productName = appName;
      inherit version;
      private = true;
      main = "apps/desktop/dist-electron/boot.cjs";
    }
  );

  desktopItem = makeDesktopItem {
    name = "t3code";
    desktopName = appName;
    comment = "Control surface for coding agents";
    exec = "t3code-desktop %U";
    icon = "t3code";
    categories = [ "Development" ];
    mimeTypes = [ "x-scheme-handler/t3code" ];
    # On Wayland the app_id comes from app.setDesktopName(), which upstream
    # hardcodes to com.t3tools.T3Code.desktop.
    startupWMClass = "com.t3tools.T3Code";
  };
in
stdenv.mkDerivation {
  inherit
    pname
    version
    src
    pnpmWorkspaces
    ;

  outputs = [
    "out"
    "desktop"
  ];

  strictDeps = true;
  __structuredAttrs = true;

  # Public production identifiers, also embedded in upstream release builds.
  env = {
    T3CODE_RELAY_URL = "https://relay.t3.codes";
    T3CODE_CLERK_PUBLISHABLE_KEY = "pk_live_Y2xlcmsudDMuY29kZXMk";
    T3CODE_CLERK_JWT_TEMPLATE = "t3-relay";
    T3CODE_CLERK_CLI_OAUTH_CLIENT_ID = "hzxSgY2cH10sDU2r";
  };

  pnpmDeps = fetchPnpmDeps {
    inherit
      pnpm
      pname
      version
      src
      pnpmWorkspaces
      ;
    fetcherVersion = 4;
    hash = versionInfo.pnpmDepsHash;
    # pnpm leaves an empty clone cache on macOS whose tar entry changes the
    # shared pnpmDeps hash even though the package files match.
    preFixup = ''
      if [ -d "$storePath/v11/dir-clone-cache" ]; then
        rmdir "$storePath/v11/dir-clone-cache"
      fi
    '';
  };

  nativeBuildInputs = [
    cacert
    installShellFiles
    makeBinaryWrapper
    node-gyp
    nodejs
    pnpm
    pnpmBuildHook
    pnpmConfigHook
    python3
  ]
  ++ lib.optionals stdenv.hostPlatform.isLinux [
    autoPatchelfHook
    pkg-config
  ]
  ++ lib.optionals stdenv.hostPlatform.isDarwin [
    cctools.libtool
    darwin.sigtool
    libicns
    xcbuild
  ];

  buildInputs = lib.optionals stdenv.hostPlatform.isLinux [
    # build:desktop compiles native/browser-secret against it
    libsecret
    # for autoPatchelf of prebuilt native modules
    libxkbcommon # xa11y
    stdenv.cc.cc.lib
    vulkan-loader # transcribe-cpp GPU backend
  ];

  postPatch = ''
    mkdir -p apps/web/public/material-icons
    cp -r ${t3code-material-icons}/share/t3code-material-icons/icons/. apps/web/public/material-icons/
    cp ${t3code-material-icons}/share/t3code-material-icons/manifest.json apps/web/src/material-icon-manifest.json

    # Electron runs on an unpacked store tree, so app.isPackaged is false.
    substituteInPlace apps/desktop/src/app/DesktopEnvironment.ts \
      --replace-fail "backendCwd: input.isPackaged ? homeDirectory : appRoot," "backendCwd: homeDirectory,"

    spdxRev=$(sed -n 's/^const SPDX_LICENSE_LIST_REVISION = "\(.*\)";/\1/p' scripts/lib/third-party-licenses.ts)
    if [[ "$spdxRev" != "${spdxLicenses.rev}" ]]; then
      echo "error: upstream pins SPDX license-list-data $spdxRev, update nix/version.nix spdxLicenses" >&2
      exit 1
    fi
    spdxVer=$(sed -n 's/^const SPDX_LICENSE_LIST_VERSION = "\(.*\)";/\1/p' scripts/lib/third-party-licenses.ts)
    mkdir -p .generated/third-party-licenses/spdx
    ln -s ${spdxLicenses}/json/details ".generated/third-party-licenses/spdx/$spdxVer"
  ''
  # On Linux, avoid downloading Chrome for Testing into $T3CODE_HOME where dynamic libs cannot resolve.
  + lib.optionalString stdenv.hostPlatform.isLinux ''
    headlessShell=$(echo ${playwright-driver.components.chromium-headless-shell}/chrome-headless-shell-*/chrome-headless-shell)
    test -x "$headlessShell"
    substituteInPlace apps/server/src/preview/PreviewBrowser.ts \
      --replace-fail \
        'const executable = path.join(installRoot, release.version, executableName);' \
        "const executable = \"$headlessShell\";"
  '';

  preBuild = ''
    export pnpm_config_verify_deps_before_run=false

    node scripts/update-release-package-versions.ts ${version}

    upstream_electron=$(node -p "require('./apps/desktop/package.json').dependencies.electron")
    upstream_major=''${upstream_electron#^}
    upstream_major=''${upstream_major%%.*}
    nix_major=${lib.versions.major electron_44.version}
    if (( upstream_major > nix_major )); then
      echo "error: upstream expects Electron $upstream_electron but nixpkgs provides ${electron_44.version}" >&2
      exit 1
    fi

    export npm_config_nodedir=${nodejs}
    export ELECTRON_SKIP_BINARY_DOWNLOAD=1
    pnpm rebuild --pending "''${pnpmInstallFlags[@]}" \
      --filter '!@t3tools/monorepo'

    node fork/node-modules/apply-all.mjs
  '';

  pnpmBuildScript = "build:desktop";

  # apps/server/scripts/cli.ts copies dev blueprint icons into dist/client;
  # apply production web icons to match upstream release builds.
  postBuild = ''
    node scripts/apply-web-brand-assets.ts production apps/server/dist/client
  '';

  # Dependencies include prebuilt artifacts for foreign systems and statically
  # linked executables, which must not be patched or audited as host binaries.
  # On Darwin, stripping Applications/ would also invalidate ad-hoc code signatures
  # on the copied Electron frameworks and renamed bundle executables.
  dontPatchELF = true;
  dontAutoPatchelf = true;
  dontStrip = stdenv.hostPlatform.isDarwin;
  noAuditTmpdir = true;

  installPhase = ''
    runHook preInstall

    pnpm --filter t3 deploy --prod --offline "$out/libexec/t3code/apps/server"

    mkdir -p "$out/libexec/t3code/apps/server/dist/resource-monitor/${platformKey}"
    install -Dm755 ${resourceMonitor}/bin/t3-resource-monitor \
      "$out/libexec/t3code/apps/server/dist/resource-monitor/${platformKey}/t3-resource-monitor"

    mkdir -p "$out/bin"
    makeWrapper ${lib.getExe nodejs} "$out/bin/t3" \
      --add-flags "$out/libexec/t3code/apps/server/dist/bin.mjs"

    pnpm --filter @t3tools/desktop deploy --prod --offline "$desktop/libexec/t3code/apps/desktop"
    cp -r --no-preserve=mode apps/desktop/dist-electron "$desktop/libexec/t3code/apps/desktop/"
    mkdir -p "$desktop/libexec/t3code/apps/desktop/prod-resources"
    install -Dm444 ${desktopIcon} \
      "$desktop/libexec/t3code/apps/desktop/prod-resources/icon.png"

    ln -s "$out/libexec/t3code/apps/server" "$desktop/libexec/t3code/apps/server"

    mkdir -p "$desktop/libexec/t3code/apps/desktop/prod-resources/resource-monitor"
    ln -s \
      "$out/libexec/t3code/apps/server/dist/resource-monitor/${platformKey}/t3-resource-monitor" \
      "$desktop/libexec/t3code/apps/desktop/prod-resources/resource-monitor/t3-resource-monitor"

    ${lib.optionalString stdenv.hostPlatform.isLinux ''
      install -Dm755 native/browser-secret/build/${stdenv.hostPlatform.node.arch}/t3-browser-secret \
        "$desktop/libexec/t3code/apps/desktop/prod-resources/browser-secret/t3-browser-secret"
      install -Dm755 ${hyprlandSnapShot}/bin/t3-hyprland-snap-shot \
        "$desktop/libexec/t3code/native/hyprland-snap-shot/target/release/t3-hyprland-snap-shot"
      install -Dm755 ${kdeSnapShot}/bin/t3-kde-snap-shot \
        "$desktop/libexec/t3code/native/kde-snap-shot/target/release/t3-kde-snap-shot"
    ''}

    find "$out/libexec/t3code" "$desktop/libexec/t3code" -xtype l -delete

    # Native modules ship prebuilds for every platform, and node-pty also
    # bundles Windows-only ConPTY binaries.
    find "$out/libexec/t3code" "$desktop/libexec/t3code" \
      \( -path '*/prebuilds/*' ! -path '*/prebuilds/*/*' ! -name ${platformKey} \
        -o -path '*/node-pty/third_party' \) \
      -prune -exec rm -r {} +

    mkdir -p "$desktop/bin"
    ${lib.optionalString stdenv.hostPlatform.isLinux ''
      makeWrapper ${lib.getExe electron_44} "$desktop/bin/t3code-desktop" \
        --add-flags "$desktop/libexec/t3code/apps/desktop" \
        --inherit-argv0

      mkdir -p "$desktop/share/icons/hicolor/scalable/apps"
      install -Dm444 ${desktopIcon} "$desktop/share/icons/t3code.png"
      install -Dm444 assets/prod/logo.svg "$desktop/share/icons/hicolor/scalable/apps/t3code.svg"
      cp -r ${desktopItem}/share/applications "$desktop/share/"
    ''}

    ${lib.optionalString stdenv.hostPlatform.isDarwin ''
      find "$out/libexec/t3code" "$desktop/libexec/t3code" \
        -path '*/node-pty/prebuilds/darwin-*/spawn-helper' \
        -exec chmod 755 {} +

      install -Dm444 ${appRootPackageJson} "$desktop/libexec/t3code/package.json"

      app="$desktop/Applications/${appName}.app"
      mkdir -p "$desktop/Applications"
      cp -a "${electron_44.dist}/Electron.app" "$app"
      chmod -R u+w "$app"

      png2icns "$TMPDIR/icon.icns" ${desktopIcon}
      python3 ${./patch-darwin-bundle.py} \
        --app-dir "$app" \
        --app-name ${lib.escapeShellArg appName} \
        --bundle-id ${lib.escapeShellArg bundleId} \
        --version ${lib.escapeShellArg version} \
        --icns "$TMPDIR/icon.icns" \
        --app-resources "$desktop/libexec/t3code" \
        --icon-png "$desktop/libexec/t3code/apps/desktop/prod-resources/icon.png" \
        --resource-monitor "$desktop/libexec/t3code/apps/desktop/prod-resources/resource-monitor"

      sign_binary() {
        local tmpdir
        tmpdir=$(mktemp -d)
        cp "$1" "$tmpdir/"
        CODESIGN_ALLOCATE="$(command -v codesign_allocate)" \
          codesign --force --sign - "$tmpdir/$(basename "$1")"
        mv "$tmpdir/$(basename "$1")" "$1"
        rmdir "$tmpdir"
      }
      sign_binary "$app/Contents/MacOS/${appName}"
      for helper in "$app/Contents/Frameworks/${appName} Helper"*.app/Contents/MacOS/*; do
        sign_binary "$helper"
      done
      if [[ -d "$app/Contents/Library/LoginItems" ]]; then
        for helper in "$app/Contents/Library/LoginItems/${appName}"*.app/Contents/MacOS/*; do
          if [[ -f "$helper" ]]; then
            sign_binary "$helper"
          fi
        done
      fi

      install -Dm755 ${appleSpeech}/bin/t3-apple-speech \
        "$app/Contents/Resources/apple-speech/t3-apple-speech"

      makeWrapper "$app/Contents/MacOS/${appName}" "$desktop/bin/t3code-desktop"
    ''}

    runHook postInstall
  '';

  # Electron, unlike node, does not already have libstdc++ loaded for
  # prebuilt native modules. Limited to .node/.so because the trees
  # also hold static-pie executables; musl prebuilds would fail autoPatchelf.
  postFixup = lib.optionalString stdenv.hostPlatform.isLinux ''
    find "$out/libexec/t3code" "$desktop/libexec/t3code" -type f -name '*.node' \
      \( -name '*musl*' -o -path '*/musl_*/*' \) -delete
    mapfile -d "" nativeLibs < <(
      find "$out/libexec/t3code" "$desktop/libexec/t3code" -type f \
        \( -name '*.node' -o -name '*.so' -o -name '*.so.*' \) -print0
    )
    autoPatchelf -- "''${nativeLibs[@]}"
  '';

  postInstall = ''
    for shell in bash fish zsh; do
      installShellCompletion --cmd t3 --"$shell" <("$out/bin/t3" --completions "$shell")
    done
  '';

  doInstallCheck = true;
  nativeInstallCheckInputs = [ versionCheckHook ];
  preInstallCheck = ''
    export HOME="$TMPDIR"
  '';
  postInstallCheck = ''
    clientAssets="$out/libexec/t3code/apps/server/dist/client/assets"
    grep -rq "byFolderNameExpanded" "$clientAssets" || {
      echo "error: @pierre/trees material-icon patch missing from built client assets" >&2
      exit 1
    }
    grep -rq "isNushell" "$clientAssets" || {
      echo "error: @pierre/highlights nushell patch missing from built client assets" >&2
      exit 1
    }
    test -f "$out/libexec/t3code/apps/server/dist/client/material-icons/nushell.svg"
    cmp -s "$out/libexec/t3code/apps/server/dist/client/apple-touch-icon.png" \
      assets/prod/t3-black-web-apple-touch-180.png || {
      echo "error: bundled web client apple-touch-icon.png is not the production brand icon" >&2
      exit 1
    }
    cmp -s "$out/libexec/t3code/apps/server/dist/client/favicon.ico" \
      assets/prod/t3-black-web-favicon.ico || {
      echo "error: bundled web client favicon.ico is not the production brand icon" >&2
      exit 1
    }
    ${lib.optionalString stdenv.hostPlatform.isDarwin ''
      python3 - \
        "$desktop/Applications/${appName}.app" \
        ${lib.escapeShellArg appName} \
        ${lib.escapeShellArg bundleId} \
        ${lib.escapeShellArg version} <<'PY'
      import json
      import os
      import plistlib
      import sys
      from pathlib import Path

      app_dir = Path(sys.argv[1])
      app_name, bundle_id, version = sys.argv[2], sys.argv[3], sys.argv[4]
      contents = app_dir / "Contents"

      with (contents / "Info.plist").open("rb") as f:
          plist = plistlib.load(f)
      assert plist["CFBundleName"] == app_name, plist
      assert plist["CFBundleDisplayName"] == app_name, plist
      assert plist["CFBundleExecutable"] == app_name, plist
      assert plist["CFBundleIdentifier"] == bundle_id, plist
      assert plist["CFBundleIconFile"] == "icon.icns", plist
      assert plist["CFBundleShortVersionString"] == version, plist

      assert (contents / "MacOS" / app_name).is_file()
      assert not (contents / "MacOS" / "Electron").exists()
      assert (contents / "Resources" / "icon.icns").is_file()
      assert not (contents / "Resources" / "electron.icns").exists()
      assert not (contents / "Resources" / "default_app.asar").exists()

      app_pkg = json.loads((contents / "Resources" / "app" / "package.json").read_text())
      assert app_pkg["main"] == "apps/desktop/dist-electron/boot.cjs", app_pkg
      assert app_pkg["version"] == version, app_pkg
      assert (contents / "Resources" / "app" / "apps/desktop/dist-electron/boot.cjs").is_file()
      assert (contents / "Resources" / "app" / "apps/server/dist/bin.mjs").is_file()
      assert (contents / "Resources" / "app" / "apps/server/dist/client/index.html").is_file()
      assert (contents / "Resources" / "icon.png").is_file()
      assert (contents / "Resources" / "resource-monitor" / "t3-resource-monitor").is_file()
      speech_helper = contents / "Resources" / "apple-speech" / "t3-apple-speech"
      assert speech_helper.is_file() and os.access(speech_helper, os.X_OK), speech_helper

      frameworks = contents / "Frameworks"
      assert not list(frameworks.glob("Electron Helper*.app"))
      for suffix in (" Helper", " Helper (GPU)", " Helper (Plugin)", " Helper (Renderer)"):
          helper_name = f"{app_name}{suffix}"
          helper_app = frameworks / f"{helper_name}.app"
          assert (helper_app / "Contents" / "MacOS" / helper_name).is_file(), helper_app
          with (helper_app / "Contents" / "Info.plist").open("rb") as f:
              hplist = plistlib.load(f)
          assert hplist["CFBundleExecutable"] == helper_name, hplist
          assert hplist["CFBundleName"] == helper_name, hplist
          assert hplist["CFBundleIdentifier"].startswith(f"{bundle_id}.helper"), hplist
      PY
    ''}
  '';
  versionCheckProgramArg = [ "--version" ];

  passthru = {
    inherit
      appName
      appleSpeech
      hyprlandSnapShot
      kdeSnapShot
      nodejs
      pnpm
      resourceMonitor
      t3code-material-icons
      ;
  };

  meta = {
    description = "Control surface for coding agents (personal fork)";
    homepage = "https://t3.codes";
    license = lib.licenses.mit;
    sourceProvenance = with lib.sourceTypes; [ fromSource ];
    mainProgram = "t3";
    platforms = builtins.attrNames platformKeys;
  };
}
