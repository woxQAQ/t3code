{
  lib,
  symlinkJoin,
  t3code,
}:
symlinkJoin {
  name = "t3code-desktop-${t3code.version}";
  paths = [ t3code.desktop ];

  passthru = {
    inherit t3code;
    unwrapped = t3code.unwrapped;
  };

  meta = {
    description = "Desktop control surface for coding agents (personal fork)";
    homepage = "https://t3.codes";
    license = lib.licenses.mit;
    sourceProvenance = with lib.sourceTypes; [ fromSource ];
    mainProgram = "t3code-desktop";
    inherit (t3code.meta) platforms;
  };
}
