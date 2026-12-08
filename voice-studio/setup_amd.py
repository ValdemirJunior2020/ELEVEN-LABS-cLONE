"""Prepare and verify the studio's Windows AMD Python environment."""

import importlib.metadata
import os
from pathlib import Path
import subprocess
import sys

ROCM_RELEASE = "7.2.1"
AMD_REPO = f"https://repo.radeon.com/rocm/windows/rocm-rel-{ROCM_RELEASE}"
DRIVER_HELP = "https://www.amd.com/en/resources/support-articles/release-notes/RN-AMDGPU-WINDOWS-PYTORCH-7-2-1.html"

ROCM_PACKAGES = (
    f"rocm_sdk_core-{ROCM_RELEASE}-py3-none-win_amd64.whl",
    f"rocm_sdk_devel-{ROCM_RELEASE}-py3-none-win_amd64.whl",
    f"rocm_sdk_libraries_custom-{ROCM_RELEASE}-py3-none-win_amd64.whl",
    f"rocm-{ROCM_RELEASE}.tar.gz",
)
PYTORCH_PACKAGES = {"torch": "2.9.1", "torchaudio": "2.9.1", "torchvision": "0.24.1"}
APP_PACKAGES = ("qwen-tts", "fastapi", "uvicorn", "numpy")

GPU_CHECK = """
import torch

if not torch.version.hip:
    raise SystemExit("PyTorch has no ROCm runtime.")
if not torch.cuda.is_available():
    raise SystemExit("ROCm does not detect a compatible GPU.")
torch.zeros(1, device="cuda").item()
print(f"[OK] GPU: {torch.cuda.get_device_name(0)} (ROCm {torch.version.hip})")
"""


def package_version(package: str) -> str:
    try:
        return importlib.metadata.version(package)
    except importlib.metadata.PackageNotFoundError:
        return ""


def pip_install(*arguments: str) -> None:
    subprocess.run([sys.executable, "-m", "pip", "install", *arguments], check=True)


def setup() -> int:
    if os.name != "nt" or sys.prefix == sys.base_prefix:
        print("[ERROR] Run START-AMD.bat to set up the studio's Windows virtual environment.")
        return 1

    if not all("+rocm" in package_version(package) for package in PYTORCH_PACKAGES):
        print("Installing AMD ROCm and GPU-enabled PyTorch. This first-time download may take several minutes.")
        try:
            pip_install(*(f"{AMD_REPO}/{wheel}" for wheel in ROCM_PACKAGES))
            pip_install(*(
                f"{AMD_REPO}/{package}-{version}%2Brocm{ROCM_RELEASE}-cp312-cp312-win_amd64.whl"
                for package, version in PYTORCH_PACKAGES.items()
            ))
        except subprocess.CalledProcessError:
            print("[ERROR] AMD Python package installation failed. See the pip error above and rerun START-AMD.bat.")
            return 1

    if subprocess.run([sys.executable, "-c", GPU_CHECK]).returncode:
        print("[ERROR] AMD GPU startup failed. See the PyTorch error above.")
        print("Check the Windows Radeon driver listed for ROCm 7.2.1:")
        print(DRIVER_HELP)
        return 1

    if not all(package_version(package) for package in APP_PACKAGES) or package_version("qwen-tts") != "0.1.1":
        print("Installing the voice studio dependencies...")
        try:
            pip_install("-r", str(Path(__file__).with_name("requirements.txt")))
        except subprocess.CalledProcessError:
            print("[ERROR] Voice studio dependency installation failed. See the pip error above.")
            return 1

    imports = subprocess.run([sys.executable, "-c", "import fastapi, uvicorn; from qwen_tts import Qwen3TTSModel"])
    if imports.returncode:
        print("[ERROR] A voice studio dependency could not load. See the Python error above.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(setup())
