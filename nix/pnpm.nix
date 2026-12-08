{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  nodejs-slim,
}:
let
  # packageManagerDependencies and @pnpm/exe.* entries live in the first ~150 lines.
  lockHeader = builtins.substring 0 8192 (builtins.readFile ../pnpm-lock.yaml);

  versionMatch = builtins.match ".*packageManagerDependencies:\n[[:space:]]+pnpm:\n[[:space:]]+specifier:[[:space:]]*([^\n]+).*" lockHeader;
  version =
    if versionMatch != null then
      builtins.head versionMatch
    else
      throw "Could not extract pnpm version from pnpm-lock.yaml";

  platformKey =
    {
      x86_64-linux = "linux-x64";
      aarch64-linux = "linux-arm64";
      aarch64-darwin = "darwin-arm64";
    }
    .${stdenv.hostPlatform.system};

  hashMatch = builtins.match ".*'@pnpm/exe[.]${platformKey}@${version}':\n[[:space:]]+resolution: [{]integrity: (sha512-[A-Za-z0-9+/=]+)[}].*" lockHeader;
  hash =
    if hashMatch != null then
      builtins.head hashMatch
    else
      throw "Could not extract @pnpm/exe.${platformKey}@${version} integrity hash from pnpm-lock.yaml";
in
stdenv.mkDerivation {
  pname = "pnpm";
  inherit version;

  src = fetchurl {
    url = "https://registry.npmjs.org/@pnpm/exe.${platformKey}/-/exe.${platformKey}-${version}.tgz";
    inherit hash;
  };

  nativeBuildInputs = lib.optionals stdenv.hostPlatform.isLinux [
    autoPatchelfHook
  ];

  buildInputs = lib.optionals stdenv.hostPlatform.isLinux [
    stdenv.cc.cc.lib
  ];

  dontConfigure = true;
  dontBuild = true;
  dontStrip = true;

  installPhase = ''
    runHook preInstall
    install -Dm755 pnpm "$out/bin/pnpm"
    ln -s "$out/bin/pnpm" "$out/bin/pn"
    runHook postInstall
  '';

  passthru = {
    majorVersion = lib.versions.major version;
    inherit nodejs-slim;
  };

  meta = {
    description = "Fast, disk space efficient package manager for JavaScript (pinned to repo pnpm-lock.yaml)";
    homepage = "https://pnpm.io/";
    license = lib.licenses.mit;
    mainProgram = "pnpm";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
