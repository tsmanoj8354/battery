"""Automatic dataset download utility for BattGuard Edge / Smart Battery Assembly Guardian.

Supports:
1. CoatingVision / AQR-YOLO (GitHub: Yorushika114/AQR-YOLO) — public direct git sparse checkout.
2. BSD / DAEF (GitHub: sober-white/DAEF) — clones configs/license; full 5.77 GB BSD archive must be
   downloaded manually from Baidu Pan (https://pan.baidu.com/s/1GS3CKhxnUPV_73OZjhLuSQ?pwd=hcqm)
   and extracted into data/battguard/datasets/raw/bsd_daef/dataset/.
3. EV Battery Components (Roboflow Universe: mour250027044/ev-battery-components-edfw3) — requires
   ROBOFLOW_API_KEY environment variable (never hardcoded).
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[2]
RAW_DIR = ROOT_DIR / "data" / "battguard" / "datasets" / "raw"


def download_coatingvision_aqr(target_dir: Path) -> bool:
    if (target_dir / "dataset" / "data.yaml").is_file():
        print(f"[OK] CoatingVision (AQR-YOLO) already present at {target_dir}")
        return True
    target_dir.parent.mkdir(parents=True, exist_ok=True)
    print(f"[DOWNLOADING] Yorushika114/AQR-YOLO (manuscript-upload) -> {target_dir}")
    cmd_clone = [
        "git",
        "clone",
        "--depth",
        "1",
        "--filter=blob:none",
        "--sparse",
        "-b",
        "manuscript-upload",
        "https://github.com/Yorushika114/AQR-YOLO.git",
        str(target_dir),
    ]
    subprocess.run(cmd_clone, check=True)
    subprocess.run(
        ["git", "-C", str(target_dir), "sparse-checkout", "set", "dataset", "LICENSE", "README_AQR.md", "CITATION.cff"],
        check=True,
    )
    return (target_dir / "dataset" / "data.yaml").is_file()


def download_bsd_daef_repo(target_dir: Path) -> None:
    if not (target_dir / "README.md").is_file():
        target_dir.parent.mkdir(parents=True, exist_ok=True)
        print(f"[DOWNLOADING] sober-white/DAEF metadata & configs -> {target_dir}")
        subprocess.run(
            [
                "git",
                "clone",
                "--depth",
                "1",
                "--filter=blob:none",
                "--sparse",
                "https://github.com/sober-white/DAEF.git",
                str(target_dir),
            ],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(target_dir), "sparse-checkout", "set", "configs", "LICENSE", "README.md"],
            check=True,
        )
    else:
        print(f"[OK] DAEF metadata & configs already present at {target_dir}")

    dataset_dir = target_dir / "dataset"
    if dataset_dir.is_dir() and any(dataset_dir.rglob("*.jpg")):
        print(f"[OK] Local BSD image dataset detected under {dataset_dir}")
    else:
        print(
            "[MANUAL ACTION REQUIRED] BSD (5.77 GB, 1,266 images, COCO JSON) is hosted on Baidu Pan:\n"
            "  URL: https://pan.baidu.com/s/1GS3CKhxnUPV_73OZjhLuSQ?pwd=hcqm\n"
            f"  Extract into: {dataset_dir}\n"
            "  Then convert COCO annotations to YOLO via:\n"
            f"    python3 training/scripts/convert_coco_to_yolo.py --source {dataset_dir} "
            f"--out {ROOT_DIR / 'data/battguard/datasets/processed/bsd_surface_defects_yolo'}"
        )


def download_roboflow_ev_battery(target_dir: Path, version: int = 3) -> bool:
    api_key = os.environ.get("ROBOFLOW_API_KEY", "").strip()
    target_dir.mkdir(parents=True, exist_ok=True)
    if (target_dir / "data.yaml").is_file():
        print(f"[OK] EV Battery Components already extracted at {target_dir}")
        return True
    if not api_key:
        print(
            "[REQUIRES API KEY] EV Battery Components (Roboflow CC BY 4.0) cannot be downloaded anonymously:\n"
            "  Source: https://universe.roboflow.com/mour250027044/ev-battery-components-edfw3\n"
            "  Set your free Roboflow API key and re-run:\n"
            "    export ROBOFLOW_API_KEY=your_key_here\n"
            "    python3 training/scripts/download_datasets.py --dataset ev-battery"
        )
        return False

    try:
        from roboflow import Roboflow  # type: ignore

        rf = Roboflow(api_key=api_key)
        project = rf.workspace("mour250027044").project("ev-battery-components-edfw3")
        ds = project.version(version).download("yolov8", location=str(target_dir))
        print(f"[OK] Downloaded Roboflow EV Battery Components to {ds.location}")
        return True
    except ImportError:
        meta_url = (
            f"https://api.roboflow.com/mour250027044/ev-battery-components-edfw3/{version}/yolov8"
            f"?api_key={api_key}"
        )
        print("[INFO] 'roboflow' package not installed; attempting direct Roboflow REST download...")
        try:
            import json

            with urllib.request.urlopen(meta_url, timeout=30) as resp:
                info = json.loads(resp.read().decode("utf-8"))
            export_link = info.get("export", {}).get("link")
            if not export_link:
                print("[ERROR] Roboflow API response did not include export link.")
                return False
            zip_path = target_dir / "roboflow_ev_battery.zip"
            urllib.request.urlretrieve(export_link, zip_path)
            with zipfile.ZipFile(zip_path, "r") as zf:
                for member in zf.infolist():
                    dest = (target_dir / member.filename).resolve()
                    if not str(dest).startswith(str(target_dir.resolve())):
                        raise ValueError(f"Unsafe ZIP member path: {member.filename}")
                zf.extractall(target_dir)
            zip_path.unlink(missing_ok=True)
            print(f"[OK] Extracted Roboflow EV Battery Components to {target_dir}")
            return True
        except urllib.error.HTTPError as exc:
            print(f"[ERROR] Roboflow download failed with HTTP {exc.code}. Verify ROBOFLOW_API_KEY and version={version}.")
            return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Download BattGuard public battery CV datasets")
    parser.add_argument(
        "--dataset",
        choices=["all", "coatingvision", "bsd", "ev-battery"],
        default="all",
        help="Which dataset source to fetch",
    )
    parser.add_argument("--roboflow-version", type=int, default=3)
    args = parser.parse_args()

    if args.dataset in ("all", "coatingvision"):
        download_coatingvision_aqr(RAW_DIR / "coatingvision_aqr")
    if args.dataset in ("all", "bsd"):
        download_bsd_daef_repo(RAW_DIR / "bsd_daef")
    if args.dataset in ("all", "ev-battery"):
        download_roboflow_ev_battery(RAW_DIR / "ev_battery_components", version=args.roboflow_version)
    return 0


if __name__ == "__main__":
    sys.exit(main())
