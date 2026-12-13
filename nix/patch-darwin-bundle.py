import argparse
import os
import plistlib
import shutil
from pathlib import Path

REQUIRED_HELPER_SUFFIXES = (
    (" Helper", ""),
    (" Helper (GPU)", ".GPU"),
    (" Helper (Plugin)", ".Plugin"),
    (" Helper (Renderer)", ".Renderer"),
)

OPTIONAL_HELPER_SUFFIXES = (
    (" Helper EH", ".EH"),
    (" Helper NP", ".NP"),
)


def load_plist(path: Path) -> dict:
    with path.open("rb") as f:
        return plistlib.load(f)


def save_plist(path: Path, data: dict) -> None:
    with path.open("wb") as f:
        plistlib.dump(data, f, fmt=plistlib.FMT_XML, sort_keys=True)


def remove_if_exists(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)


def replace_symlink(link: Path, target: str) -> None:
    remove_if_exists(link)
    os.symlink(target, link)


def configure_localhost_ats(plist: dict) -> None:
    ats = plist.setdefault("NSAppTransportSecurity", {})
    ats["NSAllowsLocalNetworking"] = True
    ats["NSAllowsArbitraryLoads"] = True
    exceptions = ats.setdefault("NSExceptionDomains", {})
    allow_http = {
        "NSTemporaryExceptionAllowsInsecureHTTPSLoads": False,
        "NSIncludesSubdomains": False,
        "NSTemporaryExceptionAllowsInsecureHTTPLoads": True,
        "NSTemporaryExceptionMinimumTLSVersion": "1.0",
        "NSTemporaryExceptionRequiresForwardSecrecy": False,
    }
    exceptions.setdefault("localhost", dict(allow_http))
    exceptions.setdefault("127.0.0.1", dict(allow_http))


def patch_helper_bundle(
    parent_dir: Path,
    old_prefix: str,
    new_prefix: str,
    suffix: str,
    bundle_id: str,
    version: str,
    required: bool,
) -> bool:
    old_bundle = parent_dir / f"{old_prefix}{suffix}.app"
    if not old_bundle.exists():
        if required:
            raise FileNotFoundError(
                f"Expected Electron helper bundle missing: {old_bundle}"
            )
        return False

    contents = old_bundle / "Contents"
    plist_path = contents / "Info.plist"
    plist = load_plist(plist_path)
    helper_name = f"{new_prefix}{suffix}"
    plist["CFBundleExecutable"] = helper_name
    plist["CFBundleName"] = helper_name
    plist["CFBundleDisplayName"] = helper_name
    plist["CFBundleIdentifier"] = bundle_id
    plist["CFBundleVersion"] = version
    plist["CFBundleShortVersionString"] = version
    save_plist(plist_path, plist)

    remove_if_exists(contents / "_CodeSignature")

    old_exe = contents / "MacOS" / f"{old_prefix}{suffix}"
    new_exe = contents / "MacOS" / helper_name
    if not old_exe.exists():
        raise FileNotFoundError(
            f"Expected Electron helper executable missing: {old_exe}"
        )
    old_exe.rename(new_exe)

    new_bundle = parent_dir / f"{helper_name}.app"
    old_bundle.rename(new_bundle)
    return True


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Customize a copied Electron.app bundle for T3 Code on macOS."
    )
    parser.add_argument("--app-dir", required=True)
    parser.add_argument("--app-name", required=True)
    parser.add_argument("--bundle-id", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--icns", required=True)
    parser.add_argument("--app-resources", required=True)
    parser.add_argument("--icon-png", required=True)
    parser.add_argument("--resource-monitor", required=True)
    args = parser.parse_args()

    app_dir = Path(args.app_dir)
    contents = app_dir / "Contents"
    plist_path = contents / "Info.plist"
    resources = contents / "Resources"
    frameworks = contents / "Frameworks"

    plist = load_plist(plist_path)
    old_exec = plist.get("CFBundleExecutable", "Electron")
    old_icon = plist.get("CFBundleIconFile")

    plist["CFBundleName"] = args.app_name
    plist["CFBundleDisplayName"] = args.app_name
    plist["CFBundleExecutable"] = args.app_name
    plist["CFBundleIdentifier"] = args.bundle_id
    plist["CFBundleVersion"] = args.version
    plist["CFBundleShortVersionString"] = args.version
    plist["CFBundleIconFile"] = "icon.icns"
    plist.pop("CFBundleIconName", None)
    plist["LSApplicationCategoryType"] = "public.app-category.developer-tools"
    plist["NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac"] = True
    plist["NSLocalNetworkUsageDescription"] = (
        "T3 Code connects to devices on your local network for remote environments "
        "and commands run by terminals and coding agents."
    )
    plist["NSCalendarsUsageDescription"] = (
        "Commands you run in T3 Code may need access to your calendars."
    )
    plist["NSCalendarsFullAccessUsageDescription"] = (
        "Commands you run in T3 Code may need to read and write your calendar events."
    )
    plist["NSCalendarsWriteOnlyAccessUsageDescription"] = (
        "Commands you run in T3 Code may need to add events to your calendars."
    )
    plist["NSScreenCaptureUsageDescription"] = (
        "T3 Code captures the active window when you use the window capture shortcut."
    )
    plist["NSCameraUsageDescription"] = (
        "T3 Code lets commands run by terminals and coding agents use the camera."
    )
    plist["NSMicrophoneUsageDescription"] = (
        "T3 Code lets commands run by terminals and coding agents use the microphone."
    )
    plist["NSAppleEventsUsageDescription"] = (
        "T3 Code lets commands run by terminals and coding agents control other apps."
    )
    plist["NSSpeechRecognitionUsageDescription"] = (
        "T3 Code transcribes your dictation on this Mac when you choose Apple Speech."
    )
    plist["CFBundleURLTypes"] = [
        {
            "CFBundleURLName": "T3 Code",
            "CFBundleTypeRole": "Editor",
            "CFBundleURLSchemes": ["t3code"],
        },
    ]
    configure_localhost_ats(plist)
    save_plist(plist_path, plist)

    remove_if_exists(contents / "_CodeSignature")

    old_exe = contents / "MacOS" / old_exec
    new_exe = contents / "MacOS" / args.app_name
    if not old_exe.exists():
        raise FileNotFoundError(f"Expected Electron executable missing: {old_exe}")
    if old_exe != new_exe:
        old_exe.rename(new_exe)

    icns_dest = resources / "icon.icns"
    if old_icon:
        old_icon_path = resources / old_icon
        if old_icon_path.resolve() != Path(args.icns).resolve():
            remove_if_exists(old_icon_path)
    remove_if_exists(resources / "electron.icns")
    remove_if_exists(resources / "default_app.asar")
    if Path(args.icns).resolve() != icns_dest.resolve():
        remove_if_exists(icns_dest)
        shutil.copyfile(args.icns, icns_dest)
    replace_symlink(resources / "app", args.app_resources)
    replace_symlink(resources / "icon.png", args.icon_png)
    replace_symlink(resources / "resource-monitor", args.resource_monitor)

    helper_bundle_id = f"{args.bundle_id}.helper"
    for suffix, id_suffix in REQUIRED_HELPER_SUFFIXES:
        patch_helper_bundle(
            frameworks,
            old_exec,
            args.app_name,
            suffix,
            f"{helper_bundle_id}{id_suffix}",
            args.version,
            required=True,
        )
    for suffix, id_suffix in OPTIONAL_HELPER_SUFFIXES:
        patch_helper_bundle(
            frameworks,
            old_exec,
            args.app_name,
            suffix,
            f"{helper_bundle_id}{id_suffix}",
            args.version,
            required=False,
        )

    login_items = contents / "Library" / "LoginItems"
    if login_items.is_dir():
        patch_helper_bundle(
            login_items,
            old_exec,
            args.app_name,
            " Login Helper",
            f"{args.bundle_id}.loginhelper",
            args.version,
            required=False,
        )


if __name__ == "__main__":
    main()
