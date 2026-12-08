{
  lib,
  stdenvNoCC,
  fetchurl,
  versionCheckHook,
}:
let
  source = builtins.readFile ../packages/shared/src/relayClient.ts;

  versionMatch = builtins.match ''.*export const CLOUDFLARED_VERSION = "([^"]+)".*'' source;
  version =
    if versionMatch != null then
      builtins.head versionMatch
    else
      throw "Could not extract CLOUDFLARED_VERSION from packages/shared/src/relayClient.ts";

  platformKey =
    {
      x86_64-linux = "linux-x64";
      aarch64-linux = "linux-arm64";
      aarch64-darwin = "darwin-arm64";
    }
    .${stdenvNoCC.hostPlatform.system};

  assetMatch =
    builtins.match
      ''.*"${platformKey}":[[:space:]]*[{][[:space:]]*url:[[:space:]]*"([^"]+)",[[:space:]]*sha256:[[:space:]]*"([0-9a-f]+)",[[:space:]]*archive:[[:space:]]*"(binary|tgz)"[[:space:]]*,?[[:space:]]*[}].*''
      source;
  asset =
    if assetMatch != null then
      {
        url = builtins.elemAt assetMatch 0;
        sha256 = builtins.elemAt assetMatch 1;
        archive = builtins.elemAt assetMatch 2;
      }
    else
      throw "Could not extract cloudflared release asset for ${platformKey} from packages/shared/src/relayClient.ts";
in
stdenvNoCC.mkDerivation {
  pname = "t3code-cloudflared";
  inherit version;

  src = fetchurl {
    inherit (asset) url sha256;
  };

  strictDeps = true;
  dontUnpack = true;
  dontConfigure = true;
  dontBuild = true;
  dontStrip = true;

  installPhase = ''
    runHook preInstall
    ${
      if asset.archive == "tgz" then
        ''
          tar -xzf "$src"
          install -Dm755 cloudflared "$out/bin/cloudflared"
        ''
      else
        ''
          install -Dm755 "$src" "$out/bin/cloudflared"
        ''
    }
    runHook postInstall
  '';

  doInstallCheck = true;
  nativeInstallCheckInputs = [ versionCheckHook ];
  versionCheckProgramArg = [ "version" ];

  meta = {
    description = "Cloudflare Tunnel client pinned to T3 Code relayClient.ts";
    homepage = "https://github.com/cloudflare/cloudflared";
    license = lib.licenses.asl20;
    sourceProvenance = with lib.sourceTypes; [ binaryNativeCode ];
    mainProgram = "cloudflared";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
